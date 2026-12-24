#!/usr/bin/env node
/**
 * Verifies a Tauri build end-to-end using the real WebView2 window:
 *   launch exe -> wait for its opt-in CDP port -> connect Playwright over CDP
 *   -> assert Studio page + window.studio bridge + embedded Hub + DSH agent
 *   -> screenshot -> CloseMainWindow -> assert graceful exit & sidecar death.
 *
 * Usage: node scripts/tauri/verify-tauri.mjs --exe <path> --label debug
 *        [--report <path>] [--screenshot <path>]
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
const label = arg('label', 'debug');
const exePath = path.resolve(arg('exe', path.join(root, 'src-tauri', 'target', 'release', 'agentlink-studio.exe')));
const reportPath = path.resolve(arg('report', path.join(root, 'docs', `tauri-${label}-verification.json`)));
const screenshotPath = arg('screenshot') ? path.resolve(arg('screenshot')) : null;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const assert = (ok, message) => { if (!ok) throw new Error(message); };
async function waitFor(predicate, timeoutMs, message) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { const value = await predicate(); if (value) return value; } catch { /* retry */ }
    await sleep(200);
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

const report = { startedAt: new Date().toISOString(), label, exe: exePath, steps: [] };
let tempRoot; let child = null; let browser = null; let exited = false; let exitInfo = null; let stderr = '';
let exitCode = 0;

try {
  assert(fs.existsSync(exePath), `Tauri exe not found: ${exePath}`);
  const relativeExe = path.relative(root, exePath);
  report.exe = relativeExe.startsWith('..') ? exePath.replaceAll('\\', '/') : relativeExe.replaceAll('\\', '/');
  report.exeBytes = fs.statSync(exePath).size;
  report.exeSha256 = crypto.createHash('sha256').update(fs.readFileSync(exePath)).digest('hex');
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-tauri-verify-'));
  const dataDir = path.join(tempRoot, 'data');
  const debugPort = await freePort();
  const hubPort = await freePort();
  const env = {
    ...process.env, AGENTLINK_STUDIO_DATA_DIR: dataDir, AGENTLINK_STUDIO_HUB_URL: `http://127.0.0.1:${hubPort}`,
    AGENTLINK_STUDIO_NAME: 'Tauri Verify', AGENTLINK_TAURI_REMOTE_DEBUG_PORT: String(debugPort),
  };
  // DSH's runner injects these for its embedded Electron process. A normal desktop
  // shortcut would not; remove them so the Tauri/WebView2 launch is representative.
  for (const name of ['CHROME_CRASHPAD_PIPE_NAME', 'ELECTRON_RUN_AS_NODE', 'WEBVIEW2_USER_DATA_FOLDER', 'WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS']) delete env[name];

  child = spawn(exePath, [], { cwd: path.dirname(exePath), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
  child.stdout.on('data', () => {});
  child.stderr.on('data', (data) => { if (stderr.length < 8000) stderr += String(data); });
  child.once('exit', (code, signal) => { exited = true; exitInfo = { code, signal }; });
  report.steps.push('Tauri exe launched');

  const cdpPage = await waitFor(async () => {
    if (exited) throw new Error(`Tauri exited before loading a page: ${JSON.stringify(exitInfo)} ${stderr}`);
    const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(1000) });
    if (!response.ok) return false;
    const pages = await response.json();
    return pages.find((page) => page.type === 'page' && /^http:\/\/127\.0\.0\.1:\d+\//.test(page.url) && page.title === 'AgentLink Studio') || null;
  }, 60_000, 'Tauri WebView did not load the Studio page');
  report.pageUrl = cdpPage.url;
  report.steps.push('WebView2 loaded Studio page via CDP');

  browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
  const page = browser.contexts().flatMap((context) => context.pages()).find((p) => p.url() === cdpPage.url);
  assert(page, 'CDP page missing after connect');
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(() => document.body.innerText.includes('项目工作台'), null, { timeout: 20_000 });
  report.title = await page.title();
  report.userAgent = await page.evaluate(() => navigator.userAgent);
  assert(report.title === 'AgentLink Studio', `unexpected title: ${report.title}`);
  assert(/Edg\//.test(report.userAgent), 'expected WebView2/Edge user agent');
  report.bodySample = (await page.locator('body').innerText()).slice(0, 600);

  const bootstrap = await page.evaluate(async () => await window.studio.call('bootstrap', {}));
  assert(bootstrap?.ok === true, `window.studio bridge bootstrap failed: ${JSON.stringify(bootstrap).slice(0, 300)}`);
  const boot = bootstrap.data;
  assert(boot.hub?.connected === true, 'embedded Hub is not connected');
  assert(boot.agent?.available === true, 'local DSH Agent Bridge is not available');
  assert(Array.isArray(boot.harnesses) && boot.harnesses.length === 5, 'expected 5 harness entries');
  report.bootstrap = { hubConnected: boot.hub.connected, hubUrl: boot.hub.url, agentAvailable: boot.agent.available, agentLabel: boot.agent.label, harnessIds: boot.harnesses.map((h) => h.id) };
  report.steps.push('window.studio bridge bootstrap: Hub connected + DSH agent available');

  if (screenshotPath) {
    fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
    const shell = page.locator('.app-shell');
    if (await shell.count()) await shell.screenshot({ path: screenshotPath });
    else await page.screenshot({ path: screenshotPath });
    report.screenshot = path.relative(root, screenshotPath).replaceAll('\\', '/');
    report.steps.push('screenshot captured');
  }
  await browser.close(); browser = null;

  const close = await spawnCaptureAsync('powershell.exe', ['-NoProfile', '-Command', `$p=Get-Process -Id ${child.pid} -ErrorAction SilentlyContinue; if($p){ $p.CloseMainWindow() | Out-Null; Write-Output 'close-sent' }`], { timeoutMs: 20_000, windowsHide: true, encoding: 'utf8' });
  assert(String(close.stdout).includes('close-sent'), `could not send WM_CLOSE: ${close.stdout} ${close.stderr}`);
  await waitFor(() => exited, 15_000, 'Tauri did not exit after CloseMainWindow');
  report.exit = exitInfo;
  const logPath = path.join(dataDir, 'tauri.log');
  const log = fs.readFileSync(logPath, 'utf8');
  assert(log.includes('window created'), 'tauri.log has no window creation record');
  assert(log.includes('Node backend stopped'), 'RunEvent::Exit did not stop the Node sidecar');
  report.logTail = log.split(/\r?\n/).filter(Boolean).slice(-10);
  if (!label.includes('release')) report.logTail = report.logTail.map((line) => line.replace(/E:\\\\?AI_deepseek_work[^ ]+/g, '<workspace>'));

  const leftover = await spawnCaptureAsync('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(tempRoot)}*' } | Select-Object -ExpandProperty ProcessId`], { timeoutMs: 20_000, windowsHide: true, encoding: 'utf8' });
  assert(leftover.stdout.trim() === '', `Node sidecar still running after Tauri exit: ${leftover.stdout}`);
  report.sidecarAfterExit = 'stopped';
  report.steps.push('CloseMainWindow -> graceful exit -> RunEvent::Exit stopped Node sidecar');
  report.passed = true;
  console.log('TAURI VERIFICATION PASSED');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  exitCode = 1;
  console.error('TAURI VERIFICATION FAILED:', error.stack || error);
  if (stderr) console.error('tauri stderr:', stderr.slice(0, 2000));
  if (tempRoot) {
    try {
      const failureLog = fs.readFileSync(path.join(tempRoot, 'data', 'tauri.log'), 'utf8');
      console.error('tauri.log:', failureLog.slice(-3000));
      report.tauriLog = failureLog.slice(-3000);
    } catch { /* no log available */ }
  }
  report.error = String(error.stack || error);
  report.stderr = stderr.slice(0, 2000);
} finally {
  report.finishedAt = new Date().toISOString();
  if (browser) await browser.close().catch(() => {});
  if (child && !exited) { try { child.kill(); } catch { /* ignore */ } }
  if (tempRoot) { try { await sleep(500); fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 }); } catch { /* ignore */ } }
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  process.exitCode = exitCode;
}
