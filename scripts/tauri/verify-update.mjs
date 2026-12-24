#!/usr/bin/env node
/**
 * End-to-end updater check against a locally running update server:
 *   installed old exe -> CDP page -> invoke('app_version'/'check_update') on
 *   the localhost page -> invoke('install_update') -> old process exits ->
 *   wait for installed exe to match the new build hash + registry version.
 *
 * Prereqs: update server reachable at the URL configured in tauri.conf.json
 * (default http://127.0.0.1:8791/latest.json) and its latest.json points to a
 * signed newer installer whose payload exe hash equals --new-exe.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { spawnCaptureAsync } from '../../src/spawn-capture-async.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const arg = (name, fallback = null) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const installedExe = path.resolve(arg('exe', path.join(process.env.LOCALAPPDATA || '', 'AgentLink Studio', 'agentlink-studio.exe')));
const newExe = path.resolve(arg('new-exe', ''));
const expectVersion = arg('expect-version', '0.2.3');
const reportPath = path.resolve(arg('report', path.join(root, 'docs', 'tauri-update-verification.json')));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
async function waitFor(predicate, timeoutMs, message) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { const value = await predicate(); if (value) return value; } catch { /* retry */ }
    await sleep(500);
  }
  throw new Error(`Timeout: ${message}`);
}
async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
  });
}

const report = { startedAt: new Date().toISOString(), installedExe, expectVersion, steps: [] };
let tempRoot; let child = null; let browser = null; let exitInfo = null; let stderr = '';
let exitCode = 0;

try {
  assert(fs.existsSync(installedExe), `installed old exe missing: ${installedExe}`);
  assert(newExe && fs.existsSync(newExe), `new exe missing / --new-exe not given: ${newExe}`);
  report.oldExeSha256 = sha256(installedExe);
  report.newExeSha256 = sha256(newExe);
  assert(report.oldExeSha256 !== report.newExeSha256, 'install exe and new exe are identical; not a meaningful update test');

  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-update-verify-'));
  const debugPort = await freePort();
  const hubPort = await freePort();
  const env = {
    ...process.env, AGENTLINK_STUDIO_DATA_DIR: path.join(tempRoot, 'data'), AGENTLINK_STUDIO_HUB_URL: `http://127.0.0.1:${hubPort}`,
    AGENTLINK_STUDIO_NAME: 'Tauri Update Verify', AGENTLINK_TAURI_REMOTE_DEBUG_PORT: String(debugPort),
  };
  for (const name of ['CHROME_CRASHPAD_PIPE_NAME', 'ELECTRON_RUN_AS_NODE', 'WEBVIEW2_USER_DATA_FOLDER', 'WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS']) delete env[name];

  child = spawn(installedExe, [], { cwd: path.dirname(installedExe), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
  child.stdout.on('data', () => {});
  child.stderr.on('data', (data) => { if (stderr.length < 8000) stderr += String(data); });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => { exitInfo = { code, signal }; resolve(exitInfo); }));
  report.steps.push('old installed Tauri exe launched');

  const cdpPage = await waitFor(async () => {
    if (exitInfo) throw new Error(`old exe exited before page loaded: ${JSON.stringify(exitInfo)} ${stderr}`);
    const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(1000) });
    if (!response.ok) return false;
    const pages = await response.json();
    return pages.find((page) => page.type === 'page' && /^http:\/\/127\.0\.0\.1:\d+\//.test(page.url) && page.title === 'AgentLink Studio') || null;
  }, 60_000, 'Tauri WebView did not load Studio page');

  browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
  const page = browser.contexts().flatMap((context) => context.pages()).find((p) => p.url() === cdpPage.url);
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(() => document.body.innerText.includes('项目工作台'), null, { timeout: 20_000 });
  report.steps.push('CDP connected to real Studio page');
  report.remoteTauriAvailable = await page.evaluate(() => Boolean(window.__TAURI__?.core?.invoke));
  assert(report.remoteTauriAvailable, 'window.__TAURI__.core.invoke is not available on the localhost page (remote capability missing)');

  report.beforeVersion = await page.evaluate(async () => await window.__TAURI__.core.invoke('app_version'));
  assert(report.beforeVersion !== expectVersion, `before version already equals ${expectVersion}`);
  report.steps.push(`app_version before update = ${report.beforeVersion}`);

  const update = await page.evaluate(async () => await window.__TAURI__.core.invoke('check_update'));
  assert(update && update.version === expectVersion, `check_update returned ${JSON.stringify(update)} (expected ${expectVersion})`);
  report.update = update;
  report.steps.push(`check_update found ${update.version}`);

  // Fire and forget: on Windows the updater exits this process after launching the NSIS installer.
  await page.evaluate(() => { window.__TAURI__.core.invoke('install_update').catch(() => {}); return true; });
  report.steps.push('install_update invoked');
  const exitResult = await Promise.race([exited, sleep(120_000).then(() => { throw new Error('old process did not exit after install_update'); })]);
  report.oldProcessExit = exitResult;
  report.steps.push('old process exited after launching updater');

  // NSIS-installed exe bytes are not required to equal the pre-bundle target
  // exe byte-for-byte, so verify the installed file's version resource.
  let installedVersion = '';
  await waitFor(async () => {
    const result = await spawnCaptureAsync('powershell.exe', ['-NoProfile', '-Command', `(Get-Item -LiteralPath '${installedExe.replaceAll("'", "''")}').VersionInfo.ProductVersion`], { timeoutMs: 20_000, windowsHide: true, encoding: 'utf8' });
    installedVersion = String(result.stdout).trim();
    return installedVersion === expectVersion;
  }, 180_000, `installed exe ProductVersion did not become ${expectVersion} (got ${installedVersion})`);
  report.afterExeProductVersion = installedVersion;
  report.afterExeSha256 = sha256(installedExe);
  report.steps.push(`installed exe ProductVersion = ${installedVersion}`);

  let registryVersion = '';
  await waitFor(async () => {
    const registry = await spawnCaptureAsync('powershell.exe', ['-NoProfile', '-Command', "(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\AgentLink Studio' -ErrorAction SilentlyContinue).DisplayVersion"], { timeoutMs: 20_000, windowsHide: true, encoding: 'utf8' });
    registryVersion = String(registry.stdout).trim();
    return registryVersion === expectVersion;
  }, 30_000, `registry DisplayVersion did not become ${expectVersion} (got ${registryVersion})`);
  report.registryVersion = registryVersion;
  report.steps.push(`registry DisplayVersion = ${report.registryVersion}`);
  report.passed = true;
  console.log('TAURI UPDATE VERIFICATION PASSED');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  exitCode = 1;
  console.error('TAURI UPDATE VERIFICATION FAILED:', error.stack || error);
  if (stderr) console.error('stderr:', stderr.slice(0, 1500));
  report.error = String(error.stack || error);
} finally {
  report.finishedAt = new Date().toISOString();
  if (browser) await browser.close().catch(() => {});
  if (child && !exitInfo) { try { child.kill(); } catch { /* ignore */ } }
  if (tempRoot) { try { fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 }); } catch { /* ignore */ } }
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  process.exitCode = exitCode;
}
