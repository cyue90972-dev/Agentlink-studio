#!/usr/bin/env node
/** Launch installed Tauri app twice and verify the second invocation only focuses the first. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { spawnCaptureAsync } from '../../src/spawn-capture-async.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const arg = (name, fallback = null) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const exe = path.resolve(arg('exe', path.join(process.env.LOCALAPPDATA || '', 'AgentLink Studio', 'agentlink-studio.exe')));
const reportPath = path.resolve(arg('report', path.join(root, 'docs', 'tauri-single-instance-verification.json')));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const assert = (ok, message) => { if (!ok) throw new Error(message); };
async function ps(command) {
  const r = await spawnCaptureAsync('powershell.exe', ['-NoProfile', '-Command', command], { timeoutMs: 20_000, windowsHide: true, encoding: 'utf8' });
  return String(r.stdout || '').trim();
}
async function procCount() { return Number(await ps("(Get-Process -Name 'agentlink-studio' -ErrorAction SilentlyContinue | Measure-Object).Count")) || 0; }
async function waitFor(predicate, timeoutMs, message) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await sleep(300);
  }
  throw new Error(`Timeout: ${message}`);
}

const report = { startedAt: new Date().toISOString(), exe, steps: [] };
let second = null; let exitCode = 0;
try {
  const before = await procCount();
  assert(before === 0, `close all agentlink-studio processes before this test (found ${before})`);
  assert(fs.existsSync(exe), `exe not found: ${exe}`);

  // Explorer is intentional: the first app must outlive this verification process.
  const launcher = spawn('C:\\Windows\\explorer.exe', [exe], { detached: true, stdio: 'ignore' });
  launcher.unref();
  await waitFor(async () => (await procCount()) === 1, 20_000, 'first app did not start');
  await waitFor(async () => Number(await ps("(Get-Process -Name 'agentlink-studio' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -eq 'AgentLink Studio' } | Measure-Object).Count")) === 1, 20_000, 'first app window did not appear');
  report.steps.push('first app launched with exactly one window');

  const lockFile = path.join(process.env.APPDATA || '', 'AgentLink Studio', 'studio.lock');
  await waitFor(() => fs.existsSync(lockFile), 10_000, 'studio.lock was not written');
  report.lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  report.steps.push('Studio data-dir lock exists for the first instance');

  second = spawn(exe, [], { cwd: path.dirname(exe), stdio: 'ignore', windowsHide: false });
  const exited = new Promise((resolve) => second.once('exit', (code, signal) => resolve({ code, signal })));
  const outcome = await Promise.race([exited, sleep(12_000).then(() => 'timeout')]);
  report.secondAttempt = outcome;
  assert(outcome !== 'timeout', 'second app did not exit; single-instance handoff failed');
  await sleep(1000);
  report.processCountAfterSecond = await procCount();
  report.windowCountAfterSecond = Number(await ps("(Get-Process -Name 'agentlink-studio' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -eq 'AgentLink Studio' } | Measure-Object).Count"));
  assert(report.processCountAfterSecond === 1, `expected 1 app process after second launch, got ${report.processCountAfterSecond}`);
  assert(report.windowCountAfterSecond === 1, `expected 1 Studio window after second launch, got ${report.windowCountAfterSecond}`);
  report.steps.push('second invocation exited without creating a second process or window');

  await ps("Get-Process -Name 'agentlink-studio' -ErrorAction SilentlyContinue | ForEach-Object { $_.CloseMainWindow() | Out-Null }");
  await waitFor(async () => (await procCount()) === 0, 20_000, 'app did not close after single-instance verification');
  report.lockPresentAfterTauriExit = fs.existsSync(lockFile);

  // Tauri's RunEvent::Exit kills the Node sidecar with TerminateProcess, so the
  // next launch must recognize the dead PID and reclaim this stale lock.
  const oldOwner = report.lock.pid;
  const relaunch = spawn('C:\\Windows\\explorer.exe', [exe], { detached: true, stdio: 'ignore' });
  relaunch.unref();
  await waitFor(async () => (await procCount()) === 1, 20_000, 'relaunch after abrupt sidecar exit did not start');
  await waitFor(() => {
    try { const current = JSON.parse(fs.readFileSync(lockFile, 'utf8')); return current.pid !== oldOwner; } catch { return false; }
  }, 10_000, 'dead-PID stale lock was not reclaimed by the next launch');
  report.lockReclaimedAfterRestart = true;
  report.steps.push('next launch reclaimed the dead-PID lock left by Tauri sidecar termination');
  await ps("Get-Process -Name 'agentlink-studio' -ErrorAction SilentlyContinue | ForEach-Object { $_.CloseMainWindow() | Out-Null }");
  await waitFor(async () => (await procCount()) === 0, 20_000, 'app did not close after lock reclaim verification');
  report.passed = true;
  console.log('TAURI SINGLE INSTANCE VERIFICATION PASSED');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  exitCode = 1;
  console.error('TAURI SINGLE INSTANCE VERIFICATION FAILED:', error.stack || error);
  report.error = String(error.stack || error);
} finally {
  report.finishedAt = new Date().toISOString();
  if (second && second.exitCode === null) { try { second.kill(); } catch { /* ignore */ } }
  await ps("Get-Process -Name 'agentlink-studio' -ErrorAction SilentlyContinue | ForEach-Object { try { $_.CloseMainWindow() | Out-Null } catch {} }").catch(() => {});
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  process.exitCode = exitCode;
}
