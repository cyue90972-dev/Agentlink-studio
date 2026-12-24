#!/usr/bin/env node
/** AgentLink Studio environment doctor: prints prerequisites and local harness status. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnCapture } from '../src/spawn-capture.mjs';
import { listHarnessStatuses } from '../studio/agent/harnesses.mjs';

const checks = [];
function check(name, ok, detail) { checks.push({ name, ok: Boolean(ok), detail: String(detail ?? '') }); }

check('Windows', process.platform === 'win32', `${process.platform} ${os.release()}`);
const major = Number(process.versions.node.split('.')[0]);
check('Node.js >= 20', major >= 20, `v${process.versions.node} (${process.execPath})`);
const git = spawnCapture('git', ['--version'], { timeoutMs: 10_000, encoding: 'utf8', windowsHide: true });
check('Git', git.status === 0, git.status === 0 ? git.stdout.trim() : (git.error?.message || String(git.stderr || '').trim() || 'git not found on PATH'));
const edgeCandidates = [
  process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
].filter(Boolean);
const edge = edgeCandidates.find((candidate) => fs.existsSync(candidate));
check('Microsoft Edge', Boolean(edge), edge || 'not found in standard locations (Studio falls back to the default browser)');

const dataDir = path.resolve(process.env.AGENTLINK_STUDIO_DATA_DIR || path.join(process.env.APPDATA || os.homedir(), 'AgentLink Studio'));
let dataWritable = false;
try { fs.mkdirSync(dataDir, { recursive: true }); fs.accessSync(dataDir, fs.constants.W_OK); dataWritable = true; } catch { /* report */ }
check('Data directory writable', dataWritable, dataDir);

console.log('\nAgentLink Studio — environment check\n');
for (const entry of checks) console.log(`${entry.ok ? 'OK  ' : 'WARN'}  ${entry.name}: ${entry.detail}`);
console.log('\nLocal harnesses:');
const harnesses = listHarnessStatuses();
for (const h of harnesses) {
  console.log(`${h.available ? '----' : '    '}  ${h.name} [${h.id}] — ${h.available ? h.message : h.message}`);
  if (h.available) console.log(`      ${h.loginHint || ''}`);
}
const anyHarness = harnesses.some((h) => h.available);
if (!anyHarness) console.log('\nNo Harness was detected. Install DSH Desktop + Agent Bridge, or install/login Codex/Gemini/Qwen/Kimi CLI. See docs/harness-adapters.md.');
const hardOk = checks.filter((entry) => entry.name !== 'Microsoft Edge').every((entry) => entry.ok);
console.log(`\nSummary: ${hardOk && anyHarness ? 'ready to start Studio (at least one Harness found).' : 'some prerequisites need attention.'}`);
process.exitCode = hardOk && anyHarness ? 0 : 1;
