/**
 * Real Edge UI regression for the C/D additions (no model call):
 * dependency-blocked package card -> package editor dependency + per-package
 * harness -> save harness -> invite revoke -> invite renew -> concurrency setting.
 */
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHubServer } from '../hub/server.mjs';
import { createStudioWebServer } from '../studio/web-server.mjs';
import { spawnCaptureAsync } from '../src/spawn-capture-async.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-collab-ui-'));
const repo = path.join(workRoot, 'project');
const shots = path.join(root, 'docs', 'screenshots');
let hub; let studio; let browser; let exitCode = 0;
const report = { startedAt: new Date().toISOString(), passed: false };

async function git(args) {
  const result = await spawnCaptureAsync('git', ['-C', repo, ...args], { timeoutMs: 30_000 });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

try {
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, 'a.txt'), 'base a\n');
  fs.writeFileSync(path.join(repo, 'b.txt'), 'base b\n');
  fs.writeFileSync(path.join(repo, 'c.txt'), 'base c\n');
  fs.writeFileSync(path.join(repo, 'README.md'), '# Collaboration UI fixture\n');
  await git(['init', '-b', 'main']);
  await git(['config', 'user.name', 'Collab UI Tester']);
  await git(['config', 'user.email', 'collab-ui@example.invalid']);
  await git(['config', 'core.autocrlf', 'false']);
  await git(['add', '-A']);
  await git(['commit', '-m', 'Initial collaboration UI fixture']);

  hub = await createHubServer({ dataDir: path.join(workRoot, 'hub-data'), host: '127.0.0.1', port: 0, quiet: true });
  process.env.AGENTLINK_STUDIO_NAME = '协作界面测试';
  process.env.AGENTLINK_STUDIO_HUB_URL = hub.url;
  process.env.AGENTLINK_STUDIO_HARNESS = 'dsh';
  studio = await createStudioWebServer({ dataDir: path.join(workRoot, 'studio-data'), port: 0, autoHub: false });
  await studio.service.call('bootstrap');
  const created = await studio.service.call('createProject', { folder: repo, name: '协作界面 · 依赖/邀请/Harness', description: 'C/D UI fixture' });
  const projectId = created.project.id;
  const basePkg = (await studio.service.call('createPackage', {
    projectId,
    payload: { title: '基础工作包', description: '先完成 a.txt。', owner: created.project.viewerMemberId, write: ['a.txt'] },
  })).project.packages.find((p) => p.title === '基础工作包');
  const depPkg = (await studio.service.call('createPackage', {
    projectId,
    payload: {
      title: '依赖工作包', description: '等基础工作包集成后才能开始。', owner: created.project.viewerMemberId,
      write: ['b.txt'], dependsOn: [basePkg.id], harness: 'gemini',
    },
  })).project.packages.find((p) => p.title === '依赖工作包');
  const invited = await studio.service.call('inviteMember', { projectId, name: '待撤销成员' });
  const oldCode = invited.invite.inviteCode;

  browser = await chromium.launch({ executablePath: edge, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage({ viewport: { width: 1420, height: 940 }, locale: 'zh-CN' });
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto(studio.url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.project-card', { timeout: 20_000 });
  await page.locator('.project-card').click();
  await page.waitForSelector(`[data-package="${depPkg.id}"]`, { timeout: 20_000 });

  const depCard = page.locator(`[data-package="${depPkg.id}"]`);
  assert.match(await depCard.innerText(), /等待依赖工作包集成后才能认领/);
  assert.equal(await depCard.locator('[data-action="run-task"]').count(), 0, 'dependency-blocked card must not offer run-task');
  assert.match(await depCard.innerText(), /Gemini CLI/, 'card should show the per-package harness');
  assert.equal(await page.locator(`[data-package="${basePkg.id}"] [data-action="run-task"]`).count(), 1);
  await page.screenshot({ path: path.join(shots, '15-collab-dependencies.png') });
  report.dependencyCard = 'blocked with run-task hidden; package harness chip visible';

  await depCard.locator('[data-action="edit-package"]').click();
  await page.waitForSelector('#pkg-harness', { timeout: 10_000 });
  assert.equal(await page.locator('#pkg-harness').inputValue(), 'gemini');
  assert.equal(await page.locator(`input[name="pkg-dep"][value="${basePkg.id}"]`).isChecked(), true);
  await page.screenshot({ path: path.join(shots, '16-collab-package-editor.png') });
  await page.selectOption('#pkg-harness', 'codex');
  await page.click('#pkg-save');
  await page.waitForSelector('#pkg-harness', { state: 'detached', timeout: 15_000 });
  const afterEdit = await studio.service.call('getProject', { projectId });
  assert.equal(afterEdit.project.packages.find((p) => p.id === depPkg.id).harness, 'codex');
  report.packageEditor = 'dependency checkbox checked; harness saved as codex through UI';

  await page.locator('[data-action="invite"]').click();
  await page.waitForSelector('[data-revoke-invite]', { timeout: 10_000 });
  assert.match(await page.locator('.invite-code').first().innerText(), /^ainv_/);
  await page.locator('[data-revoke-invite]').click();
  await page.waitForSelector('[data-renew-invite]', { timeout: 15_000 });
  const afterRevoke = await studio.service.call('getProject', { projectId });
  const revokedMember = afterRevoke.project.members.find((m) => m.id === invited.invite.id);
  assert.equal(revokedMember.inviteCode, null);
  assert.ok(revokedMember.inviteRevokedAt);
  await page.screenshot({ path: path.join(shots, '17-invite-lifecycle.png') });
  await page.locator('[data-renew-invite]').click();
  await page.waitForSelector('.invite-new .invite-code', { timeout: 15_000 });
  const newCode = (await page.locator('.invite-new .invite-code').innerText()).trim();
  assert.match(newCode, /^ainv_/);
  assert.notEqual(newCode, oldCode);
  const afterRenew = await studio.service.call('getProject', { projectId });
  assert.equal(afterRenew.project.members.find((m) => m.id === invited.invite.id).inviteCode, newCode);
  report.inviteLifecycle = 'revoke immediately invalidated code; renew generated a new code';
  await page.locator('[data-modal-close]').first().click();
  await page.waitForSelector('.modal', { state: 'detached', timeout: 10_000 }).catch(() => {});

  await page.click('#btn-settings');
  await page.waitForSelector('#set-concurrency', { timeout: 10_000 });
  assert.equal(await page.locator('#set-concurrency').inputValue(), '1');
  await page.fill('#set-concurrency', '2');
  await page.click('#set-save');
  await page.waitForSelector('#set-concurrency', { state: 'detached', timeout: 15_000 });
  assert.equal(studio.service.store.profile.maxConcurrentRuns, 2);
  report.concurrencySetting = 'settings exposes maxConcurrentRuns and persists 2';
  assert.deepEqual(pageErrors, []);
  report.passed = true;
  console.log('COLLAB UI CHECK PASSED');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  exitCode = 1;
  console.error('COLLAB UI CHECK FAILED:', error.stack || error);
  report.error = String(error.stack || error);
} finally {
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(root, 'docs', 'studio-collab-ui.json'), JSON.stringify(report, null, 2));
  if (browser) await browser.close().catch(() => {});
  if (studio) await studio.close().catch(() => {});
  if (hub) await hub.close().catch(() => {});
  try { fs.rmSync(workRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* ignore */ }
  process.exitCode = exitCode;
}
