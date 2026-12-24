/**
 * Real Edge UI regression for project role matrix + member management (no model call):
 * owner changes joined member roles, removes a member, transfers ownership.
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
import { PROTOCOL_VERSION, PROTOCOL_HEADER } from '../src/protocol.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-roles-ui-'));
const repo = path.join(workRoot, 'project');
const shots = path.join(root, 'docs', 'screenshots');
const report = { startedAt: new Date().toISOString(), passed: false };
let hub; let studio; let browser; let exitCode = 0; let pageErrors = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function git(args) {
  const result = await spawnCaptureAsync('git', ['-C', repo, ...args], { timeoutMs: 30_000 });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}
async function waitFor(fn, timeoutMs = 15_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await fn()) return;
    await sleep(120);
  }
  throw new Error('Timed out waiting for UI state');
}

try {
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, 'a.txt'), 'base a\n');
  fs.writeFileSync(path.join(repo, 'README.md'), '# Role UI fixture\n');
  await git(['init', '-b', 'main']);
  await git(['config', 'user.name', 'Role UI Tester']);
  await git(['config', 'user.email', 'role-ui@example.invalid']);
  await git(['config', 'core.autocrlf', 'false']);
  await git(['add', '-A']);
  await git(['commit', '-m', 'Initial role UI fixture']);

  hub = await createHubServer({ dataDir: path.join(workRoot, 'hub-data'), host: '127.0.0.1', port: 0, quiet: true, allowOpenRegistration: true });
  process.env.AGENTLINK_STUDIO_NAME = '角色界面负责人';
  process.env.AGENTLINK_STUDIO_HUB_URL = hub.url;
  process.env.AGENTLINK_STUDIO_HARNESS = 'dsh';
  studio = await createStudioWebServer({ dataDir: path.join(workRoot, 'studio-data'), port: 0, autoHub: false });
  await studio.service.call('bootstrap');
  const created = await studio.service.call('createProject', { folder: repo, name: '角色矩阵界面测试', description: 'role UI fixture' });
  const projectId = created.project.id;
  const ownerToken = studio.service.store.sessionFor(hub.url).token;
  const api = async (method, route, token, body) => {
    const headers = { [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) };
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`${hub.url}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, json: await response.json() };
  };
  const bob = (await api('POST', '/api/users/register', null, { name: 'Bob Role UI' })).json;
  const carol = (await api('POST', '/api/users/register', null, { name: 'Carol Role UI' })).json;
  const inviteBob = await api('POST', `/api/projects/${projectId}/members`, ownerToken, { name: 'Bob Role UI' });
  const inviteCarol = await api('POST', `/api/projects/${projectId}/members`, ownerToken, { name: 'Carol Role UI' });
  assert.equal(inviteBob.status, 200);
  assert.equal(inviteCarol.status, 200);
  assert.equal((await api('POST', '/api/invites/accept', bob.token, { code: inviteBob.json.invite.inviteCode })).status, 200);
  assert.equal((await api('POST', '/api/invites/accept', carol.token, { code: inviteCarol.json.invite.inviteCode })).status, 200);
  const bobMemberId = inviteBob.json.invite.id;
  const carolMemberId = inviteCarol.json.invite.id;
  report.initialMembers = ['角色界面负责人', 'Bob Role UI', 'Carol Role UI'];
  const pendingInvite = await api('POST', `/api/projects/${projectId}/members`, ownerToken, { name: 'Pending Remove UI' });
  assert.equal(pendingInvite.status, 200);
  const pendingMemberId = pendingInvite.json.invite.id;

  browser = await chromium.launch({ executablePath: edge, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage({ viewport: { width: 1420, height: 940 }, locale: 'zh-CN' });
  pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('dialog', (dialog) => dialog.accept());
  await page.goto(studio.url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.project-card', { timeout: 20_000 });
  await page.locator('.project-card').click();
  await page.waitForSelector('[data-action="invite"]', { timeout: 20_000 });
  await page.locator('[data-action="invite"]').click();
  await page.waitForSelector('[data-role-select]', { timeout: 10_000 });
  assert.equal(await page.locator(`[data-role-select][data-member-id="${bobMemberId}"]`).count(), 1);
  assert.equal(await page.locator(`[data-role-select][data-member-id="${carolMemberId}"]`).count(), 1);
  await page.screenshot({ path: path.join(shots, '18-role-members.png') });
  await page.locator(`[data-remove-member][data-member-id="${pendingMemberId}"]`).click();
  await waitFor(async () => !(await studio.service.call('getProject', { projectId })).project.members.some((m) => m.id === pendingMemberId));
  await page.waitForFunction((id) => !document.querySelector(`[data-remove-member][data-member-id="${id}"]`), pendingMemberId);
  report.removedPendingInvite = 'owner removed a pending invitation through the member modal';

  await page.selectOption(`[data-role-select][data-member-id="${bobMemberId}"]`, 'reviewer');
  await waitFor(async () => (await studio.service.call('getProject', { projectId })).project.members.find((m) => m.id === bobMemberId)?.role === 'reviewer');
  await page.waitForFunction((id) => document.querySelector(`[data-role-select][data-member-id="${id}"]`)?.value === 'reviewer', bobMemberId);
  report.reviewerRole = 'owner changed Bob to reviewer through the member modal';

  await page.selectOption(`[data-role-select][data-member-id="${bobMemberId}"]`, 'admin');
  await waitFor(async () => (await studio.service.call('getProject', { projectId })).project.members.find((m) => m.id === bobMemberId)?.role === 'admin');
  await page.waitForFunction((id) => document.querySelector(`[data-role-select][data-member-id="${id}"]`)?.value === 'admin', bobMemberId);
  report.adminRole = 'owner changed Bob to admin through the member modal';

  await page.locator(`[data-remove-member][data-member-id="${carolMemberId}"]`).click();
  await waitFor(async () => !(await studio.service.call('getProject', { projectId })).project.members.some((m) => m.id === carolMemberId));
  await page.waitForFunction((name) => !document.querySelector('.member-list')?.textContent.includes(name), 'Carol Role UI');
  report.removedMember = 'owner removed Carol through the member modal';
  await page.locator(`[data-transfer-owner][data-member-id="${bobMemberId}"]`).click();
  await waitFor(async () => (await studio.service.call('getProject', { projectId })).project.viewerRole === 'admin');
  const afterTransfer = (await studio.service.call('getProject', { projectId })).project;
  assert.equal(afterTransfer.viewerRole, 'admin');
  assert.equal(afterTransfer.members.find((m) => m.id === bobMemberId)?.role, 'owner');
  await page.waitForFunction(() => document.querySelector('.role-badge')?.textContent.includes('管理员'), undefined, { timeout: 10_000 });
  report.transferredOwner = 'owner transferred ownership to Bob; former owner is admin';
  await page.locator('#leave-project').click();
  await waitFor(async () => studio.service.store.record(projectId) === null);
  await page.waitForSelector('[data-action="new-project"]', { timeout: 15_000 });
  assert.equal((await studio.service.call('bootstrap')).projects.some((p) => p.id === projectId), false);
  report.leftProject = 'former owner left the project through the member modal';

  assert.deepEqual(pageErrors, []);
  report.passed = true;
  console.log('ROLES UI CHECK PASSED');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  exitCode = 1;
  report.pageErrors = pageErrors;
  console.error('ROLES UI CHECK FAILED:', error.stack || error);
  report.error = String(error.stack || error);
} finally {
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(root, 'docs', 'studio-roles-ui.json'), `${JSON.stringify(report, null, 2)}\n`);
  if (browser) await browser.close().catch(() => {});
  if (studio) await studio.close().catch(() => {});
  if (hub) await hub.close().catch(() => {});
  try { fs.rmSync(workRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* ignore */ }
  process.exitCode = exitCode;
}
