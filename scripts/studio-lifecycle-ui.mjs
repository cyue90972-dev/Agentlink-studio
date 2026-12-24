/**
 * Playwright lifecycle UI check with a fake blocking agent:
 * start -> click "取消并释放认领" -> run shows cancelled -> lease released -> workspace cleaned.
 */
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createHubServer } from '../hub/server.mjs';
import { createStudioWebServer } from '../studio/web-server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-lifecycle-ui-'));
let hub; let studio; let browser; let exitCode = 0;
const report = { startedAt: new Date().toISOString(), passed: false };

class CancellableUiAgent extends EventEmitter {
  constructor() { super(); this._reject = null; }
  async newSession(cwd) { this.cwd = cwd; return { sessionId: 'ui-cancel-session', configOptions: [] }; }
  async setConfigOption() { return { configOptions: [] }; }
  prompt() { return new Promise((_resolve, reject) => { this._reject = reject; }); }
  async cancel() { this.cancelCalled = true; }
  async closeSession() { return {}; }
  async dispose() {
    const reject = this._reject; this._reject = null;
    if (reject) reject(Object.assign(new Error('Client disposed.'), { code: 'BRIDGE_CLOSED' }));
  }
}

try {
  hub = await createHubServer({ dataDir: path.join(workRoot, 'hub'), host: '127.0.0.1', port: 0, quiet: true });
  process.env.AGENTLINK_STUDIO_NAME = '生命周期界面测试';
  process.env.AGENTLINK_STUDIO_HUB_URL = hub.url;
  process.env.AGENTLINK_STUDIO_HARNESS = 'dsh';
  studio = await createStudioWebServer({ dataDir: path.join(workRoot, 'studio'), port: 0, autoHub: false, agentFactory: async () => new CancellableUiAgent() });
  await studio.service.call('bootstrap');
  const repo = path.join(workRoot, 'project');
  fs.cpSync(path.join(root, 'examples', 'studio-demo-project'), repo, { recursive: true });
  const created = await studio.service.call('createProject', { folder: repo, name: '生命周期 · 取消任务', description: 'UI cancel and release fixture' });
  const projectId = created.project.id;
  const pkg = (await studio.service.call('createPackage', {
    projectId,
    payload: {
      title: '等待取消的任务', description: 'This task is blocked in a fake agent.', owner: created.project.viewerMemberId,
      write: ['src/auth/'], acceptance: ['node verify/auth.mjs'],
    },
  })).project.packages[0];
  browser = await chromium.launch({ executablePath: edge, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage({ viewport: { width: 1420, height: 900 }, locale: 'zh-CN' });
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto(studio.url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.project-card', { timeout: 20_000 });
  await page.locator('.project-card').click();
  await page.waitForSelector('[data-action="run-task"]', { timeout: 20_000 });
  await page.locator('[data-action="run-task"]').click();
  await page.waitForSelector('.run-drawer.open [data-drawer-cancel]', { timeout: 30_000 });
  const active = studio.service.runs.get(`${projectId}:${pkg.id}`);
  const workspace = active.workspace;
  assert.equal(active.status, 'running');
  assert.ok(fs.existsSync(workspace));
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(root, 'docs', 'screenshots', '12-cancel-task.png') });

  await page.locator('[data-drawer-cancel]').click();
  await page.waitForFunction(() => document.querySelector('.run-status')?.textContent.includes('已取消'), undefined, { timeout: 30_000 });
  await page.waitForSelector('.lane-idle [data-action="run-task"]', { timeout: 30_000 });
  const cancelled = studio.service.runs.get(`${projectId}:${pkg.id}`);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.error.code, 'RUN_CANCELLED');
  assert.equal(cancelled.workspaceCleaned, true);
  assert.equal(fs.existsSync(workspace), false);
  const project = await studio.service.call('getProject', { projectId });
  assert.equal(project.project.packages[0].state, 'idle');
  await page.click('[data-drawer-close]');
  await page.waitForTimeout(450);
  assert.ok(await page.locator('.lane-idle [data-action="view-run"]').count() > 0, 'idle card should keep the last run log accessible');
  assert.equal(pageErrors.length, 0);
  report.result = { status: cancelled.status, code: cancelled.error.code, projectState: project.project.packages[0].state, workspaceCleaned: cancelled.workspaceCleaned };
  report.passed = true;
  console.log('LIFECYCLE UI E2E PASSED');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  exitCode = 1;
  console.error('LIFECYCLE UI E2E FAILED:', error.stack || error);
  report.error = String(error.stack || error);
} finally {
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(root, 'docs', 'studio-lifecycle-ui.json'), JSON.stringify(report, null, 2));
  if (browser) await browser.close().catch(() => {});
  if (studio) await studio.close().catch(() => {});
  if (hub) await hub.close().catch(() => {});
  try { fs.rmSync(workRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* ignore */ }
  process.exitCode = exitCode;
}
