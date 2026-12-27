/**
 * Local coding-agent harness registry for AgentLink Studio.
 *
 * A harness is the local tool that actually performs a work package:
 *   dsh         -> DSH Agent Bridge (ACP)
 *   antigravity -> Antigravity CLI (ACP, `agy acp`)
 *   gemini      -> Gemini CLI (ACP, `gemini --acp`)
 *   qwen        -> Qwen Code (ACP, `qwen --acp`)
 *   kimi        -> Kimi Code (ACP, `kimi acp`)
 *   codex       -> Codex CLI (non-interactive `codex exec --json`)
 *
 * DSH, Antigravity, Gemini, Qwen and Kimi speak ACP and share AcpAgentClient. Codex CLI
 * does not expose an ACP server natively, so CodexExecAgent translates its
 * JSONL event stream into the same `update` events Studio already renders.
 */
import fs from 'node:fs';
import path from 'node:path';
import { AcpAgentClient, bridgeAvailable, defaultBridgeHome } from './acp-client.mjs';
import { CodexExecAgent } from './codex-exec-agent.mjs';

export const HARNESS_IDS = ['dsh', 'antigravity', 'gemini', 'qwen', 'kimi', 'codex'];

export const HARNESS_DEFINITIONS = {
  dsh: {
    id: 'dsh', name: 'DSH Agent Bridge', kind: 'acp', runtimeAgent: 'DSH Agent Bridge (ACP)',
    description: '通过本机 DSH Desktop 的 Agent Bridge 执行；使用 DSH 当前登录账号的模型与工具。',
    loginHint: '确认 DSH Desktop 正在运行并已登录，且 Agents Anywhere Agent Bridge 已启用。',
  },
  antigravity: {
    id: 'antigravity', name: 'Antigravity CLI', kind: 'acp', runtimeAgent: 'Antigravity CLI (ACP)',
    description: 'Google Antigravity CLI 原生 ACP 模式（agy acp）；使用该机 Google / Antigravity 账号登录与模型额度。',
    loginHint: '在终端运行 agy（或 agy acp --login）完成 Google 账号登录后重试。',
  },
  gemini: {
    id: 'gemini', name: 'Gemini CLI', kind: 'acp', runtimeAgent: 'Gemini CLI (ACP)',
    description: 'Google Gemini CLI 原生 ACP 模式；模型/额度来自该机 Gemini CLI 登录或 API key。',
    loginHint: '在终端运行 gemini 完成 Google 登录，或配置 GEMINI_API_KEY / Vertex 等认证后重试。',
  },
  qwen: {
    id: 'qwen', name: 'Qwen Code', kind: 'acp', runtimeAgent: 'Qwen Code (ACP)',
    description: 'Qwen Code CLI 原生 ACP 模式；模型/额度来自该机 Qwen Code 的登录或 API 配置。',
    loginHint: '在终端运行 qwen，按其中提示完成 /auth 登录或配置对应 API key 后重试。',
  },
  kimi: {
    id: 'kimi', name: 'Kimi Code', kind: 'acp', runtimeAgent: 'Kimi Code (ACP)',
    description: 'Kimi Code CLI 的 ACP 服务（kimi acp）；使用该机 Kimi Code 的登录与模型配置。',
    loginHint: '在终端运行 kimi，执行 /login 完成 Kimi 账号登录后重试。',
  },
  codex: {
    id: 'codex', name: 'Codex CLI', kind: 'exec', runtimeAgent: 'Codex CLI (exec --json)',
    description: 'Codex CLI 非交互 JSONL 模式（codex exec --json）；使用该机 Codex 登录。',
    loginHint: '在终端运行 codex login 完成登录。Studio 会在派发前检查登录状态。',
  },
};

export class HarnessError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'HarnessError';
    this.code = code;
    this.details = details;
  }
}

export function harnessDefinition(id) {
  return HARNESS_DEFINITIONS[id] || null;
}

function isFile(file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

const STUDIO_VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version || '0.2.17'; }
  catch { return '0.2.17'; }
})();

function npmGlobalRoots() {
  const roots = [];
  if (process.env.APPDATA) roots.push(path.join(process.env.APPDATA, 'npm', 'node_modules'));
  if (process.env.npm_config_prefix) roots.push(path.join(process.env.npm_config_prefix, 'node_modules'));
  if (process.env.LOCALAPPDATA) roots.push(path.join(process.env.LOCALAPPDATA, 'npm', 'node_modules'));
  if (process.execPath) roots.push(path.join(path.dirname(process.execPath), 'node_modules'));
  if (process.platform !== 'win32') {
    roots.push('/opt/homebrew/lib/node_modules', '/usr/local/lib/node_modules', '/usr/lib/node_modules');
    if (process.env.HOME) {
      roots.push(path.join(process.env.HOME, '.npm-global', 'lib', 'node_modules'));
      roots.push(path.join(process.env.HOME, '.local', 'lib', 'node_modules'));
    }
  }
  return [...new Set(roots)];
}

/** Extract JS entry from a Windows npm/pnpm .cmd shim if present. */
function resolveWindowsCmdShim(cmdFile) {
  try {
    const content = fs.readFileSync(cmdFile, 'utf8');
    const dir = path.dirname(cmdFile);
    const match = content.match(/(?:%dp0%|%~dp0)[\\/]+([^"'\r\n]+?\.(?:m?js|cjs))/i);
    if (match) {
      const resolved = path.resolve(dir, match[1].replace(/[\\/]+/g, path.sep));
      if (isFile(resolved)) return resolved;
    }
  } catch { /* ignore */ }
  return null;
}

function onPath(names) {
  const pathValue = process.env.PATH || process.env.Path || '';
  const dirs = pathValue.split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? ['.exe', '.js', '.mjs', '.cmd'] : ['', '.js', '.mjs'];
  for (const dir of dirs) {
    for (const name of names) {
      if (path.extname(name)) { if (isFile(path.join(dir, name))) return path.join(dir, name); continue; }
      for (const ext of exts) {
        const candidate = path.join(dir, `${name}${ext}`);
        if (!isFile(candidate)) continue;
        if (ext === '.cmd') {
          const jsEntry = resolveWindowsCmdShim(candidate);
          if (jsEntry) return jsEntry;
          continue;
        }
        return candidate;
      }
    }
  }
  return null;
}

function envCandidates(id) {
  const upper = id.toUpperCase();
  return [`AGENTLINK_HARNESS_${upper}_CLI`, `AGENTLINK_${upper}_CLI`];
}

function fromEnv(id) {
  for (const key of envCandidates(id)) {
    const value = process.env[key];
    if (value && isFile(value)) return { path: path.resolve(value), via: `env:${key}` };
  }
  return null;
}

function fromNpmGlobal(id) {
  const specs = {
    gemini: { pkg: ['@google', 'gemini-cli'], bin: 'gemini', fallbacks: [['bundle', 'gemini.js'], ['dist', 'index.js']] },
    qwen: { pkg: ['@qwen-code', 'qwen-code'], bin: 'qwen', fallbacks: [['cli-entry.js'], ['dist', 'cli.js']] },
    kimi: { pkg: ['@moonshot-ai', 'kimi-code'], bin: 'kimi', fallbacks: [['dist', 'main.mjs']] },
  }[id];
  if (!specs) return null;
  for (const root of npmGlobalRoots()) {
    const pkgDir = path.join(root, ...specs.pkg);
    const pkgJsonPath = path.join(pkgDir, 'package.json');
    if (isFile(pkgJsonPath)) {
      try {
        const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
        const binField = typeof pkgJson.bin === 'string' ? pkgJson.bin : pkgJson.bin?.[specs.bin];
        if (typeof binField === 'string') {
          const entry = path.resolve(pkgDir, binField);
          if (isFile(entry)) return { path: entry, via: 'npm-global' };
        }
      } catch { /* fall through */ }
    }
    for (const parts of specs.fallbacks) {
      const file = path.join(pkgDir, ...parts);
      if (isFile(file)) return { path: file, via: 'npm-global' };
    }
  }
  return null;
}

function fromCodexCommon() {
  const roots = [];
  if (process.env.LOCALAPPDATA) roots.push(path.join(process.env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin'));
  if (process.env.USERPROFILE) roots.push(path.join(process.env.USERPROFILE, '.codex', 'bin'));
  if (process.env.HOME) roots.push(path.join(process.env.HOME, '.codex', 'bin'));
  const found = [];
  for (const root of roots) {
    try {
      for (const name of fs.readdirSync(root)) {
        const file = path.join(root, name, process.platform === 'win32' ? 'codex.exe' : 'codex');
        if (isFile(file)) { try { found.push({ file, mtime: fs.statSync(file).mtimeMs }); } catch { /* ignore */ } }
      }
    } catch { /* absent */ }
  }
  found.sort((a, b) => b.mtime - a.mtime);
  return found[0] ? { path: found[0].file, via: 'Codex-install' } : null;
}

function fromAntigravityCommon() {
  const candidates = [];
  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe'));
    if (process.env.USERPROFILE) {
      candidates.push(path.join(process.env.USERPROFILE, '.local', 'bin', 'agy.exe'));
      candidates.push(path.join(process.env.USERPROFILE, '.antigravity', 'bin', 'agy.exe'));
    }
  } else if (process.env.HOME) {
    candidates.push(path.join(process.env.HOME, '.local', 'bin', 'agy'));
    candidates.push(path.join(process.env.HOME, '.agy', 'bin', 'agy'));
  }
  for (const file of candidates) {
    if (isFile(file)) return { path: file, via: 'Antigravity-install' };
  }
  return null;
}

function resolveExecutable(id) {
  const explicit = fromEnv(id);
  if (explicit) return explicit;
  if (id === 'antigravity') {
    const pathHit = onPath(['agy', 'antigravity']);
    if (pathHit) return { path: pathHit, via: 'PATH' };
    return fromAntigravityCommon();
  }
  if (id === 'codex') {
    const pathHit = onPath(['codex']);
    if (pathHit) return { path: pathHit, via: 'PATH' };
    return fromCodexCommon();
  }
  const npmHit = fromNpmGlobal(id);
  if (npmHit) return npmHit;
  const pathHit = onPath([id]);
  return pathHit ? { path: pathHit, via: 'PATH' } : null;
}

function asScriptCommand(entry, args) {
  const ext = path.extname(entry).toLowerCase();
  if (['.js', '.mjs', '.cjs'].includes(ext)) return { command: process.execPath, args: [entry, ...args], entry };
  if (process.platform === 'win32' && ext === '') return { command: process.execPath, args: [entry, ...args], entry };
  return { command: entry, args: [...args], entry };
}

const CLI_ARGS = {
  antigravity: ['acp'],
  gemini: ['--acp'],
  qwen: ['--acp'],
  kimi: ['acp'],
};

/** Returns a UI-friendly status; it does not spawn a session or make a model call. */
export function getHarnessStatus(id, { bridgeHome = defaultBridgeHome() } = {}) {
  const def = HARNESS_DEFINITIONS[id];
  if (!def) return { id, name: id, available: false, message: `未知 Harness：${id}` };
  if (id === 'dsh') {
    const info = bridgeAvailable(bridgeHome);
    let running = 0;
    try {
      const dir = path.join(bridgeHome, 'endpoints');
      running = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith('.json')).length : 0;
    } catch { /* best effort */ }
    const available = Boolean(info.available) && running > 0;
    return {
      id, name: def.name, kind: def.kind, runtimeAgent: def.runtimeAgent, available,
      message: available ? '已连接本机 DSH Agent' : (info.available
        ? '已安装 DSH Agent Bridge，但当前没有运行中的桥接端点；请确认 DSH 正开着并启用 Agent Bridge 插件。'
        : (info.reason || '未找到 DSH Agent Bridge')),
      loginHint: def.loginHint, description: def.description, via: 'agent-bridge',
    };
  }
  const found = resolveExecutable(id);
  if (!found) {
    return {
      id, name: def.name, kind: def.kind, runtimeAgent: def.runtimeAgent, available: false,
      message: `未检测到 ${def.name}。请安装或设置 ${envCandidates(id)[0]} 指向 CLI 入口。`,
      loginHint: def.loginHint, description: def.description, via: null, executable: null,
    };
  }
  const available = true;
  return {
    id, name: def.name, kind: def.kind, runtimeAgent: def.runtimeAgent, available,
    message: `已检测到 ${def.name}；登录与运行状态会在首次派发时验证`,
    loginHint: def.loginHint, description: def.description, via: found.via, executable: found.path,
  };
}

export function listHarnessStatuses(options = {}) {
  return HARNESS_IDS.map((id) => getHarnessStatus(id, options));
}

function launchFor(id, status) {
  if (id === 'dsh') {
    return { bridgeHome: defaultBridgeHome() };
  }
  if (id === 'codex') {
    return { executable: status.executable };
  }
  const args = CLI_ARGS[id];
  if (!args) throw new HarnessError('HARNESS_UNSUPPORTED', `Harness ${id} 没有配置启动参数。`);
  const command = asScriptCommand(status.executable, args);
  return {
    launcher: {
      command: command.command,
      args: command.args,
      env: { ...(process.env.NO_COLOR ? {} : { NO_COLOR: '1' }), FORCE_COLOR: '0' },
      label: status.name,
      description: status.executable,
    },
  };
}

/**
 * Creates an initialized agent client for the chosen local harness.
 * The returned object implements the small ACP-like interface used by Studio:
 * events update/permission/log/exit, newSession, setConfigOption, prompt,
 * closeSession and dispose. Codex's exec adapter implements the same surface.
 */
export async function connectHarnessAgent(id, { bridgeHome = defaultBridgeHome(), clientInfo = { name: 'agentlink-studio', version: STUDIO_VERSION } } = {}) {
  if (!HARNESS_DEFINITIONS[id]) throw new HarnessError('HARNESS_UNKNOWN', `未知的 Harness：${id}`);
  const status = getHarnessStatus(id, { bridgeHome });
  if (!status.available) throw new HarnessError('HARNESS_UNAVAILABLE', `${status.name} 不可用：${status.message} ${status.loginHint || ''}`.trim());

  if (id === 'dsh') {
    const client = new AcpAgentClient({ bridgeHome, clientInfo, label: 'DSH Agent Bridge' });
    await client.start();
    try { await client.initialize(); return client; }
    catch (error) { await client.dispose(); throw error; }
  }
  if (id === 'codex') {
    const client = new CodexExecAgent({ executable: status.executable, label: 'Codex CLI' });
    client.on('log', () => {});
    return client;
  }
  const launch = launchFor(id, status).launcher;
  const client = new AcpAgentClient({
    launcher: { command: launch.command, args: launch.args, env: launch.env },
    clientInfo, label: status.name,
  });
  await client.start();
  try { await client.initialize(); return client; }
  catch (error) { await client.dispose(); throw error; }
}

export function harnessAuthHint(id) {
  return HARNESS_DEFINITIONS[id]?.loginHint || '';
}
