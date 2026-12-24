#!/usr/bin/env node
/**
 * Distribution verification:
 *   checksum -> extract zip -> run installer to a temp dir (with temp shortcuts,
 *   no registry writes) -> verify shortcut -> run bundled doctor -> start the
 *   installed app with its bundled node.exe -> /api/studio/info + bootstrap ->
 *   uninstall (keeps user data) -> verify install dir and shortcuts removed.
 * Never touches the real Desktop/Start Menu/HKCU uninstall registry.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { spawnCaptureAsync } from '../src/spawn-capture-async.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const name = `AgentLink-Studio-${pkg.version}-win-x64`;
const distRoot = path.join(root, 'dist');
const zipPath = path.join(distRoot, `${name}.zip`);
const manifest = JSON.parse(fs.readFileSync(path.join(distRoot, `${name}-manifest.json`), 'utf8'));
const report = { startedAt: new Date().toISOString(), version: pkg.version, steps: [] };
let temp; let appChild = null; let appOutFd; let appErrFd;
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const psQuote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs, label) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { const value = await predicate(); if (value) return value; } catch { /* retry */ }
    await sleep(250);
  }
  throw new Error(`Timed out: ${label}`);
}
async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
  });
}
async function runPowerShell(script, args = [], timeoutMs = 300_000) {
  return spawnCaptureAsync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...(script ? ['-File', script] : []), ...args], { timeoutMs, windowsHide: true, encoding: 'utf8' });
}

let exitCode = 0;
try {
  assert(fs.existsSync(zipPath), `zip missing: ${zipPath}`);
  const actualHash = crypto.createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
  assert(actualHash === manifest.zip.sha256, 'zip sha256 does not match manifest');
  assert(fs.statSync(zipPath).size === manifest.zip.bytes, 'zip size does not match manifest');
  report.zip = { file: path.basename(zipPath), bytes: manifest.zip.bytes, sha256: actualHash };
  report.steps.push('zip checksum verified');

  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-dist-verify-'));
  const extractDir = path.join(temp, 'extract');
  const extract = await runPowerShell(null, ['-Command', `Expand-Archive -LiteralPath ${psQuote(zipPath)} -DestinationPath ${psQuote(extractDir)} -Force`], 300_000);
  assert(extract.status === 0, `Expand-Archive failed: ${extract.stderr || extract.stdout}`);
  const pkgDir = path.join(extractDir, name);
  assert(fs.existsSync(path.join(pkgDir, 'app', 'node.exe')), 'extracted app/node.exe not found');
  report.extractedFiles = fs.readdirSync(pkgDir, { recursive: true }).length;
  report.steps.push('zip extracted');

  const installDir = path.join(temp, 'installed');
  const desktopDir = path.join(temp, 'desktop');
  const startMenuDir = path.join(temp, 'startmenu');
  const install = await runPowerShell(path.join(pkgDir, 'Install-AgentLinkStudio.ps1'), [
    '-InstallDir', installDir, '-DesktopDir', desktopDir, '-StartMenuDir', startMenuDir, '-NoRegistry', '-Quiet',
  ], 300_000);
  assert(install.status === 0, `installer failed: ${install.stderr || install.stdout}`);
  const installedApp = path.join(installDir, 'app');
  assert(fs.existsSync(path.join(installedApp, 'node.exe')), 'installed node.exe missing');
  assert(fs.existsSync(path.join(installDir, 'Uninstall-AgentLinkStudio.ps1')), 'installed uninstaller missing');
  report.installedApp = installedApp;
  report.steps.push('per-user installer succeeded (temp dirs, no registry)');

  const link = path.join(desktopDir, 'AgentLink Studio.lnk');
  assert(fs.existsSync(link), 'desktop shortcut missing');
  const shortcutScript = `$w=New-Object -ComObject WScript.Shell; $s=$w.CreateShortcut(${psQuote(link)}); [pscustomobject]@{TargetPath=$s.TargetPath;Arguments=$s.Arguments;WorkingDirectory=$s.WorkingDirectory;IconLocation=$s.IconLocation} | ConvertTo-Json -Compress`;
  const shortcutRun = await spawnCaptureAsync('powershell.exe', ['-NoProfile', '-Command', shortcutScript], { timeoutMs: 30_000, windowsHide: true, encoding: 'utf8' });
  const shortcutJson = shortcutRun.stdout.slice(shortcutRun.stdout.indexOf('{')).trim();
  const shortcut = JSON.parse(shortcutJson);
  assert(/wscript\.exe$/i.test(shortcut.TargetPath), `unexpected shortcut target: ${shortcut.TargetPath}`);
  assert(shortcut.Arguments.includes('Start AgentLink Studio.vbs'), 'shortcut should launch the VBS launcher');
  assert(shortcut.Arguments.includes(installedApp), 'shortcut arguments should point at installed app');
  report.shortcut = shortcut;
  report.steps.push('desktop shortcut verified');

  const doctor = await spawnCaptureAsync(path.join(installedApp, 'node.exe'), [path.join(installedApp, 'scripts', 'studio-doctor.mjs')], {
    cwd: installedApp, timeoutMs: 60_000, encoding: 'utf8', env: { ...process.env, AGENTLINK_STUDIO_DATA_DIR: path.join(temp, 'data') },
  });
  assert(doctor.status === 0, `bundled doctor failed (exit ${doctor.status}): ${doctor.stderr || doctor.stdout}`);
  report.doctor = doctor.stdout.split(/\r?\n/).filter((line) => /^OK |^WARN|^Summary:/.test(line)).slice(0, 20);
  report.steps.push('bundled node.exe + studio-doctor passed');

  const port = await freePort();
  const hubPort = await freePort();
  const dataDir = path.join(temp, 'data');
  const logPath = path.join(temp, 'studio-server.log');
  appOutFd = fs.openSync(logPath, 'w');
  appErrFd = fs.openSync(logPath, 'a');
  const env = { ...process.env, AGENTLINK_STUDIO_HUB_URL: `http://127.0.0.1:${hubPort}`, AGENTLINK_STUDIO_NAME: 'Distribution Verify' };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CHROME_CRASHPAD_PIPE_NAME;
  appChild = spawn(path.join(installedApp, 'node.exe'), [path.join(installedApp, 'scripts', 'start-studio.mjs'), '--no-browser', '--port', String(port), '--data', dataDir], {
    cwd: installedApp, env, stdio: ['ignore', appOutFd, appErrFd], windowsHide: true,
  });
  let appExit = null;
  appChild.once('exit', (code, signal) => { appExit = { code, signal }; });
  const info = await waitFor(async () => {
    if (appExit) throw new Error(`installed app exited early: ${JSON.stringify(appExit)}`);
    const res = await fetch(`http://127.0.0.1:${port}/api/studio/info`, { signal: AbortSignal.timeout(1000) });
    return res.ok ? res.json() : false;
  }, 30_000, 'installed Studio API did not come up');
  assert(info.ok && info.name === 'AgentLink Studio', 'unexpected /api/studio/info response');
  const call = await fetch(`http://127.0.0.1:${port}/api/studio/call`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ method: 'bootstrap', payload: {} }), signal: AbortSignal.timeout(20_000),
  });
  const boot = await call.json();
  assert(boot.ok, `bootstrap failed: ${JSON.stringify(boot).slice(0, 400)}`);
  assert(boot.data.hub.connected === true, 'installed app must connect to its embedded Hub');
  assert(boot.data.agent.available === true, 'installed app should detect the local DSH Agent Bridge for this verification');
  report.launch = { port, hubUrl: boot.data.hub.url, agent: boot.data.agent.label, profile: boot.data.profile.name, transport: info.transport };
  report.steps.push('installed app (bundled node.exe) started, API reached, Hub + DSH agent detected');
  appChild.kill();
  await waitFor(() => appExit !== null, 10_000, 'installed app did not stop after verification');
  appChild = null;

  // Exercise the actual packaged shortcut target: wscript.exe -> VBS -> bundled node.exe.
  const vbsPort = await freePort();
  const vbsHubPort = await freePort();
  const vbsEnv = {
    ...process.env, AGENTLINK_STUDIO_HUB_URL: `http://127.0.0.1:${vbsHubPort}`,
    AGENTLINK_STUDIO_DATA_DIR: path.join(temp, 'data-vbs'), AGENTLINK_STUDIO_PORT: String(vbsPort),
    AGENTLINK_STUDIO_NO_BROWSER: '1', AGENTLINK_STUDIO_NAME: 'Distribution VBS Verify',
  };
  delete vbsEnv.ELECTRON_RUN_AS_NODE;
  delete vbsEnv.CHROME_CRASHPAD_PIPE_NAME;
  const wscript = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe'), [path.join(installedApp, 'Start AgentLink Studio.vbs')], {
    cwd: installedApp, env: vbsEnv, stdio: 'ignore', windowsHide: true,
  });
  let wscriptExit = null;
  wscript.once('exit', (code, signal) => { wscriptExit = { code, signal }; });
  const vbsInfo = await waitFor(async () => {
    const res = await fetch(`http://127.0.0.1:${vbsPort}/api/studio/info`, { signal: AbortSignal.timeout(1000) });
    return res.ok ? res.json() : false;
  }, 30_000, 'VBS launcher did not start the Studio service');
  assert(vbsInfo.ok && vbsInfo.name === 'AgentLink Studio', 'VBS-launched app returned unexpected info');
  report.vbsLauncher = { transport: vbsInfo.transport, wscriptExited: wscriptExit !== null };
  report.steps.push('packaged Start AgentLink Studio.vbs (wscript target) started the app');
  const killVbs = await spawnCaptureAsync('powershell.exe', ['-NoProfile', '-Command', `$conn=Get-NetTCPConnection -LocalPort ${vbsPort} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if($conn){ Stop-Process -Id $conn.OwningProcess -Force -ErrorAction SilentlyContinue; Write-Output $conn.OwningProcess }`], { timeoutMs: 30_000, windowsHide: true, encoding: 'utf8' });
  assert(String(killVbs.stdout).trim().length > 0, 'could not find/kill the VBS-launched node process');
  await waitFor(async () => { try { await fetch(`http://127.0.0.1:${vbsPort}/api/studio/info`, { signal: AbortSignal.timeout(500) }); return false; } catch { return true; } }, 10_000, 'VBS-launched service did not stop');

  const uninstall = await runPowerShell(path.join(installDir, 'Uninstall-AgentLinkStudio.ps1'), [
    '-InstallDir', installDir, '-DesktopDir', desktopDir, '-StartMenuDir', startMenuDir, '-NoRegistry', '-Quiet',
  ], 120_000);
  assert(uninstall.status === 0, `uninstaller failed: ${uninstall.stderr || uninstall.stdout}`);
  assert(!fs.existsSync(installDir), 'install directory still exists after uninstall');
  assert(!fs.existsSync(link), 'desktop shortcut still exists after uninstall');
  assert(fs.existsSync(dataDir), 'user data must be preserved by default');
  report.uninstall = { installDirRemoved: true, shortcutsRemoved: true, userDataKept: true };
  report.steps.push('uninstaller removed app and shortcuts; user data preserved');
  report.passed = true;
  console.log('DISTRIBUTION VERIFICATION PASSED');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  exitCode = 1;
  console.error('DISTRIBUTION VERIFICATION FAILED:', error.stack || error);
  report.error = String(error.stack || error);
} finally {
  report.finishedAt = new Date().toISOString();
  try {
    if (appChild && appChild.exitCode === null) appChild.kill();
    if (appOutFd !== undefined) { try { fs.closeSync(appOutFd); } catch {} }
    if (appErrFd !== undefined) { try { fs.closeSync(appErrFd); } catch {} }
    if (temp) { try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch {} }
  } catch { /* ignore */ }
  fs.writeFileSync(path.join(root, 'docs', 'distribution-verification.json'), JSON.stringify(report, null, 2) + '\n');
  process.exitCode = exitCode;
}
