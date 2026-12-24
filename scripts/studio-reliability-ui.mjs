/**
 * Playwright reliability UI check with scripted fake ACP clients:
 *   failure (out of scope) -> "释放并重试" -> release + workspace cleanup
 *   -> generation 2 success -> submit -> integrate + cleanup
 * This exercises the new retry/cleanup UI without spending a real model call.
 */
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { createHubServer } from '../hub/server.mjs';
import { createStudioWebServer } from '../studio/web-server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const workRoot = path.join(root, '.studio-reliability-ui');
const shots = path.join(root, 'docs', 'screenshots');
fs.rmSync(workRoot, { recursive: true, force: true });
fs.mkdirSync(workRoot, { recursive: true });
fs.mkdirSync(shots, { recursive: true });
const repo = path.join(workRoot, 'project');
fs.cpSync(path.join(root, 'examples', 'studio-demo-project'), repo, { recursive: true });

class UiFakeAgent extends EventEmitter {
  constructor(mode) { super(); this.mode = mode; this.cwd = null; }
  async newSession(cwd) {
    this.cwd = cwd;
    return { sessionId: `ui-fake-${this.mode}`, configOptions: [] };
  }
  async setConfigOption() { return { configOptions: [] }; }
  async prompt() {
    if (this.mode === 'out-of-scope') {
      fs.appendFileSync(path.join(this.cwd, 'README.md'), '\n改动范围之外的文件。\n');
    } else {
      fs.writeFileSync(path.join(this.cwd, 'src', 'auth', 'auth.mjs'), `import { ALLOWED_ROLES } from '../shared/contracts.mjs';

export function normalizeEmail(email) {
  return email.trim().toLowerCase();
}

export function register(email, role = 'member') {
  if (typeof email !== 'string' || !email.includes('@')) throw new Error('invalid email');
  if (!ALLOWED_ROLES.includes(role)) throw new Error('invalid role');
  return { email: normalizeEmail(email), role };
}
`);
    }
    return { stopReason: 'end_turn' };
  }
  async closeSession() { return {}; }
  async dispose() { this.disposed = true; }
}

let agentMode = 'out-of-scope';
let hub; let studio; let browser; let exitCode = 0;
const report = { startedAt: new Date().toISOString(), passed: false };
try {
  hub = await createHubServer({ dataDir: path.join(workRoot, 'hub-data'), host: '127.0.0.1', port: 0, quiet: true });
  process.env.AGENTLINK_STUDIO_NAME = '可靠性界面测试';
  process.env.AGENTLINK_STUDIO_HUB_URL = hub.url;
  studio = await createStudioWebServer({
    dataDir: path.join(workRoot, 'studio-data'), port: 0, autoHub: false,
    agentFactory: async () => new UiFakeAgent(agentMode),
  });
  await studio.service.call('bootstrap');
  const created = await studio.service.call('createProject', { folder: repo, name: '可靠性 · 失败重试', description: 'UI retry and cleanup fixture' });
  const projectId = created.project.id;
  const pkg = (await studio.service.call('createPackage', {
    projectId,
    payload: {
      title: '角色校验：重试测试',
      description: '在 src/auth/auth.mjs 中实现 ALLOWED_ROLES 角色校验。',
      owner: created.project.viewerMemberId,
      write: ['src/auth/'],
      acceptance: ['node verify/auth.mjs'],
    },
  })).project.packages[0];

  browser = await chromium.launch({ executablePath: edge, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage({ viewport: { width: 1420, height: 900 }, locale: 'zh-CN' });
  const pageErrors = [];
  page.on('pageerror', (error) => { pageErrors.push(error.message); console.log('[pageerror]', error.message); });
  await page.goto(studio.url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.project-card', { timeout: 20_000 });
  await page.locator('.project-card').click();
  await page.waitForSelector('[data-action="run-task"]', { timeout: 20_000 });

  // First attempt: out-of-scope failure. Lease must survive so the UI can retry.
  await page.locator('[data-action="run-task"]').click();
  await page.waitForSelector('.run-drawer.open', { timeout: 30_000 });
  await page.waitForSelector('[data-action="retry-task"]', { timeout: 30_000 });
  assert.equal(await page.locator('.run-status.error').count(), 1);
  const firstRun = studio.service.runs.get(`${projectId}:${pkg.id}`);
  assert.equal(firstRun.status, 'failed');
  assert.match(firstRun.error.message, /可写范围以外/);
  const failedWorkspace = firstRun.workspace;
  assert.ok(fs.existsSync(failedWorkspace));
  await page.click('[data-drawer-close]');
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.join(shots, '10-failure-retry.png') });
  report.failure = { code: firstRun.error.code, message: firstRun.error.message, retryButton: true };

  // “释放并重试” -> releases generation 1, cleans its workspace, claims generation 2, succeeds.
  agentMode = 'success';
  await page.locator('[data-action="retry-task"]').click();
  await page.waitForSelector('.run-drawer.open', { timeout: 30_000 });
  await page.waitForSelector('[data-action="integrate"]', { timeout: 30_000 });
  assert.equal(fs.existsSync(failedWorkspace), false, 'retry must clean the old failed workspace');
  const secondRun = studio.service.runs.get(`${projectId}:${pkg.id}`);
  assert.equal(secondRun.status, 'success');
  assert.equal(secondRun.generation, 2);
  assert.equal(pageErrors.length, 0);

  await page.click('[data-drawer-close]');
  await page.waitForTimeout(450);
  await page.locator('[data-action="integrate"]').click();
  await page.waitForSelector('.lane-integrated .task-card', { timeout: 30_000 });
  assert.equal(fs.existsSync(secondRun.workspace), false, 'integration must clean the successful workspace');
  const after = (await studio.service.call('getRun', { projectId, packageId: pkg.id })).run;
  assert.equal(after.workspaceCleaned, true);
  assert.equal(fs.readFileSync(path.join(repo, 'src', 'auth', 'auth.mjs'), 'utf8').includes('ALLOWED_ROLES'), true);
  report.retry = { generation: secondRun.generation, status: secondRun.status, oldWorkspaceRemoved: true, integratedWorkspaceRemoved: true };
  report.passed = true;
  console.log('RELIABILITY UI E2E PASSED');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  exitCode = 1;
  console.error('RELIABILITY UI E2E FAILED:', error.stack || error);
  report.error = String(error.stack || error);
} finally {
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(root, 'docs', 'studio-reliability-ui.json'), JSON.stringify(report, null, 2));
  if (browser) await browser.close().catch(() => {});
  if (studio) await studio.close().catch(() => {});
  if (hub) await hub.close().catch(() => {});
  try { fs.rmSync(workRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* temp */ }
  process.exitCode = exitCode;
}
