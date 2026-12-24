// Development probe: try an ACP CLI (initialize + newSession), print options, no prompt.
// Usage: node scripts/probe-harness-acp.mjs -- <command> [args...]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const argv = process.argv.slice(2);
const sep = argv.indexOf('--');
const args = sep >= 0 ? argv.slice(sep + 1) : argv;
if (args.length === 0) { console.error('usage: probe-harness-acp.mjs -- <command> [args...]'); process.exit(2); }
const cmd = args.shift();
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-acp-probe-'));
fs.writeFileSync(path.join(cwd, 'README.md'), '# probe\n');
const env = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' };
delete env.ELECTRON_RUN_AS_NODE;
delete env.CHROME_CRASHPAD_PIPE_NAME;
const child = spawn(cmd, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
child.stderr.setEncoding('utf8');
let stderrTail = '';
child.stderr.on('data', (chunk) => { stderrTail = `${stderrTail}${chunk}`.slice(-4000); for (const line of String(chunk).split(/\r?\n/)) if (line.trim()) console.error('[stderr]', line.slice(0, 700)); });
let buffer = '';
let nextId = 1;
const pending = new Map();
child.stdout.setEncoding('utf8');
child.stdout.on('data', (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl).replace(/\r$/, ''); buffer = buffer.slice(nl + 1);
    if (!line.trim()) continue;
    let msg; try { msg = JSON.parse(line); } catch { console.log('[non-json stdout]', line.slice(0, 400)); continue; }
    if (msg.id !== undefined && (Object.hasOwn(msg, 'result') || Object.hasOwn(msg, 'error'))) {
      const p = pending.get(msg.id); if (p) { pending.delete(msg.id); clearTimeout(p.timer); msg.error ? p.reject(new Error(msg.error.message || JSON.stringify(msg.error))) : p.resolve(msg.result); }
    } else if (msg.method) {
      console.log('[notification]', msg.method, JSON.stringify(msg.params || {}).slice(0, 1200));
      if (msg.method === 'session/request_permission' && msg.id !== undefined) {
        const opts = msg.params?.options || [];
        const pick = opts.find((o) => o.kind === 'allow_once') || opts.find((o) => o.kind === 'allow_always');
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { outcome: pick ? { outcome: 'selected', optionId: pick.optionId } : { outcome: 'cancelled' } } }) + '\n');
      } else if (msg.id !== undefined) {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `unsupported ${msg.method}` } }) + '\n');
      }
    }
  }
});
child.on('exit', (code, signal) => console.error(`[exit] code=${code} signal=${signal}\n${stderrTail.slice(-1000)}`));
function request(method, params, timeoutMs = 25000) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout ${method}`)); }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}
try {
  const init = await request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'agentlink-probe', version: '0.1.0' } });
  console.log('[initialized]', JSON.stringify(init).slice(0, 1500));
  const created = await request('session/new', { cwd, mcpServers: [] });
  console.log('[session/new]', JSON.stringify(created, null, 2).slice(0, 7000));
  if (created.sessionId) { try { await request('session/close', { sessionId: created.sessionId }, 5000); } catch (e) { console.error('[close]', e.message); } }
  console.log('PROBE OK');
} catch (error) {
  console.error('PROBE FAILED:', error.message);
  process.exitCode = 1;
} finally {
  try { child.stdin.end(); } catch { /* ignore */ }
  await new Promise((r) => { const t = setTimeout(() => { try { child.kill(); } catch {} r(); }, 1200); child.once('exit', () => { clearTimeout(t); r(); }); });
  try { fs.rmSync(cwd, { recursive: true, force: true }); } catch { /* ignore */ }
}
