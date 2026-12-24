/**
 * Playwright UI end-to-end: Edge app engine + local Studio service + real
 * local DSH Agent Bridge + Hub + origin sync. Screenshots go to docs/screenshots.
 */
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHubServer } from '../hub/server.mjs';
import { createStudioWebServer } from '../studio/web-server.mjs';
import { spawnCaptureAsync } from '../src/spawn-capture-async.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workRoot = path.join(root, '.studio-ui-e2e');
const shots = path.join(root, 'docs', 'screenshots');
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
fs.rmSync(workRoot, { recursive: true, force: true });
fs.mkdirSync(workRoot, { recursive: true });
fs.mkdirSync(shots, { recursive: true });
const repo = path.join(workRoot, 'project');
fs.cpSync(path.join(root, 'examples', 'studio-demo-project'), repo, { recursive: true });
const dataDir = path.join(workRoot, 'studio-data');
const hubData = path.join(workRoot, 'hub-data');
const report = { startedAt: new Date().toISOString(), screenshots: [], steps: [] };
let hub; let studio; let browser; let exitCode = 0;

const shot = async (page, name, label) => {
  const file = path.join(shots, name);
  await page.screenshot({ path: file });
  report.screenshots.push({ file: `docs/screenshots/${name}`, label });
  console.log('screenshot:', name, '-', label);
};
const step = (text) => { console.log('STEP:', text); report.steps.push(text); };

try {
  hub = await createHubServer({ dataDir: hubData, host: '127.0.0.1', port: 0, quiet: true });
  process.env.AGENTLINK_STUDIO_NAME = '林澈';
  process.env.AGENTLINK_STUDIO_HUB_URL = hub.url;
  process.env.AGENTLINK_STUDIO_PICK_FOLDER = repo;
  studio = await createStudioWebServer({ dataDir, port: 0, host: '127.0.0.1', autoHub: false });
  browser = await chromium.launch({ executablePath: edge, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
  const context = await browser.newContext({ viewport: { width: 1420, height: 900 }, deviceScaleFactor: 1, locale: 'zh-CN' });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => { pageErrors.push(error.message); console.log('[pageerror]', error.message); });
  page.on('console', (msg) => { if (msg.type() === 'error') console.log('[page console.error]', msg.text().slice(0, 500)); });

  step('打开 Studio 首屏（Hub 已连接、本机 DSH Agent 就绪）');
  await page.goto(studio.url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.hero-title', { timeout: 20_000 });
  await page.waitForFunction(() => document.querySelector('#hub-status')?.textContent.includes('Hub 已连接'));
  await page.waitForFunction(() => document.querySelector('#agent-status')?.textContent.includes('DSH Agent Bridge 已就绪'));
  await shot(page, '01-dashboard.png', 'Studio 首页：项目工作台、Hub 与本机 DSH Agent 状态');

  step('在界面新建项目并选择本地 Git 文件夹');
  await page.locator('[data-action="new-project"]').first().click();
  await page.waitForSelector('#pf-name');
  await page.fill('#pf-name', 'TaskFlow 权限校验');
  await page.fill('#pf-desc', '通过 AgentLink Studio 把角色校验工作包派给本机 DSH Agent，再集成回上传者本地。');
  await page.click('#pf-pick');
  await page.waitForSelector('.preview-card.ok', { timeout: 20_000 });
  assert.match(await page.locator('.preview-card.ok').innerText(), /可以上传/);
  assert.match(await page.locator('.preview-card.ok').innerText(), /main/);
  await shot(page, '02-upload-project.png', '上传项目弹窗：选择本地 Git 文件夹并预览状态');
  await page.click('#pf-upload');
  await page.waitForSelector('.project-hero h1', { timeout: 60_000 });
  await page.waitForFunction(() => document.querySelector('.project-hero h1')?.textContent.includes('TaskFlow 权限校验'));
  await page.waitForSelector('[data-action="new-package"]');

  step('在文件树上圈定修改区域、验收命令和负责人');
  await page.locator('[data-action="new-package"]').first().click();
  await page.waitForSelector('#pkg-title');
  await page.waitForFunction(() => document.querySelectorAll('.tree-row').length > 0, undefined, { timeout: 20_000 });
  await page.locator('.tree-row[data-scope-entry="src/auth"]').click();
  assert.match(await page.locator('#scope-chips').innerText(), /src\/auth\//);
  await page.fill('#pkg-title', '为注册接口补上角色校验');
  await page.fill('#pkg-desc', "在 src/auth/auth.mjs 的 register(email, role) 中，用 src/shared/contracts.mjs 的 ALLOWED_ROLES 校验 role。保留现有的邮箱格式校验与 normalizeEmail 行为；未知角色抛 new Error('invalid role')。不要修改共享契约或 verify/ 目录。完成后运行 node verify/auth.mjs 确认通过。");
  await page.fill('#pkg-acceptance', 'node verify/auth.mjs');
  await page.fill('#pkg-guidance', '只改 src/auth/。verify/auth.mjs 是只读验收脚本。不要使用 agentlink 协同工具/CLI，不要 git commit 或 push；Studio 会负责提交。');
  await page.evaluate(() => { const body = document.querySelector('.modal-body'); if (body) body.scrollTop = 0; });
  await page.waitForTimeout(150);
  await shot(page, '03-scope-editor.png', '划分修改区域：文件树选择、可写范围 chips、验收命令');
  await page.click('#pkg-save');
  await page.waitForFunction(() => !document.querySelector('.modal') && document.querySelectorAll('.task-card').length === 1, undefined, { timeout: 20_000 });
  await shot(page, '04-board-idle.png', '项目看板：工作包待认领');
  report.projectId = await page.evaluate(async () => (await (await fetch('/api/studio/call', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ method: 'bootstrap', payload: {} }) })).json()).data.projects[0].id).catch(() => null);

  step('认领工作包并派发给本机 DSH Agent（真实模型）');
  await page.locator('[data-action="run-task"]').click();
  await page.waitForSelector('.run-drawer.open', { timeout: 30_000 });
  await page.waitForFunction(() => document.querySelectorAll('.run-logs .log-tool').length >= 1, undefined, { timeout: 180_000 });
  await shot(page, '05-agent-running.png', '本机 DSH Agent 执行中：实时工具调用与日志抽屉');
  await page.waitForFunction(() => Boolean(document.querySelector('[data-action="integrate"]')) || Boolean(document.querySelector('.run-status.error')), undefined, { timeout: 300_000 });
  if (await page.locator('.run-status.error').count() > 0) {
    console.log('RUN FAILED DRAWER:\n', await page.locator('.run-drawer').innerText());
    throw new Error('The real DSH Agent run failed; see the run drawer text above.');
  }
  await page.waitForFunction(() => document.querySelector('.run-status')?.textContent.includes('已提交'));
  await shot(page, '06-agent-submitted.png', 'Agent 完成后：服务端验收通过，提交到 Hub 等负责人集成');
  await page.click('[data-drawer-close]');
  await page.waitForFunction(() => !document.querySelector('.run-drawer')?.classList.contains('open'));
  await page.waitForTimeout(450);
  await shot(page, '07-board-submitted.png', '看板：工作包已提交，负责人可点击“集成并回传本地”');

  step('负责人集成，并把结果快进回上传者本地项目');
  await page.locator('[data-action="integrate"]').click();
  await page.waitForSelector('.lane-integrated .task-card', { timeout: 60_000 });
  await page.waitForFunction(() => document.querySelector('.lane-integrated .task-card')?.textContent.includes('已回传到上传者本地'));
  await shot(page, '08-board-integrated.png', '集成完成：工作包已集成，本地上传目录已同步');

  step('邀请成员（UI 流程）');
  await page.locator('[data-action="invite"]').first().click();
  await page.waitForSelector('#inv-name');
  await page.fill('#inv-name', 'Bob');
  await page.click('#inv-create');
  await page.waitForSelector('.invite-new', { timeout: 15_000 });
  assert.match(await page.locator('.invite-new').innerText(), /Bob/);
  const inviteCode = (await page.locator('.invite-new .invite-code').innerText()).trim();
  assert.match(inviteCode, /^ainv_/);
  await shot(page, '09-invite-member.png', '邀请成员：一次性邀请码可复制给队友');
  await page.locator('.modal-close').click();

  step('核验文件与 Git 状态');
  const auth = fs.readFileSync(path.join(repo, 'src/auth/auth.mjs'), 'utf8');
  assert.match(auth, /ALLOWED_ROLES/);
  const status = await spawnCaptureAsync('git', ['-C', repo, 'status', '--porcelain'], { timeoutMs: 30_000 });
  assert.equal(String(status.stdout).trim(), '', 'the uploader local repo should be clean after the fast-forward sync');
  const head = (await spawnCaptureAsync('git', ['-C', repo, 'rev-parse', 'HEAD'], { timeoutMs: 30_000 })).stdout.trim();
  const project = (await studio.service.call('getProject', { projectId: report.projectId })).project;
  assert.equal(project.packages[0].state, 'integrated');
  assert.equal(project.integrationHead, head);
  assert.equal(project.localOrigin.upToDate, true);
  assert.equal(project.packages[0].submission.checks[0].ok, true);
  assert.equal(project.packages[0].submission.runtime.permission, 'workspace-write');
  const finalRun = (await studio.service.call('getRun', { projectId: report.projectId, packageId: project.packages[0].id })).run;
  assert.equal(finalRun.workspaceCleaned, true, 'integration should clean the task workspace in the normal UI flow');
  report.result = {
    project: project.name,
    packageId: project.packages[0].id,
    commit: project.packages[0].submission.commit,
    integrationCommit: project.packages[0].submission.integrationCommit,
    integrationHead: project.integrationHead,
    changedFiles: project.packages[0].submission.changedFiles,
    checks: project.packages[0].submission.checks,
    runtime: project.packages[0].submission.runtime,
    inviteCodePrefix: inviteCode.slice(0, 5),
    sync: { state: 'up-to-date', localBranch: project.localOrigin.branch },
    workspaceCleaned: finalRun.workspaceCleaned,
    pageErrors,
  };
  assert.equal(pageErrors.length, 0, 'no uncaught renderer errors');
  step('UI E2E PASSED');
  console.log('\nUI E2E PASSED');
  console.log(JSON.stringify(report.result, null, 2));
  exitCode = 0;
} catch (error) {
  exitCode = 1;
  console.error('UI E2E FAILED:', error.stack || error);
  try { report.error = String(error.stack || error); } catch { /* ignore */ }
} finally {
  report.finishedAt = new Date().toISOString();
  report.passed = exitCode === 0;
  try { fs.writeFileSync(path.join(root, 'docs', 'studio-ui-e2e.json'), JSON.stringify(report, null, 2)); } catch { /* ignore */ }
  if (browser) await browser.close().catch(() => {});
  if (studio) await studio.close().catch(() => {});
  if (hub) await hub.close().catch(() => {});
  try { fs.rmSync(workRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* ignore temp */ }
  process.exitCode = exitCode;
}
