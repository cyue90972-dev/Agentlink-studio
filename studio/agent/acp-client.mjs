/**
 * Minimal ACP v1 client over stdio.
 *
 * By default it connects to the local DSH Agent Bridge (DSH Desktop exposes its
 * live agent runtime through the installed @agents-anywhere/dsh-agent-bridge
 * plugin).  The same class also accepts an arbitrary ACP launcher, which is how
 * Studio talks to Gemini CLI (--acp), Qwen Code (--acp) and Kimi Code (acp).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

export function defaultBridgeHome() {
  return process.env.AGENTLINK_BRIDGE_HOME || path.join(os.homedir(), '.agents-anywhere', 'dsh-agent-bridge');
}

/** Read the launcher description DSH maintains for its own runtime. */
export function readBridgeLaunch(home = defaultBridgeHome()) {
  const candidates = [
    path.join(home, 'bin', 'dsh-agent-bridge.json'),
  ];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const launch = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (launch && typeof launch.command === 'string' && Array.isArray(launch.args)) {
        return { ...launch, descriptionPath: file };
      }
    } catch { /* keep looking */ }
  }
  return null;
}

export function bridgeAvailable(home = defaultBridgeHome()) {
  const launch = readBridgeLaunch(home);
  if (!launch) return { available: false, reason: 'DSH Agent Bridge launcher was not found. Enable the DSH Agent Bridge plugin and restart DSH.' };
  return { available: true, command: launch.command, descriptionPath: launch.descriptionPath };
}

export class AcpError extends Error {
  constructor(code, message, data) {
    super(message);
    this.name = 'AcpError';
    this.code = code;
    this.data = data;
  }
}

/**
 * One bridge subprocess = one ACP connection.  A connection can own several
 * sessions; closing it cancels prompts it started, so the Studio starts one per
 * dispatched task and closes it after the turn/submit finishes.
 */
export class AcpAgentClient extends EventEmitter {
  constructor({ bridgeHome = defaultBridgeHome(), clientInfo = { name: 'agentlink-studio', version: '0.2.14' }, launcher = null, label = 'DSH Agent Bridge' } = {}) {
    super();
    this.bridgeHome = bridgeHome;
    this.launcher = launcher;
    this.label = label;
    this.clientInfo = clientInfo;
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.initialized = false;
    this.closed = false;
    this.sessionId = null;
    this.lastStderr = '';
    this.permissionHandler = null;
  }

  async start() {
    let launch;
    if (this.launcher) launch = this.launcher;
    else {
      launch = readBridgeLaunch(this.bridgeHome);
      if (!launch) throw new AcpError('NO_BRIDGE', 'DSH Agent Bridge launcher was not found. Enable the DSH Agent Bridge plugin and restart DSH.');
      launch = { command: launch.command, args: [...launch.args, '--protocol', 'acp'], env: launch.env || {}, descriptionPath: launch.descriptionPath };
    }
    const args = [...(launch.args || [])];
    const env = { ...process.env, ...(launch.env || {}) };
    this.emit('log', { level: 'info', text: `Connecting to ${this.label} at ${launch.descriptionPath || this.label}` });
    const child = spawn(launch.command, args, {
      ...(launch.cwd ? { cwd: launch.cwd } : {}),
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    child.on('error', (error) => this._failAll(new AcpError('BRIDGE_SPAWN', error.message)));
    child.on('exit', (code, signal) => {
      this.closed = true;
      this._failAll(new AcpError('BRIDGE_EXIT', `${this.label} exited (${code ?? signal ?? 'unknown'}). ${this.lastStderr.trim().slice(-600)}`));
      this.emit('exit', { code, signal });
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      this.lastStderr = `${this.lastStderr}${chunk}`.slice(-8000);
      for (const line of String(chunk).split(/\r?\n/)) {
        if (line.trim()) this.emit('log', { level: 'stderr', text: line.slice(0, 1000) });
      }
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this._onStdout(String(chunk)));
    child.stdin.on('error', (error) => this.emit('log', { level: 'stderr', text: `stdin error: ${error.message}` }));
    return this;
  }

  _onStdout(chunk) {
    this.buffer += chunk;
    let newline;
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, '');
      this.buffer = this.buffer.slice(newline + 1);
      if (!line.trim()) continue;
      let message;
      try { message = JSON.parse(line); } catch {
        this.emit('log', { level: 'stderr', text: `Non-JSON bridge stdout: ${line.slice(0, 500)}` });
        continue;
      }
      this._handleMessage(message);
    }
  }

  _handleMessage(message) {
    if (message.id !== undefined && (Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error'))) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) {
        pending.reject(new AcpError(message.error.code ?? 'ACP_ERROR', message.error.message || 'ACP request failed', message.error.data));
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (typeof message.method === 'string') {
      if (message.id !== undefined) {
        this._handleAgentRequest(message).catch((error) => {
          this._respondError(message.id, -32603, error?.message || String(error));
        });
      } else {
        this._handleNotification(message);
      }
    }
  }

  async _handleAgentRequest(message) {
    if (message.method === 'session/request_permission') {
      const params = message.params || {};
      const options = Array.isArray(params.options) ? params.options : [];
      let outcome;
      if (this.permissionHandler) {
        outcome = await this.permissionHandler(params);
      }
      if (outcome === undefined || outcome === null) {
        const allowed = options.find((option) => option.kind === 'allow_once') || options.find((option) => option.kind === 'allow_always');
        outcome = allowed ? { outcome: 'selected', optionId: allowed.optionId } : { outcome: 'cancelled' };
      }
      this.emit('permission', { params, outcome });
      this._respond(message.id, { outcome });
      return;
    }
    this.emit('log', { level: 'stderr', text: `Unsupported agent request: ${message.method}` });
    this._respondError(message.id, -32601, `Unsupported method: ${message.method}`);
  }

  _handleNotification(message) {
    if (message.method === 'session/update') {
      const params = message.params || {};
      if (this.sessionId === null || params.sessionId === this.sessionId) {
        this.emit('update', params.update || {});
      }
      return;
    }
    this.emit('log', { level: 'info', text: `notification ${message.method}`, notification: message });
  }

  _respond(id, result) {
    if (this.closed || !this.child?.stdin?.writable) return;
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
  }

  _respondError(id, code, text, data) {
    if (this.closed || !this.child?.stdin?.writable) return;
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message: text, ...(data === undefined ? {} : { data }) } })}\n`);
  }

  _failAll(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  request(method, params, { timeoutMs = 30_000 } = {}) {
    if (this.closed) return Promise.reject(new AcpError('BRIDGE_CLOSED', `${this.label} connection is closed.`));
    if (!this.child?.stdin?.writable) return Promise.reject(new AcpError('BRIDGE_CLOSED', `${this.label} is not writable.`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      let timer;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new AcpError('ACP_TIMEOUT', `Timed out after ${timeoutMs}ms waiting for ACP method ${method}.`));
        }, timeoutMs);
      }
      this.pending.set(id, { resolve, reject, timer, method });
      const payload = { jsonrpc: '2.0', id, method, params };
      try { this.child.stdin.write(`${JSON.stringify(payload)}\n`); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }

  notify(method, params) {
    if (this.closed || !this.child?.stdin?.writable) return;
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async initialize({ timeoutMs = 45_000 } = {}) {
    const result = await this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: this.clientInfo,
    }, { timeoutMs });
    this.initialized = true;
    this.emit('log', { level: 'info', text: `ACP ready, protocol v${result.protocolVersion}` });
    return result;
  }

  async newSession(cwd, { timeoutMs = 60_000 } = {}) {
    const result = await this.request('session/new', { cwd, mcpServers: [] }, { timeoutMs });
    this.sessionId = result.sessionId;
    return result;
  }

  async setConfigOption(sessionId, configId, value, extra = {}) {
    return this.request('session/set_config_option', { sessionId, configId, value, ...extra }, { timeoutMs: 20_000 });
  }

  /** Start a prompt; resolves when the turn and any owned subagents are quiet. */
  prompt(text, { timeoutMs = 0 } = {}) {
    return this.request('session/prompt', {
      sessionId: this.sessionId,
      prompt: [{ type: 'text', text }],
    }, { timeoutMs });
  }

  async cancel(sessionId = this.sessionId) {
    if (sessionId) this.notify('session/cancel', { sessionId });
  }

  async closeSession(sessionId = this.sessionId) {
    if (!sessionId || this.closed) return;
    try { await this.request('session/close', { sessionId }, { timeoutMs: 5000 }); } catch { /* best effort */ }
    if (this.sessionId === sessionId) this.sessionId = null;
  }

  async dispose() {
    if (this.closed) return;
    this.closed = true;
    this._failAll(new AcpError('BRIDGE_CLOSED', 'Client closed.'));
    const child = this.child;
    if (!child) return;
    try { child.stdin.end(); } catch { /* ignore */ }
    await new Promise((resolve) => {
      const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } resolve(); }, 800);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }
}

/** Convenience: create one connection and an initialized client. */
export async function connectLocalAgent(options = {}) {
  const client = new AcpAgentClient(options);
  await client.start();
  try { await client.initialize(); return client; }
  catch (error) { await client.dispose(); throw error; }
}

// Backwards-compatible name for callers written before multiple harnesses existed.
export { AcpAgentClient as DshAgentClient };

export function newClientRequestId() {
  return randomUUID();
}
