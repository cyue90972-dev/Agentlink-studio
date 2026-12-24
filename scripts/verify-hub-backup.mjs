#!/usr/bin/env node
/** Back up a temporary Hub data dir, restore it, boot a Hub from the restore, and verify state matches. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHubServer } from '../hub/server.mjs';
import { PROTOCOL_HEADER, PROTOCOL_VERSION } from '../src/protocol.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-backup-verify-'));
const dataDir = path.join(work, 'hub-data');
const backupRoot = path.join(work, 'backups');
const restoredDir = path.join(work, 'restored');
const report = { startedAt: new Date().toISOString(), steps: [], passed: false };
let hub;
try {
  hub = await createHubServer({ dataDir, host: '127.0.0.1', port: 0, quiet: true });
  const headers = { 'content-type': 'application/json', [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) };
  const registered = await (await fetch(`${hub.url}/api/users/register`, { method: 'POST', headers, body: JSON.stringify({ name: 'Backup Owner' }) })).json();
  const projectRes = await fetch(`${hub.url}/api/projects`, { method: 'POST', headers: { ...headers, authorization: `Bearer ${registered.token}` }, body: JSON.stringify({ name: 'Backup Project' }) });
  if (projectRes.status !== 200) throw new Error('could not create backup fixture project');
  const projectId = (await projectRes.json()).project.id;
  report.projectId = projectId;
  await hub.close(); hub = null;
  const backupText = execFileSync(process.execPath, [path.join(root, 'scripts', 'hub-backup.mjs'), 'backup', '--data', dataDir, '--out', backupRoot], { encoding: 'utf8' });
  const backup = JSON.parse(backupText);
  if (!backup.ok || !fs.existsSync(path.join(backup.backup, 'state.json'))) throw new Error('backup did not produce state.json');
  report.backup = backup.backup;
  report.backupFiles = backup.files;
  report.backupBytes = backup.bytes;
  report.steps.push('backup copied state + repos + audit log');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'hub-backup.mjs'), 'restore', '--from', backup.backup, '--data', restoredDir], { encoding: 'utf8' });
  report.steps.push('restore copied backup to fresh data dir');
  hub = await createHubServer({ dataDir: restoredDir, host: '127.0.0.1', port: 0, quiet: true });
  const health = await (await fetch(`${hub.url}/api/health`)).json();
  if (!health.ok || health.protocolVersion !== PROTOCOL_VERSION) throw new Error('restored Hub health check failed');
  const original = JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
  const restored = JSON.parse(fs.readFileSync(path.join(restoredDir, 'state.json'), 'utf8'));
  if (JSON.stringify(original) !== JSON.stringify(restored)) throw new Error('restored state.json differs');
  if (!restored.users[registered.user.id]) throw new Error('registered user missing after restore');
  if (!fs.existsSync(path.join(restoredDir, 'repos', `${projectId}.git`))) throw new Error('restored bare git repo missing');
  report.restoredUserId = registered.user.id;
  report.stateMatches = true;
  report.passed = true;
  await hub.close(); hub = null;
  console.log('HUB BACKUP VERIFICATION PASSED');
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (hub) await hub.close().catch(() => {});
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(root, 'docs', 'hub-backup-verification.json'), JSON.stringify(report, null, 2) + '\n');
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* ignore */ }
  process.exitCode = report.passed ? 0 : 1;
}
