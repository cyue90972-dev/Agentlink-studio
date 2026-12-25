#!/usr/bin/env node
/**
 * AgentLink Studio desktop launcher (Windows prototype).
 *
 * Starts the local Studio service (and embedded Hub if needed), then opens the
 * UI as a frameless Edge app window (WebView2/Chromium application mode).
 * This avoids requiring a working Electron binary and works in the same
 * environment where the desktop workflow will be used.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createStudioWebServer } from '../studio/web-server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};
const hasFlag = (name) => process.argv.includes(`--${name}`);

function defaultDataDir() {
  if (process.platform === 'win32') return path.join(process.env.APPDATA || os.homedir(), 'AgentLink Studio');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'AgentLink Studio');
  const xdg = process.env.XDG_DATA_HOME && process.env.XDG_DATA_HOME.trim();
  return path.join(xdg || path.join(os.homedir(), '.local', 'share'), 'agentlink-studio');
}

const dataDir = path.resolve(arg('data', process.env.AGENTLINK_STUDIO_DATA_DIR || defaultDataDir()));
fs.mkdirSync(dataDir, { recursive: true });

function findEdge() {
  if (process.env.AGENTLINK_STUDIO_BROWSER && fs.existsSync(process.env.AGENTLINK_STUDIO_BROWSER)) return process.env.AGENTLINK_STUDIO_BROWSER;
  const candidates = [
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

async function existingStudio(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/studio/info`, { signal: AbortSignal.timeout(800) });
    if (!response.ok) return false;
    const info = await response.json();
    return info?.ok === true && info?.name === 'AgentLink Studio';
  } catch { return false; }
}

let studioServer = null;
let port = Number(arg('port', process.env.AGENTLINK_STUDIO_PORT || 8790));
let url = `http://127.0.0.1:${port}`;
let reused = false;

if (await existingStudio(port)) {
  reused = true;
} else {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    try {
      studioServer = await createStudioWebServer({ dataDir, port, host: '127.0.0.1', autoHub: true });
      port = studioServer.port;
      url = studioServer.url;
      break;
    } catch (error) {
      if (error?.code !== 'EADDRINUSE') throw error;
      port += 1;
    }
  }
  if (!studioServer && !(await existingStudio(port))) {
    console.error('AgentLink Studio could not bind a local port.');
    process.exit(1);
  }
  if (!studioServer) { url = `http://127.0.0.1:${port}`; reused = true; }
}

console.log(`AgentLink Studio: ${url}`);
console.log(`Data directory: ${dataDir}`);

const edge = findEdge();
const noBrowser = hasFlag('no-browser') || process.env.AGENTLINK_STUDIO_NO_BROWSER === '1';
if (noBrowser) {
  if (!studioServer) { console.error('Nothing to serve: no Studio server is running on this port.'); process.exit(1); }
  // Keep the process alive serving the API for automated UI clients.
  console.log('Serving UI without opening a browser window (--no-browser).');
} else if (edge) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CHROME_CRASHPAD_PIPE_NAME;
  const profile = path.join(dataDir, 'edge-profile');
  fs.mkdirSync(profile, { recursive: true });
  const edgeArgs = [
    `--app=${url}`,
    `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--no-sandbox',
    '--window-size=1420,920',
  ];
  const browser = spawn(edge, edgeArgs, { cwd: root, env, stdio: 'ignore', windowsHide: false });
  browser.once('exit', () => {
    if (studioServer) setTimeout(() => { void studioServer.close().finally(() => process.exit(0)); }, 800);
  });
  if (!studioServer && reused) browser.unref();
  console.log(`Opened app window with Microsoft Edge (${edge}). Close the window to stop Studio.`);
} else {
  // Last-resort fallback: open the app in the default browser.
  const command = process.platform === 'win32' ? 'cmd.exe' : (process.platform === 'darwin' ? 'open' : 'xdg-open');
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  console.log('Edge was not found; opened the UI in the default browser instead.');
}

process.on('uncaughtException', (error) => { console.error('[studio] fatal:', error); if (studioServer) void studioServer.close().finally(() => process.exit(1)); else process.exit(1); });
