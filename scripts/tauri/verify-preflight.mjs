#!/usr/bin/env node
/** Simulate an unwritable data directory and verify the native error dialog + startup error log. */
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
const reportPath = path.resolve(arg('report', path.join(root, 'docs', 'tauri-preflight-verification.json')));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const report = { startedAt: new Date().toISOString(), exe, steps: [] };
let blocker; let child; let exited = false; let exitInfo = null; let exitCode = 0;
const errorLog = path.join(path.dirname(exe), 'agentlink-startup-error.log');

try {
  blocker = path.join(os.tmpdir(), `agentlink-preflight-blocker-${process.pid}.bin`);
  fs.writeFileSync(blocker, 'not a directory');
  try { fs.unlinkSync(errorLog); } catch { /* old log may not exist */ }
  const env = { ...process.env, AGENTLINK_STUDIO_DATA_DIR: blocker };
  delete env.AGENTLINK_TAURI_REMOTE_DEBUG_PORT;
  child = spawn(exe, [], { cwd: path.dirname(exe), env, stdio: 'ignore', windowsHide: false });
  child.once('exit', (code, signal) => { exited = true; exitInfo = { code, signal }; });
  let title = '';
  for (let i = 0; i < 80; i += 1) {
    const result = await spawnCaptureAsync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${child.pid} -ErrorAction SilentlyContinue).MainWindowTitle`], { timeoutMs: 10_000, windowsHide: true, encoding: 'utf8' });
    title = String(result.stdout).trim();
    if (title) break;
    await sleep(250);
  }
  report.dialogTitle = title;
  assert(title.includes('AgentLink Studio 启动失败'), `expected native failure dialog, got title: ${JSON.stringify(title)}`);
  const log = fs.readFileSync(errorLog, 'utf8');
  assert(log.includes('无法写入本机数据目录') && log.includes(blocker), 'startup error log missing expected message/path');
  report.errorLogContains = '无法写入本机数据目录 + blocker path';
  report.steps.push('native error dialog shown');
  report.steps.push('agentlink-startup-error.log written next to exe');
  const close = await spawnCaptureAsync('powershell.exe', ['-NoProfile', '-Command', `$p=Get-Process -Id ${child.pid} -ErrorAction SilentlyContinue; if($p){ $p.CloseMainWindow() | Out-Null; Write-Output 'close-sent' }`], { timeoutMs: 15_000, windowsHide: true, encoding: 'utf8' });
  assert(String(close.stdout).includes('close-sent'), 'could not close preflight dialog');
  const start = Date.now(); while (!exited && Date.now() - start < 15_000) await sleep(200);
  assert(exited, 'app did not exit after closing the preflight dialog');
  report.exit = exitInfo;
  assert(exitInfo.code === 1, `expected exit code 1, got ${JSON.stringify(exitInfo)}`);
  report.steps.push('close dialog -> exit code 1');
  report.passed = true;
  console.log('TAURI PREFLIGHT VERIFICATION PASSED');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  exitCode = 1;
  console.error('TAURI PREFLIGHT VERIFICATION FAILED:', error.stack || error);
  report.error = String(error.stack || error);
} finally {
  report.finishedAt = new Date().toISOString();
  if (child && !exited) { try { child.kill(); } catch { /* ignore */ } }
  try { fs.unlinkSync(errorLog); } catch { /* ignore */ }
  if (blocker) { try { fs.unlinkSync(blocker); } catch { /* ignore */ } }
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  process.exitCode = exitCode;
}
