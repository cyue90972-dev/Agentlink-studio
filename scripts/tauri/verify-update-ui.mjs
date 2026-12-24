#!/usr/bin/env node
/** Verify the Studio Settings updater UI in the real Tauri WebView (0.2.3 + local update server). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { spawnCaptureAsync } from '../../src/spawn-capture-async.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const arg = (name, fallback = null) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const exe = path.resolve(arg('exe', path.join(process.env.LOCALAPPDATA || '', 'AgentLink Studio', 'agentlink-studio.exe')));
const expectVersion = arg('expect-version', '0.2.3');
const reportPath = path.resolve(arg('report', path.join(root, 'docs', 'tauri-update-ui-verification.json')));
const screenshotPath = path.resolve(arg('screenshot', path.join(root, 'docs', 'screenshots', '14-tauri-update-settings.png')));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const assert = (ok, message) => { if (!ok) throw new Error(message); };
async function waitFor(predicate, timeoutMs, message) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { const value = await predicate(); if (value) return value; } catch { /* retry */ }
    await sleep(250);
  }
  throw new Error(`Timeout: ${message}`);
}
async function freePort() { return new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }

const report = { startedAt: new Date().toISOString(), exe, expectVersion, steps: [] };
let tempRoot; let child = null; let browser = null; let exited = false; let exitInfo = null; let stderr = ''; let exitCode = 0;

try {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-update-ui-'));
  const debugPort = await freePort(); const hubPort = await freePort();
  const env = { ...process.env, AGENTLINK_STUDIO_DATA_DIR: path.join(tempRoot, 'data'), AGENTLINK_STUDIO_HUB_URL: `http://127.0.0.1:${hubPort}`, AGENTLINK_STUDIO_NAME: 'Update UI Verify', AGENTLINK_TAURI_REMOTE_DEBUG_PORT: String(debugPort) };
  for (const name of ['CHROME_CRASHPAD_PIPE_NAME', 'ELECTRON_RUN_AS_NODE', 'WEBVIEW2_USER_DATA_FOLDER', 'WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS']) delete env[name];
  child = spawn(exe, [], { cwd: path.dirname(exe), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
  child.stdout.on('data', () => {});
  child.stderr.on('data', (data) => { if (stderr.length < 8000) stderr += String(data); });
  child.once('exit', (code, signal) => { exited = true; exitInfo = { code, signal }; });
  const cdp = await waitFor(async () => {
    if (exited) throw new Error(`exe exited: ${JSON.stringify(exitInfo)} ${stderr}`);
    const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(1000) });
    if (!response.ok) return false;
    return (await response.json()).find((page) => page.type === 'page' && /^http:\/\/127\.0\.0\.1:\d+\//.test(page.url) && page.title === 'AgentLink Studio') || null;
  }, 60_000, 'Studio page did not load');
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
  const page = browser.contexts().flatMap((context) => context.pages()).find((p) => p.url() === cdp.url);
  await page.waitForLoadState('domcontentloaded');
  await page.waitForSelector('#btn-settings', { timeout: 20_000 });
  await page.locator('#btn-settings').click();
  await page.waitForSelector('#set-update-check', { timeout: 10_000 });
  await waitFor(async () => (await page.locator('#set-update-version').innerText()).includes(expectVersion), 10_000, 'settings did not show Tauri app version');
  report.versionText = await page.locator('#set-update-version').innerText();
  report.checkButtonVisible = await page.locator('#set-update-check').isVisible();
  assert(report.checkButtonVisible, 'update check button not visible');
  await page.locator('#set-update-check').click();
  await waitFor(async () => {
    const text = await page.locator('#set-update-status').innerText();
    return text.includes('已是最新') || text.includes('发现新版本') || text.includes('失败');
  }, 20_000, 'update check did not finish');
  report.statusText = await page.locator('#set-update-status').innerText();
  assert(report.statusText.includes('已是最新'), `expected up-to-date status, got: ${report.statusText}`);
  await page.screenshot({ path: screenshotPath });
  report.screenshot = path.relative(root, screenshotPath).replaceAll('\\', '/');
  report.steps.push('settings modal shows Tauri version');
  report.steps.push('clicked 检查更新; localhost page invoked updater and reported up-to-date');
  await browser.close(); browser = null;
  const close = await spawnCaptureAsync('powershell.exe', ['-NoProfile', '-Command', `$p=Get-Process -Id ${child.pid} -ErrorAction SilentlyContinue; if($p){ $p.CloseMainWindow() | Out-Null; Write-Output 'close-sent' }`], { timeoutMs: 20_000, windowsHide: true, encoding: 'utf8' });
  assert(String(close.stdout).includes('close-sent'), 'could not send WM_CLOSE');
  await waitFor(() => exited, 15_000, 'app did not exit after close');
  report.exit = exitInfo;
  report.passed = true;
  console.log('TAURI UPDATE UI VERIFICATION PASSED');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  exitCode = 1;
  console.error('TAURI UPDATE UI VERIFICATION FAILED:', error.stack || error);
  if (stderr) console.error('stderr:', stderr.slice(0, 1500));
  report.error = String(error.stack || error);
} finally {
  report.finishedAt = new Date().toISOString();
  if (browser) await browser.close().catch(() => {});
  if (child && !exited) { try { child.kill(); } catch { /* ignore */ } }
  if (tempRoot) { try { await sleep(400); fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 }); } catch { /* ignore */ } }
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  process.exitCode = exitCode;
}
