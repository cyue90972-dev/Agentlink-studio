/**
 * Real Edge regression for the full OVERLINK V5 UI now shipped in Studio:
 * two-page shell (dashboard + workspace), shipped app icon, real project data,
 * V5 canvases, command palette, run drawer log animation, reduced-motion. No model call.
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
const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-v5-ui-'));
let hub; let studio; let browser; let exitCode = 0;
const report = { startedAt: new Date().toISOString(), passed: false };

class BlockingMotionAgent extends EventEmitter {
  constructor() { super(); this._reject = null; }
  async newSession(cwd) { this.cwd = cwd; return { sessionId: 'v5-ui-session', configOptions: [] }; }
  async setConfigOption() { return { configOptions: [] }; }
  prompt() { return new Promise((_resolve, reject) => { this._reject = reject; }); }
  async cancel() { this.cancelCalled = true; }
  async closeSession() { return {}; }
  async dispose() { const reject = this._reject; this._reject = null; if (reject) reject(Object.assign(new Error('Client disposed.'), { code: 'BRIDGE_CLOSED' })); }
}

try {
  hub = await createHubServer({ dataDir: path.join(workRoot, 'hub'), host: '127.0.0.1', port: 0, quiet: true });
  process.env.AGENTLINK_STUDIO_NAME = 'V5 界面验收';
  process.env.AGENTLINK_STUDIO_HUB_URL = hub.url;
  process.env.AGENTLINK_STUDIO_HARNESS = 'dsh';
  studio = await createStudioWebServer({ dataDir: path.join(workRoot, 'studio'), port: 0, autoHub: false, agentFactory: async () => new BlockingMotionAgent() });
  await studio.service.call('bootstrap');

  const fixtures = [
    ['project-overlink', 'OVERLINK · 链路协同', '把跨地区协作的每次认领、执行、验收、集成，汇成一条清晰可追踪的交付链路。'],
    ['project-taskflow', 'TaskFlow 权限校验', '为注册接口补上角色校验，并把验收条件固化为可复用的工作包。'],
    ['project-docs', 'Sentinel Docs Relay', '跨地区文档同步与验收流水线。'],
  ];
  let projectId;
  for (const [dir, name, description] of fixtures) {
    const repo = path.join(workRoot, dir);
    fs.cpSync(path.join(root, 'examples', 'studio-demo-project'), repo, { recursive: true });
    const created = await studio.service.call('createProject', { folder: repo, name, description });
    if (!projectId) projectId = created.project.id;
    if (dir === 'project-overlink') {
      await studio.service.call('createPackage', { projectId, payload: { title: '补齐 OAuth 回调错误态', description: '把回调失败的结构化错误码接入项目详情。', owner: created.project.viewerMemberId, write: ['src/auth/'], acceptance: ['node verify/auth.mjs'] } });
      await studio.service.call('createPackage', { projectId, payload: { title: '接通新的 Git 传输适配器', description: '接入工作副本与集成分支。', owner: created.project.viewerMemberId, write: ['README.md'], acceptance: ['node verify/auth.mjs'] } });
    }
  }

  browser = await chromium.launch({ executablePath: edge, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage({ viewport: { width: 1420, height: 930 }, locale: 'zh-CN' });
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto(studio.url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.project-card', { timeout: 20_000 });
  await page.waitForTimeout(950);

  const shell = await page.evaluate(() => ({
    view: document.body.dataset.view,
    activeView: document.querySelector('.view.is-active')?.id,
    navCount: document.querySelectorAll('.sidebar .nav-item').length,
    navLabels: [...document.querySelectorAll('.sidebar .nav-item .nav-copy b')].map((el) => el.textContent.trim()),
    extraViews: document.querySelectorAll('#view-motion, #view-system').length,
    hasRemovedLabels: /动效实验|视觉规范/.test(document.body.innerText),
    cards: document.querySelectorAll('#project-grid .project-card').length,
    statProjects: document.querySelector('[data-stat="projects"]')?.textContent.trim(),
    statTotal: document.querySelector('[data-stat="total"]')?.textContent.trim(),
    heroTitle: document.querySelector('.hero-title')?.innerText.replace(/\s+/g, ' ').trim(),
    brandWidth: getComputedStyle(document.querySelector('.brand-mark')).width,
    brandBg: getComputedStyle(document.querySelector('.brand-mark')).backgroundImage,
    brandPlate: getComputedStyle(document.querySelector('.sidebar .brand')).backgroundColor,
    brandIcon: document.querySelector('.brand-mark img')?.getAttribute('src'),
    brandNatural: document.querySelector('.brand-mark img')?.naturalWidth,
    brandRects: document.querySelectorAll('.brand-mark svg rect').length,
    brandText: document.querySelector('.brand-name')?.textContent.trim(),
    revealAnimation: getComputedStyle(document.querySelector('#view-dashboard .hero.reveal')).animationName,
    titleAnimation: getComputedStyle(document.querySelector('#view-dashboard .hero-title > span')).animationName,
    aether: document.querySelector('#aether-canvas')?.width || 0,
    field: document.querySelector('#link-canvas')?.width || 0,
    bodyBg: getComputedStyle(document.body).backgroundColor,
    cardBg: getComputedStyle(document.querySelector('.project-card')).backgroundColor,
  }));
  assert.equal(shell.view, 'dashboard');
  assert.equal(shell.activeView, 'view-dashboard');
  assert.equal(shell.navCount, 2);
  assert.deepEqual(shell.navLabels, ['协同总览', '项目工作台']);
  assert.equal(shell.extraViews, 0);
  assert.equal(shell.hasRemovedLabels, false, 'the two extra design-demo pages are removed from the production UI');
  assert.equal(shell.cards, 3);
  assert.equal(shell.statProjects, '03');
  assert.equal(shell.heroTitle, '协同， 沿链路发生。');
  assert.equal(shell.brandWidth, '40px');
  assert.equal(shell.brandBg, 'none', 'the old blue-gradient mark is replaced by the shipped app icon');
  assert.equal(shell.brandPlate, 'rgba(0, 0, 0, 0)', 'the shipped app icon sits directly on the light sidebar with no plate');
  assert.equal(shell.brandIcon, './icon.png');
  assert.equal(shell.brandNatural, 256);
  assert.equal(shell.brandRects, 0);
  assert.equal(shell.brandText, 'AGENTLINK');
  assert.equal(shell.revealAnimation, 'revealUp');
  assert.equal(shell.titleAnimation, 'lineRise');
  assert.ok(shell.aether > 100 && shell.field > 100, 'both V5 canvases should be sized by the JS engine');
  assert.equal(shell.bodyBg, 'rgb(237, 240, 234)');
  assert.equal(shell.cardBg, 'rgba(255, 255, 255, 0.58)');
  report.v5Shell = '2-page V5 shell (协同总览 / 项目工作台); extra 动效实验 / 视觉规范 pages removed; 3 real project cards; shipped white-round blue/green app icon (studio/assets/icon.png) at 40px with no plate';
  report.canvas = { aetherWidth: shell.aether, linkFieldWidth: shell.field };
  await page.screenshot({ path: path.join(root, 'docs', 'screenshots', '20-v5-overview.png') });

  await page.hover('.project-card');
  await page.waitForTimeout(320);
  const bracketOpacity = await page.locator('.project-card .project-bracket').first().evaluate((el) => Number(getComputedStyle(el).opacity));
  assert.ok(bracketOpacity > 0.8, `project card hover brackets should appear (opacity ${bracketOpacity})`);
  report.hoverBrackets = 'V5 project cards show four signal-yellow corner brackets on hover';

  // Ctrl+K command palette -> search 项目工作台 -> Enter opens the real workspace.
  await page.keyboard.press('Control+k');
  await page.waitForSelector('.cmd-layer.is-open', { timeout: 5000 });
  await page.fill('#cmd-input', '项目工作台');
  await page.waitForTimeout(150);
  assert.equal(await page.locator('.cmd-item').count(), 1);
  await page.keyboard.press('Enter');
  await page.waitForSelector('#view-workspace.is-active', { timeout: 5000 });
  report.commandPalette = 'Ctrl+K -> search 项目工作台 -> Enter switches to the workspace via the V5 command palette';
  await page.click('[data-nav="dashboard"]');
  await page.waitForSelector('.project-card', { timeout: 20_000 });
  await page.locator('.project-card[data-id="' + projectId + '"]').click();
  await page.waitForSelector('.lane-idle .task-card', { timeout: 20_000 });
  await page.waitForTimeout(750);
  const workspace = await page.evaluate(() => ({
    view: document.body.dataset.view,
    title: document.querySelector('#ws-title')?.textContent,
    lanes: [...document.querySelectorAll('#board .lane')].map((el) => el.dataset.lane),
    tasks: document.querySelectorAll('#board .task-card').length,
    tags: document.querySelector('#ws-tags')?.innerText.replace(/\s+/g, ' ').trim(),
  }));
  assert.equal(workspace.view, 'workspace');
  assert.equal(workspace.title, 'OVERLINK · 链路协同');
  assert.deepEqual(workspace.lanes, ['idle', 'running', 'submitted', 'integrated']);
  assert.equal(workspace.tasks, 2);
  assert.match(workspace.tags, /范围清单 r\d+/);
  await page.screenshot({ path: path.join(root, 'docs', 'screenshots', '20-v5-workspace.png') });
  report.removedExtraPages = '动效实验 (V5 motion lab) and 视觉规范 (design protocol) are removed from nav, command palette and DOM; only 协同总览 + 项目工作台 remain';
  report.workspace = 'V5 project dossier + 4-lane task board rendered from the real Hub project detail';

  await page.locator('[data-action="run-task"]').first().click();
  await page.waitForSelector('.run-drawer.open', { timeout: 25_000 });
  await page.waitForSelector('.run-drawer .log-line.is-new', { timeout: 20_000 });
  const logAnimation = await page.locator('.run-drawer .log-line.is-new').first().evaluate((el) => getComputedStyle(el).animationName);
  assert.equal(logAnimation, 'logIn');
  assert.equal(await page.locator('.drawer-layer.open').count(), 1);
  await page.waitForTimeout(550);
  await page.screenshot({ path: path.join(root, 'docs', 'screenshots', '20-v5-run-drawer.png') });
  report.runDrawer = 'V5 execution-stream drawer opens from a real run; new log lines use V5 logIn animation';
  await page.locator('[data-drawer-cancel]').click();
  await page.waitForSelector('.lane-idle [data-action="run-task"]', { timeout: 30_000 });
  await page.click('[data-drawer-close]');
  await page.waitForTimeout(250);
  assert.equal(await page.locator('.drawer-layer.open').count(), 0);
  assert.deepEqual(pageErrors, []);

  const reducedPage = await browser.newPage({ viewport: { width: 1420, height: 930 }, locale: 'zh-CN', reducedMotion: 'reduce' });
  const reducedErrors = [];
  reducedPage.on('pageerror', (error) => reducedErrors.push(error.message));
  await reducedPage.goto(studio.url, { waitUntil: 'domcontentloaded' });
  await reducedPage.waitForSelector('.project-card', { timeout: 20_000 });
  const reduced = await reducedPage.evaluate(() => ({
    matches: matchMedia('(prefers-reduced-motion: reduce)').matches,
    mode: document.body.dataset.motion,
    reveal: getComputedStyle(document.querySelector('#view-dashboard .hero.reveal')).animationName,
    title: getComputedStyle(document.querySelector('#view-dashboard .hero-title > span')).animationName,
  }));
  assert.equal(reduced.matches, true);
  assert.equal(reduced.mode, 'reduce');
  assert.equal(reduced.reveal, 'none');
  assert.equal(reduced.title, 'none');
  assert.deepEqual(reducedErrors, []);
  await reducedPage.close();
  report.reducedMotion = 'prefers-reduced-motion reduces JS mode to reduce and disables V5 view/title reveal animations';

  report.passed = true;
  console.log('MOTION UI CHECK PASSED');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  exitCode = 1;
  console.error('MOTION UI CHECK FAILED:', error.stack || error);
  report.error = String(error.stack || error);
} finally {
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(root, 'docs', 'studio-motion-ui.json'), `${JSON.stringify(report, null, 2)}\n`);
  if (browser) await browser.close().catch(() => {});
  if (studio) await studio.close().catch(() => {});
  if (hub) await hub.close().catch(() => {});
  try { fs.rmSync(workRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* ignore */ }
  process.exitCode = exitCode;
}
