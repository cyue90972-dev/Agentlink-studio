#!/usr/bin/env node
/**
 * Capture clean, PII-free OVERLINK V6 screenshots from the real Studio UI
 * (no personal user paths, no localhost ports, no internal test fixture names)
 * and bundle them into website/assets/.
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createHubServer } from '../hub/server.mjs';
import { createStudioWebServer } from '../studio/web-server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const assetsDir = path.join(root, 'website', 'assets');
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-web-shots-'));

class DemoAgent extends EventEmitter {
  constructor() { super(); this._reject = null; }
  async newSession(cwd) { this.cwd = cwd; return { sessionId: 'v6-shot-session', configOptions: [] }; }
  async setConfigOption() { return { configOptions: [] }; }
  prompt() { return new Promise((_resolve, reject) => { this._reject = reject; }); }
  async cancel() {}
  async closeSession() { return {}; }
  async dispose() { const r = this._reject; this._reject = null; if (r) r(Object.assign(new Error('Disposed'), { code: 'BRIDGE_CLOSED' })); }
}

fs.mkdirSync(assetsDir, { recursive: true });

// Copy verified clean app icon & run-drawer asset
fs.copyFileSync(path.join(root, 'studio', 'assets', 'icon.png'), path.join(assetsDir, 'icon.png'));
fs.copyFileSync(path.join(root, 'docs', 'screenshots', '20-v5-run-drawer.png'), path.join(assetsDir, 'v6-run-drawer.png'));

let hub;
let studio;
let browser;

try {
  hub = await createHubServer({ dataDir: path.join(workRoot, 'hub'), host: '127.0.0.1', port: 0, quiet: true });
  process.env.AGENTLINK_STUDIO_NAME = '林澈';
  process.env.AGENTLINK_STUDIO_HUB_URL = hub.url;
  process.env.AGENTLINK_STUDIO_HARNESS = 'dsh';
  studio = await createStudioWebServer({
    dataDir: path.join(workRoot, 'studio'),
    port: 0,
    autoHub: false,
    agentFactory: async () => new DemoAgent(),
  });
  await studio.service.call('bootstrap');

  const fixtures = [
    ['overlink-relay', 'OVERLINK · 跨地区协作', '不同地区成员认领隔离写范围，派发本机 Agent 修改并由 Hub 验收集成。'],
    ['taskflow-auth', 'TaskFlow 权限校验', '为注册接口补齐角色白名单校验与自动化验收命令。'],
    ['sentinel-docs', 'Sentinel 文档流水线', '多 Agent 并行维护 API 契约与部署手册，避免互相覆盖。'],
  ];
  let mainProjectId;
  for (const [dir, name, description] of fixtures) {
    const repo = path.join(workRoot, dir);
    fs.cpSync(path.join(root, 'examples', 'studio-demo-project'), repo, { recursive: true });
    const created = await studio.service.call('createProject', { folder: repo, name, description });
    if (!mainProjectId) {
      mainProjectId = created.project.id;
      await studio.service.call('createPackage', {
        projectId: mainProjectId,
        payload: {
          title: '补齐注册接口角色校验',
          description: '在 src/auth/auth.mjs 使用 ALLOWED_ROLES 校验 role 并通过验收。',
          owner: created.project.viewerMemberId,
          write: ['src/auth/'],
          acceptance: ['node verify/auth.mjs'],
        },
      });
      await studio.service.call('createPackage', {
        projectId: mainProjectId,
        payload: {
          title: '更新计费模块边界说明',
          description: '整理 README 与计费接口契约说明，不触碰核心认证目录。',
          owner: created.project.viewerMemberId,
          write: ['src/billing/', 'README.md'],
          acceptance: ['node verify/billing.mjs'],
        },
      });
      // Seed realistic team invites for the members modal showcase
      await studio.service.call('inviteMember', { projectId: mainProjectId, name: '周明' });
      await studio.service.call('inviteMember', { projectId: mainProjectId, name: '陈岚' });
      await studio.service.call('inviteMember', { projectId: mainProjectId, name: '苏晚' });
    }
  }

  browser = await chromium.launch({ executablePath: edge, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
  await page.goto(studio.url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.project-card', { timeout: 20_000 });
  await page.waitForTimeout(950);

  const sanitizeDom = async () => {
    await page.evaluate(() => {
      document.querySelectorAll('.uplink-path code, .uplink code').forEach((el) => {
        el.textContent = 'D:\\Projects\\overlink-relay';
      });
      const hubText = document.querySelector('#hub-status .tele-name span');
      if (hubText) hubText.textContent = 'hub.agentlink.example.com';
      document.querySelectorAll('.info-box, .modal-body input').forEach((el) => {
        if (el.tagName === 'INPUT' && /^http:\/\/127\.0\.0\.1:\d+/.test(el.value)) {
          el.value = 'https://hub.agentlink.example.com';
        } else if (el.innerHTML && /http:\/\/127\.0\.0\.1:\d+/.test(el.innerHTML)) {
          el.innerHTML = el.innerHTML.replace(/http:\/\/127\.0\.0\.1:\d+/g, 'https://hub.agentlink.example.com');
        }
      });
      let inviteIdx = 1;
      document.querySelectorAll('.invite-code').forEach((el) => {
        el.textContent = `ainv_demo_0${inviteIdx++}_x9K2mPqR`;
      });
    });
  };

  // 1. V6 Overview (Light)
  await sanitizeDom();
  await page.screenshot({ path: path.join(assetsDir, 'v6-overview-light.png') });

  // 2. V6 Workspace Kanban (Light)
  await page.locator('.project-card', { hasText: 'OVERLINK · 跨地区协作' }).click();
  await page.waitForSelector('.task-card', { timeout: 15_000 });
  await page.waitForTimeout(700);
  await sanitizeDom();
  await page.screenshot({ path: path.join(assetsDir, 'v6-workspace-light.png') });

  // 3. V6 Scope Map (Light)
  await page.click('#ws-subtabs [data-ws-tab="scopemap"]');
  await page.waitForSelector('.scopemap-row', { timeout: 10_000 });
  await page.waitForTimeout(450);
  await sanitizeDom();
  await page.screenshot({ path: path.join(assetsDir, 'v6-scopemap-light.png') });

  // 4. V6 Scope Editor Modal (clean demo names)
  await page.click('#ws-subtabs [data-ws-tab="board"]');
  await page.waitForTimeout(250);
  await page.locator('[data-action="new-package"]').first().click();
  await page.waitForSelector('.scope-split-body, .tree-row', { timeout: 10_000 });
  await page.waitForTimeout(400);
  await sanitizeDom();
  await page.screenshot({ path: path.join(assetsDir, 'v6-scope-editor.png') });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);

  // 5. V6 Members & Invites Modal (clean HTTPS domain + masked demo invite codes)
  await page.locator('[data-action="open-invite"]').first().click();
  await page.waitForSelector('.member-row', { timeout: 10_000 });
  await page.waitForTimeout(350);
  await sanitizeDom();
  await page.screenshot({ path: path.join(assetsDir, 'v6-role-members.png') });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);

  // 6. V6 Settings & Multi-Harness Modal (clean demo profile + HTTPS Hub URL)
  await page.locator('#btn-settings').click();
  await page.waitForSelector('.settings-group, .modal-shell', { timeout: 10_000 });
  await page.waitForTimeout(350);
  await sanitizeDom();
  await page.screenshot({ path: path.join(assetsDir, 'v6-harness-settings.png') });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);

  // 7. V6 Night Graphite Dark Workspace
  await page.click('#btn-toggle-theme');
  await page.waitForTimeout(550);
  await sanitizeDom();
  await page.screenshot({ path: path.join(assetsDir, 'v6-workspace-dark.png') });

  console.log('Captured all clean V6 website screenshots to website/assets/');
} finally {
  if (browser) await browser.close().catch(() => {});
  if (studio) await studio.close().catch(() => {});
  if (hub) await hub.close().catch(() => {});
  fs.rmSync(workRoot, { recursive: true, force: true });
}
