#!/usr/bin/env node
/**
 * Stages the Node runtime and the bundled Node sidecar binary for the Tauri shell
 * across Windows, macOS (Apple Silicon & Intel), and Linux (x64 & arm64).
 * Run before `tauri dev` / `tauri build` (also wired as beforeBuildCommand).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TARGET_MAP = Object.freeze({
  'win32:x64': 'x86_64-pc-windows-msvc',
  'win32:arm64': 'aarch64-pc-windows-msvc',
  'darwin:arm64': 'aarch64-apple-darwin',
  'darwin:x64': 'x86_64-apple-darwin',
  'linux:x64': 'x86_64-unknown-linux-gnu',
  'linux:arm64': 'aarch64-unknown-linux-gnu',
});

export function resolveTargetTriple({ platform = process.platform, arch = process.arch, env = process.env, argv = [] } = {}) {
  const idx = argv.indexOf('--target');
  const cliTarget = idx >= 0 && argv[idx + 1] ? String(argv[idx + 1]).trim() : '';
  const explicit = cliTarget || String(env?.TAURI_ENV_TARGET_TRIPLE || env?.CARGO_BUILD_TARGET || '').trim();
  if (explicit) return explicit;
  const key = `${platform}:${arch}`;
  const triple = TARGET_MAP[key];
  if (!triple) {
    throw new Error(`Unsupported Tauri host target (${key}). Pass --target <rust-triple> or set TAURI_ENV_TARGET_TRIPLE.`);
  }
  return triple;
}

export function sidecarFilename(triple) {
  const isWin = String(triple).includes('windows');
  return `node-${triple}${isWin ? '.exe' : ''}`;
}

export function stageTauriRuntime({ rootDir, triple, nodeExecPath } = {}) {
  const root = rootDir || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const tauriDir = path.join(root, 'src-tauri');
  const runtimeDir = path.join(tauriDir, 'resources', 'runtime');
  const binDir = path.join(tauriDir, 'binaries');
  const resolvedTriple = triple || resolveTargetTriple({ argv: process.argv.slice(2) });
  const resolvedNodeBin = nodeExecPath || (process.env.AGENTLINK_NODE_SIDECAR_BIN && process.env.AGENTLINK_NODE_SIDECAR_BIN.trim()) || process.execPath;
  const nodeSidecar = path.join(binDir, sidecarFilename(resolvedTriple));

  fs.rmSync(runtimeDir, { recursive: true, force: true });
  fs.mkdirSync(runtimeDir, { recursive: true });
  for (const dir of ['studio', 'hub', 'src', 'scripts', 'docs', 'dsh', 'bin', 'locale']) {
    fs.cpSync(path.join(root, dir), path.join(runtimeDir, dir), { recursive: true });
  }
  for (const optionalDir of ['examples']) {
    const src = path.join(root, optionalDir);
    if (fs.existsSync(src)) {
      fs.cpSync(src, path.join(runtimeDir, optionalDir), { recursive: true });
    }
  }
  for (const file of ['package.json', 'README.md', 'LICENSE', 'icon.svg']) {
    fs.copyFileSync(path.join(root, file), path.join(runtimeDir, file));
  }
  fs.writeFileSync(
    path.join(runtimeDir, 'VERSION.txt'),
    `${JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version}\n`,
    'utf8',
  );

  fs.mkdirSync(binDir, { recursive: true });
  fs.copyFileSync(resolvedNodeBin, nodeSidecar);
  if (!resolvedTriple.includes('windows')) {
    fs.chmodSync(nodeSidecar, 0o755);
  }
  fs.writeFileSync(
    path.join(runtimeDir, 'NODE_RUNTIME.txt'),
    `Bundled Node.js ${process.version} (${path.basename(nodeSidecar)})\n`,
    'utf8',
  );

  return {
    runtimeDir,
    nodeSidecar,
    triple: resolvedTriple,
    topLevelCount: fs.readdirSync(runtimeDir, { withFileTypes: true }).length,
    sidecarBytes: fs.statSync(nodeSidecar).size,
  };
}

function isMain() {
  try {
    return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isMain()) {
  const result = stageTauriRuntime();
  console.log(`Tauri runtime staged: ${result.runtimeDir} (${result.topLevelCount} top-level entries)`);
  console.log(`Node sidecar: ${result.nodeSidecar} (${result.sidecarBytes} bytes, ${process.version}, target=${result.triple})`);
}
