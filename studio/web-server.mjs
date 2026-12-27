/** Local desktop-service HTTP server: Studio API + static renderer + SSE + embedded local Hub. */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { StudioService, errorInfo } from './lib/studio-service.mjs';
import { isUnsafeWindowsNetworkOrDevicePath } from './lib/local-git.mjs';
import { createHubServer } from '../hub/server.mjs';
import { spawnCaptureAsync } from '../src/spawn-capture-async.mjs';
import { acquireDataDirLock } from '../src/data-dir-lock.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const APP_VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8')).version || '0.2.18'; }
  catch { return '0.2.18'; }
})();
const STATIC = new Map([
  ['/', ['renderer/index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['renderer/index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['renderer/styles.css', 'text/css; charset=utf-8']],
  ['/product.css', ['renderer/product.css', 'text/css; charset=utf-8']],
  ['/app.js', ['renderer/app.js', 'application/javascript; charset=utf-8']],
  ['/web-bridge.js', ['renderer/web-bridge.js', 'application/javascript; charset=utf-8']],
  ['/icon.png', ['assets/icon.png', 'image/png']],
]);

const MAX_SSE_CLIENTS = 32;
const STUDIO_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' http://127.0.0.1:* http://localhost:* ipc: http://ipc.localhost https://ipc.localhost",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

function studioSecurityHeaders(extra = {}) {
  return {
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    ...extra,
  };
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, studioSecurityHeaders({ 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store' }));
  res.end(body);
}

function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, studioSecurityHeaders({ 'content-type': type, 'content-length': Buffer.byteLength(text) }));
  res.end(text);
}

async function readJson(req, limit = 2 * 1024 * 1024) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length; if (size > limit) throw Object.assign(new Error('Request body too large'), { code: 'BODY_TOO_LARGE', status: 413 });
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw Object.assign(new Error('Invalid JSON body'), { code: 'INVALID_JSON', status: 400 }); }
}

function isLocalHostname(hostname) {
  return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(String(hostname || '').toLowerCase());
}

function isLocalHubUrl(hubUrl) {
  try { const u = new URL(hubUrl); return isLocalHostname(u.hostname); } catch { return false; }
}

function isAllowedStudioRequest(req, actualPort) {
  const hostHeader = String(req.headers.host || '').trim();
  if (hostHeader) {
    let parsedHost;
    try { parsedHost = new URL(`http://${hostHeader}`); } catch { return false; }
    if (!isLocalHostname(parsedHost.hostname)) return false;
    if (actualPort && parsedHost.port && Number(parsedHost.port) !== Number(actualPort)) return false;
  }
  const origin = String(req.headers.origin || '').trim();
  let isTauriOrigin = false;
  if (origin) {
    let parsedOrigin;
    try { parsedOrigin = new URL(origin); } catch { return false; }
    isTauriOrigin = parsedOrigin.protocol === 'tauri:' || parsedOrigin.hostname === 'tauri.localhost';
    if (!isTauriOrigin) {
      if (!isLocalHostname(parsedOrigin.hostname)) return false;
      if (actualPort && parsedOrigin.port && Number(parsedOrigin.port) !== Number(actualPort)) return false;
    }
  }
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  const secFetchMode = String(req.headers['sec-fetch-mode'] || '').trim().toLowerCase();
  const isTopGetNavigation = req.method === 'GET' && secFetchMode === 'navigate';
  if (secFetchSite === 'cross-site' && !isTauriOrigin && !isTopGetNavigation) return false;
  return true;
}

function requireJsonContentType(req) {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (!ct.startsWith('application/json')) {
    throw Object.assign(new Error('Content-Type must be application/json.'), { code: 'UNSUPPORTED_MEDIA_TYPE', status: 415 });
  }
}

async function hubHealthy(hubUrl) {
  try { const response = await fetch(`${hubUrl}/api/health`, { signal: AbortSignal.timeout(1500) }); return response.ok; } catch { return false; }
}

export function resolveShowPathCommand(platform, target) {
  if (platform === 'win32') return { command: 'explorer.exe', args: [target] };
  if (platform === 'darwin') return { command: 'open', args: [target] };
  return { command: 'xdg-open', args: [target] };
}

export function resolveDefaultDataDir(platform = process.platform, env = process.env, homeDir = os.homedir()) {
  if (platform === 'win32') return path.join(env.APPDATA || homeDir, 'AgentLink Studio');
  if (platform === 'darwin') return path.join(env.HOME || homeDir, 'Library', 'Application Support', 'AgentLink Studio');
  const xdg = env.XDG_DATA_HOME && String(env.XDG_DATA_HOME).trim();
  return path.join(xdg || path.join(env.HOME || homeDir, '.local', 'share'), 'agentlink-studio');
}

/** Native OS folder picker (Windows PowerShell, macOS AppleScript, Linux zenity/kdialog); env override is for automated tests. */
async function pickFolderNative({ title = '选择文件夹（支持在弹窗内新建文件夹）' } = {}) {
  if (process.env.AGENTLINK_STUDIO_PICK_FOLDER) return { canceled: false, path: path.resolve(process.env.AGENTLINK_STUDIO_PICK_FOLDER) };
  const safeTitle = String(title || '选择文件夹').replace(/["'`$]/g, '').slice(0, 120);
  if (process.platform === 'win32') {
    const script = [
      "$ErrorActionPreference='Stop'",
      'Add-Type -AssemblyName System.Windows.Forms',
      '$f=New-Object System.Windows.Forms.Form',
      '$f.TopMost=$true',
      '$f.StartPosition=[System.Windows.Forms.FormStartPosition]::CenterScreen',
      '$f.Width=1; $f.Height=1; $f.ShowInTaskbar=$false; $f.Opacity=0',
      "$d=New-Object System.Windows.Forms.FolderBrowserDialog",
      `$d.Description='${safeTitle}'`,
      '$d.ShowNewFolderButton=$true',
      'try { $f.Show(); $f.Activate(); $r=$d.ShowDialog($f) } finally { $f.Dispose() }',
      "if($r -eq [System.Windows.Forms.DialogResult]::OK){[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($d.SelectedPath))}",
    ].join('; ');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const result = await spawnCaptureAsync('powershell.exe', ['-NoProfile', '-STA', '-EncodedCommand', encoded], { timeoutMs: 600_000, windowsHide: true });
    if (result.error || result.status !== 0) throw Object.assign(new Error(`无法打开文件夹选择器：${String(result.stderr || result.error?.message || '').slice(-400)}`), { code: 'PICKER_FAILED' });
    const b64 = String(result.stdout || '').trim();
    if (!b64) return { canceled: true };
    try { return { canceled: false, path: Buffer.from(b64, 'base64').toString('utf8') }; }
    catch { throw Object.assign(new Error('文件夹选择器返回了无法解析的路径。'), { code: 'PICKER_FAILED' }); }
  }
  if (process.platform === 'darwin') {
    const script = `POSIX path of (choose folder with prompt "${safeTitle}")`;
    const result = await spawnCaptureAsync('osascript', ['-e', script], { timeoutMs: 600_000 });
    const stderr = String(result.stderr || '');
    if (result.status !== 0 && (/User canceled/i.test(stderr) || /-128/.test(stderr))) return { canceled: true };
    if (result.error || result.status !== 0) throw Object.assign(new Error(`无法打开 macOS 文件夹选择器：${stderr.slice(-300) || result.error?.message || ''}`), { code: 'PICKER_FAILED' });
    const chosen = String(result.stdout || '').trim().replace(/\/+$/, '') || '/';
    return chosen ? { canceled: false, path: chosen } : { canceled: true };
  }
  for (const [cmd, args] of [
    ['zenity', ['--file-selection', '--directory', `--title=${safeTitle}`]],
    ['kdialog', ['--getexistingdirectory', os.homedir()]],
  ]) {
    const result = await spawnCaptureAsync(cmd, args, { timeoutMs: 600_000 });
    if (result.error?.code === 'ENOENT') continue;
    if (result.status === 1 && !String(result.stdout || '').trim()) return { canceled: true };
    if (result.error || result.status !== 0) throw Object.assign(new Error(`无法打开 Linux 文件夹选择器（${cmd}）：${String(result.stderr || result.error?.message || '').slice(-300)}`), { code: 'PICKER_FAILED' });
    const chosen = String(result.stdout || '').trim();
    return chosen ? { canceled: false, path: chosen } : { canceled: true };
  }
  throw Object.assign(new Error('当前 Linux 环境未安装 zenity 或 kdialog；请直接在上方输入框粘贴项目文件夹路径。'), { code: 'PICKER_UNAVAILABLE' });
}

/**
 * @param {{dataDir:string, port?:number, host?:string, autoHub?:boolean, quiet?:boolean, agentFactory?:Function}} options
 */
export async function createStudioWebServer({ dataDir, port = 8790, host = '127.0.0.1', autoHub = true, quiet = true, agentFactory = undefined }) {
  const dataDirLock = acquireDataDirLock(dataDir, 'studio');
  try {
  const service = agentFactory ? new StudioService({ dataDir, agentFactory }) : new StudioService({ dataDir });
  let hubServer = null;
  let hubServerPort = null;
  let hubStarting = null;
  let actualPort = port;
  const sseClients = new Set();

  async function ensureHub() {
    const hubUrl = service.store.profile.hubUrl;
    if (!autoHub || !isLocalHubUrl(hubUrl)) return false;
    if (await hubHealthy(hubUrl)) return true;
    const parsed = new URL(hubUrl);
    const hubPort = Number(parsed.port || 8787);
    if (hubServer && hubServerPort === hubPort) return hubHealthy(hubUrl);
    if (hubStarting) return hubStarting;
    hubStarting = (async () => {
      try {
        if (hubServer && hubServerPort !== hubPort) {
          try { await hubServer.close(); } catch { /* ignore */ }
          hubServer = null;
          hubServerPort = null;
        }
        hubServer = await createHubServer({ dataDir: path.join(dataDir, 'hub-data'), host: '127.0.0.1', port: hubPort, quiet });
        hubServerPort = hubServer.port;
        return true;
      } catch (error) {
        if (!quiet) console.error('[studio] embedded hub failed:', error.message);
        hubServer = null;
        hubServerPort = null;
        return false;
      } finally { hubStarting = null; }
    })();
    return hubStarting;
  }

  await ensureHub();

  service.on('event', (event) => {
    const data = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of sseClients) { try { res.write(data); } catch { /* ignore */ } }
  });

  const server = http.createServer(async (req, res) => {
    try {
      if (!isAllowedStudioRequest(req, actualPort)) {
        return sendJson(res, 403, { ok: false, error: { code: 'FORBIDDEN_ORIGIN', message: 'Cross-origin or non-localhost Studio request rejected.' } });
      }
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = url.pathname;
      if (req.method === 'GET' && STATIC.has(pathname)) {
        const [relative, type] = STATIC.get(pathname);
        const file = path.join(here, relative);
        if (!fs.existsSync(file)) return sendText(res, 404, 'Static asset missing.');
        const content = fs.readFileSync(file);
        const isHtml = type.startsWith('text/html');
        res.writeHead(200, studioSecurityHeaders({
          'content-type': type,
          'content-length': content.length,
          'cache-control': 'no-cache',
          ...(isHtml ? { 'content-security-policy': STUDIO_CSP } : {}),
        }));
        return res.end(content);
      }
      if (req.method === 'GET' && pathname === '/api/studio/info') {
        return sendJson(res, 200, { ok: true, name: 'AgentLink Studio', transport: 'web-app-window', version: APP_VERSION });
      }
      if (req.method === 'GET' && pathname === '/api/studio/events') {
        if (sseClients.size >= MAX_SSE_CLIENTS) {
          return sendJson(res, 429, { ok: false, error: { code: 'TOO_MANY_STREAMS', message: 'Too many active SSE event streams.' } });
        }
        res.writeHead(200, studioSecurityHeaders({ 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' }));
        res.write(': connected\n\n');
        sseClients.add(res);
        const timer = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* ignore */ } }, 20_000);
        req.on('close', () => { clearInterval(timer); sseClients.delete(res); });
        return;
      }
      if (req.method === 'POST' && pathname === '/api/studio/call') {
        requireJsonContentType(req);
        const body = await readJson(req);
        try { const data = await service.call(body.method, body.payload ?? {}); return sendJson(res, 200, { ok: true, data }); }
        catch (error) { return sendJson(res, 200, { ok: false, error: errorInfo(error) }); }
      }
      if (req.method === 'POST' && pathname === '/api/studio/pick-folder') {
        requireJsonContentType(req);
        const body = await readJson(req);
        try { return sendJson(res, 200, await pickFolderNative({ title: body?.title })); }
        catch (error) { return sendJson(res, 500, { canceled: true, error: { code: error.code || 'PICKER_FAILED', message: error.message } }); }
      }
      if (req.method === 'POST' && pathname === '/api/studio/start-local-hub') {
        requireJsonContentType(req);
        const started = await ensureHub();
        return sendJson(res, 200, { started });
      }
      if (req.method === 'POST' && pathname === '/api/studio/show-path') {
        requireJsonContentType(req);
        const body = await readJson(req);
        const raw = typeof body.path === 'string' ? body.path.trim() : '';
        if (!raw || isUnsafeWindowsNetworkOrDevicePath(raw)) return sendJson(res, 200, { ok: false });
        const target = path.resolve(raw);
        let stat;
        try { stat = fs.statSync(target); } catch { return sendJson(res, 200, { ok: false }); }
        if (!stat.isDirectory()) return sendJson(res, 200, { ok: false });
        const { command, args } = resolveShowPathCommand(process.platform, target);
        try { spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: false }).unref(); return sendJson(res, 200, { ok: true }); }
        catch { return sendJson(res, 200, { ok: false }); }
      }
      return sendText(res, 404, 'Not found.', 'text/plain; charset=utf-8');
    } catch (error) {
      if (!res.headersSent) return sendJson(res, error.status || 500, { ok: false, error: errorInfo(error) });
      try { res.end(); } catch { /* ignore */ }
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => { server.off('error', reject); resolve(); });
  });
  const address = server.address();
  actualPort = typeof address === 'object' && address ? address.port : port;
  const url = `http://${host}:${actualPort}`;

  return {
    server, service, url, port: actualPort,
    get hubServer() { return hubServer; },
    async close() {
      for (const res of sseClients) { try { res.end(); } catch { /* ignore */ } }
      sseClients.clear();
      await new Promise((resolve) => server.close(() => resolve()));
      try { await service.dispose(); } catch { /* ignore */ }
      if (hubServer) { try { await hubServer.close(); } catch { /* ignore */ } }
      dataDirLock.release();
    },
  };
  } catch (error) {
    dataDirLock.release();
    throw error;
  }
}

function isMain() {
  try { return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
  catch { return false; }
}

if (isMain()) {
  const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
  const dataDir = path.resolve(arg('data', process.env.AGENTLINK_STUDIO_DATA_DIR || resolveDefaultDataDir()));
  const port = Number(arg('port', 8790));
  const s = await createStudioWebServer({ dataDir, port, host: '127.0.0.1' });
  console.log(`AgentLink Studio service: ${s.url}`);
  console.log(`Data directory: ${dataDir}`);
  const stop = async () => { try { await s.close(); } catch { /* ignore */ } process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
