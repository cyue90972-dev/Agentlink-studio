/**
 * Codex CLI adapter: `codex exec --json`.
 *
 * Codex CLI does not expose a native ACP server, so this tiny client translates
 * its JSONL event stream into the same ACP-shaped `update` events Studio's
 * renderer already understands (agent_message_chunk / tool_call updates).
 * It has the same lifecycle methods as AcpAgentClient for the StudioService.
 *
 * Stdio is file-backed (not OS pipes) so it also works in the restricted
 * Windows sandbox where the rest of the test-suite runs.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { spawnCaptureAsync } from '../../src/spawn-capture-async.mjs';

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

function short(text, max = 180) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export class CodexExecAgent extends EventEmitter {
  constructor({ executable, baseArgs = [], label = 'Codex CLI', env = {} }) {
    super();
    this.executable = executable;
    this.baseArgs = baseArgs;
    this.label = label;
    this.env = { ...process.env, ...env };
    this.cwd = null;
    this.sessionId = null;
    this.permission = 'workspace-write';
    this.child = null;
    this.closed = false;
    this._stderrTail = '';
    this._turnCompleted = false;
    this._fatalError = null;
    this._settlePrompt = null;
    this._disposeRequested = false;
    this._toolStarted = new Set();
  }

  async newSession(cwd) {
    this.cwd = cwd;
    await this._checkLogin();
    this.sessionId = `codex-${randomUUID()}`;
    return {
      sessionId: this.sessionId,
      configOptions: [{
        id: 'permission',
        currentValue: this.permission,
        options: [{ value: 'workspace-write' }, { value: 'turbo' }, { value: 'danger-full-access' }],
      }],
    };
  }

  async setConfigOption(_sessionId, optionId, value) {
    if (optionId === 'permission' && ['workspace-write', 'turbo', 'danger-full-access'].includes(String(value))) {
      this.permission = String(value);
    }
    return { configOptions: [{ id: 'permission', currentValue: this.permission }] };
  }

  async _checkLogin() {
    const result = await spawnCaptureAsync(this.executable, [...this.baseArgs, 'login', 'status'], {
      cwd: this.cwd || undefined, env: this.env, timeoutMs: 8000,
    });
    const output = `${result.stdout || ''}\n${result.stderr || ''}`;
    if (/not logged in|未登录|not authenticated/i.test(output)) {
      throw Object.assign(new Error('Codex CLI 尚未登录。请先在本机终端运行 `codex login`，完成后重试。'), { code: 'HARNESS_AUTH_REQUIRED' });
    }
    if (result.error) throw new Error(`无法启动 Codex CLI：${result.error.message}`);
    if (result.status === null && !result.error) {
      throw new Error('Codex CLI 登录状态检查超时或失败。请先在本机终端运行 `codex login` 并确认 CLI 正常。');
    }
    // Unknown login-status output/exit (e.g. another Codex CLI version): let
    // the actual exec attempt report the real error instead of blocking here.
  }

  _args() {
    const sandbox = (this.permission === 'turbo' || this.permission === 'danger-full-access')
      ? 'danger-full-access'
      : 'workspace-write';
    return ['-a', 'never', 'exec', '--json', '--sandbox', sandbox, '--cd', this.cwd, '--skip-git-repo-check', '--color', 'never'];
  }

  _emit(update) { this.emit('update', update); }

  _emitTool(id, title, kind, status) {
    if (!id) id = `codex-tool-${randomUUID()}`;
    const eventName = this._toolStarted.has(id) ? 'tool_call_update' : 'tool_call';
    this._toolStarted.add(id);
    this._emit({ sessionUpdate: eventName, toolCallId: id, title, kind, status });
  }

  _handleItem(eventType, item) {
    if (!item || typeof item !== 'object') return;
    const type = item.type;
    if (type === 'agent_message') {
      if (eventType === 'item.completed' && typeof item.text === 'string' && item.text) {
        this._emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: item.text } });
      }
      return;
    }
    if (type === 'reasoning') return; // do not surface hidden reasoning
    const id = item.id || `codex-${type || 'item'}`;
    const status = item.status === 'failed' || (typeof item.exit_code === 'number' && item.exit_code !== 0) ? 'failed'
      : (eventType === 'item.completed' ? 'completed' : (eventType === 'item.started' ? 'in_progress' : 'pending'));
    if (type === 'command_execution') {
      this._emitTool(id, short(`执行命令：${item.command || ''}`), 'execute', status);
      return;
    }
    if (type === 'file_change') {
      if (eventType === 'item.started') return; // only show the useful completed edit summary
      const paths = Array.isArray(item.changes) ? item.changes.map((c) => c.path || c.file || '').filter(Boolean) : [];
      this._emitTool(id, paths.length ? `修改文件：${paths.join('、')}` : '修改文件', 'edit', status);
      return;
    }
    if (type === 'mcp_tool_call') {
      this._emitTool(id, `MCP 工具：${item.toolName || item.tool || item.name || '调用'}`, 'other', status);
      return;
    }
    if (eventType === 'item.completed' || eventType === 'item.started') {
      this._emitTool(id, short(`${type || '工具'}${item.command ? `：${item.command}` : ''}`), 'other', status);
    }
  }

  _handleEvent(event) {
    if (!event || typeof event !== 'object') return;
    if (event.type === 'thread.started') { if (event.thread_id) this.sessionId = event.thread_id; return; }
    if (event.type === 'turn.started') return;
    if (event.type === 'turn.completed') { this._turnCompleted = true; return; }
    if (event.type === 'turn.failed') {
      this._fatalError = event.error?.message || event.message || 'Codex turn failed.';
      return;
    }
    if (event.type === 'error') {
      this._fatalError = event.message || event.error?.message || 'Codex error.';
      return;
    }
    if (event.type === 'item.started' || event.type === 'item.updated' || event.type === 'item.completed') {
      this._handleItem(event.type, event.item);
    }
  }

  _handleStdoutLine(line) {
    if (!line.trim()) return;
    let event;
    try { event = JSON.parse(line); }
    catch {
      this.emit('log', { level: 'stderr', text: `Codex non-JSON stdout: ${line.replace(ANSI, '').slice(0, 500)}` });
      return;
    }
    this._handleEvent(event);
  }

  prompt(text) {
    if (!this.cwd) return Promise.reject(new Error('CodexExecAgent.newSession() must be called before prompt().'));
    if (this.child) return Promise.reject(new Error('CodexExecAgent already has an active prompt.'));
    return new Promise((resolve, reject) => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-codex-'));
      const inFile = path.join(tempDir, 'prompt.txt');
      const outFile = path.join(tempDir, 'out.jsonl');
      const errFile = path.join(tempDir, 'err.txt');
      fs.writeFileSync(inFile, text.endsWith('\n') ? text : `${text}\n`, 'utf8');
      let inFd; let outFd; let errFd; let readFd;
      let child = null; let pollTimer = null; let settled = false; let readOffset = 0; let partialLine = ''; let stderrEmitted = false;
      const cleanup = () => {
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
        for (const fd of [inFd, outFd, errFd, readFd]) if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
        inFd = undefined; outFd = undefined; errFd = undefined; readFd = undefined;
        try { fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 }); } catch { /* ignore */ }
      };
      const finish = (error) => {
        if (settled) return;
        settled = true;
        this._settlePrompt = null;
        if (this.child === child) this.child = null;
        cleanup();
        if (error) reject(error); else resolve({ stopReason: 'end_turn' });
      };
      const readStdout = (final) => {
        try {
          if (readFd === undefined) readFd = fs.openSync(outFile, 'r');
          const stat = fs.fstatSync(readFd);
          const remaining = stat.size - readOffset;
          if (remaining > 0) {
            const buf = Buffer.allocUnsafe(remaining);
            const bytesRead = fs.readSync(readFd, buf, 0, remaining, readOffset);
            if (bytesRead > 0) {
              readOffset += bytesRead;
              partialLine += buf.subarray(0, bytesRead).toString('utf8');
            }
          }
        } catch { return; }
        const lines = partialLine.split(/\r?\n/);
        partialLine = final ? '' : (lines.pop() ?? '');
        for (const line of lines) this._handleStdoutLine(line);
      };
      const emitStderrOnce = () => {
        if (stderrEmitted) return;
        stderrEmitted = true;
        let errText = '';
        try { errText = fs.readFileSync(errFile, 'utf8'); } catch { /* ignore */ }
        this._stderrTail = errText.slice(-6000);
        for (const line of errText.split(/\r?\n/)) {
          if (line.trim()) this.emit('log', { level: 'stderr', text: line.replace(ANSI, '').slice(0, 1000) });
        }
      };
      const finishFromClose = (code, signal) => {
        if (settled) return;
        readStdout(true);
        emitStderrOnce();
        if (this._fatalError) { finish(new Error(this._fatalError)); return; }
        if (this._disposeRequested) { finish(Object.assign(new Error('Codex CLI 已被取消。'), { code: 'CANCELLED' })); return; }
        if (code === 0) {
          if (!this._turnCompleted) this.emit('log', { level: 'info', text: 'Codex CLI 已正常退出（未收到 turn.completed 事件，按退出码判定成功）。' });
          finish(); return;
        }
        finish(Object.assign(new Error(`Codex CLI 退出（code=${code ?? signal ?? 'unknown'}）。${this._stderrTail.trim().slice(-1200)}`), { code: 'CODEX_EXIT' }));
      };
      this._settlePrompt = finish;
      this._turnCompleted = false;
      this._fatalError = null;
      this._disposeRequested = false;
      this._toolStarted.clear();
      try {
        inFd = fs.openSync(inFile, 'r');
        outFd = fs.openSync(outFile, 'w');
        errFd = fs.openSync(errFile, 'w');
        child = spawn(this.executable, [...this.baseArgs, ...this._args()], {
          cwd: this.cwd, env: this.env, stdio: [inFd, outFd, errFd], windowsHide: true,
        });
        this.child = child;
        try { fs.closeSync(inFd); inFd = undefined; } catch { /* ignore */ }
      } catch (error) {
        finish(new Error(`无法启动 Codex CLI：${error.message}`));
        return;
      }
      child.once('error', (error) => finish(new Error(`无法启动 Codex CLI：${error.message}`)));
      child.once('close', finishFromClose);
      pollTimer = setInterval(() => readStdout(false), 120);
      if (typeof pollTimer.unref === 'function') pollTimer.unref();
    });
  }

  async closeSession() { /* codex exec owns its process per prompt; nothing to close here */ }

  async dispose() {
    this.closed = true;
    this._disposeRequested = true;
    const child = this.child;
    if (child) { try { child.kill(); } catch { /* ignore */ } }
  }
}
