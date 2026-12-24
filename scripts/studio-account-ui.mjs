/** Real Edge UI regression for password login / recovery-code flow (no model call). */
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHubServer } from '../hub/server.mjs';
import { createStudioWebServer } from '../studio/web-server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-account-ui-'));
let hub; let studio; let browser; let exitCode = 0;
const report = { startedAt: new Date().toISOString(), passed: false };

try {
  hub = await createHubServer({ dataDir: path.join(workRoot, 'hub-data'), host: '127.0.0.1', port: 0, quiet: true });
  process.env.AGENTLINK_STUDIO_NAME = '账号界面测试';
  process.env.AGENTLINK_STUDIO_HUB_URL = hub.url;
  process.env.AGENTLINK_STUDIO_HARNESS = 'dsh';
  studio = await createStudioWebServer({ dataDir: path.join(workRoot, 'studio-data'), port: 0, autoHub: false });
  await studio.service.call('bootstrap');
  const originalSession = studio.service.store.sessionFor(hub.url);
  assert.ok(originalSession?.refreshToken);

  browser = await chromium.launch({ executablePath: edge, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage({ viewport: { width: 1420, height: 1000 }, locale: 'zh-CN' });
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto(studio.url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#btn-settings', { timeout: 20_000 });
  await page.click('#btn-settings');
  await page.waitForSelector('#set-account-password', { timeout: 10_000 });
  await page.fill('#set-account-password', 'ui-password-123');
  await page.click('#set-account-password-btn');
  await page.waitForFunction(() => document.querySelector('#set-account-recovery')?.textContent.includes('alrc_'), undefined, { timeout: 15_000 });
  const recoveryCode = (await page.locator('#set-account-recovery').innerText()).match(/alrc_[A-Za-z0-9_-]+/)[0];
  assert.match(recoveryCode, /^alrc_/);
  const setSession = studio.service.store.sessionFor(hub.url);
  assert.ok(hub.hub.state.users[setSession.userId].passwordHash.startsWith('scrypt$'));
  report.passwordSetViaUi = true;

  await page.locator('details summary').click();
  await page.fill('#set-login-name', '账号界面测试');
  await page.fill('#set-login-password', 'ui-password-123');
  await page.click('#set-account-login');
  await page.waitForSelector('#set-account-login', { state: 'detached', timeout: 15_000 });
  const afterLogin = studio.service.store.sessionFor(hub.url);
  assert.notEqual(afterLogin.token, setSession.token, 'UI login should replace the session with a fresh login token pair');
  assert.equal(afterLogin.userId, setSession.userId);
  report.loginViaUi = true;

  await page.click('#btn-settings');
  await page.waitForSelector('#set-account-state', { timeout: 10_000 });
  assert.match(await page.locator('#set-account-state').innerText(), /已设置密码/);
  await page.locator('details summary').click();
  await page.fill('#set-login-name', '账号界面测试');
  await page.fill('#set-recovery-code', recoveryCode);
  await page.fill('#set-recovery-password', 'ui-new-password-456');
  await page.click('#set-account-recover');
  await page.waitForSelector('#set-account-recover', { state: 'detached', timeout: 15_000 });
  const afterRecover = studio.service.store.sessionFor(hub.url);
  assert.equal(afterRecover.userId, setSession.userId);
  assert.notEqual(afterRecover.refreshToken, afterLogin.refreshToken, 'recovery should rotate the refresh token');
  report.recoveryViaUi = true;
  assert.deepEqual(pageErrors, []);
  report.passed = true;
  console.log('ACCOUNT UI CHECK PASSED');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  exitCode = 1;
  console.error('ACCOUNT UI CHECK FAILED:', error.stack || error);
  report.error = String(error.stack || error);
} finally {
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(root, 'docs', 'studio-account-ui.json'), JSON.stringify(report, null, 2));
  if (browser) await browser.close().catch(() => {});
  if (studio) await studio.close().catch(() => {});
  if (hub) await hub.close().catch(() => {});
  try { fs.rmSync(workRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* ignore */ }
  process.exitCode = exitCode;
}
