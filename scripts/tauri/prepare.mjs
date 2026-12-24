#!/usr/bin/env node
/**
 * Stages the Node runtime and the bundled node.exe sidecar for the Tauri shell.
 * Run before `tauri dev` / `tauri build` (also wired as beforeBuildCommand).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tauriDir = path.join(root, 'src-tauri');
const runtimeDir = path.join(tauriDir, 'resources', 'runtime');
const binDir = path.join(tauriDir, 'binaries');
const triple = 'x86_64-pc-windows-msvc';
const nodeSidecar = path.join(binDir, `node-${triple}.exe`);

if (process.platform !== 'win32') throw new Error('Tauri runtime staging currently targets Windows x64 only.');

fs.rmSync(runtimeDir, { recursive: true, force: true });
fs.mkdirSync(runtimeDir, { recursive: true });
for (const dir of ['studio', 'hub', 'src', 'scripts', 'docs', 'examples', 'dsh', 'bin', 'locale']) {
  fs.cpSync(path.join(root, dir), path.join(runtimeDir, dir), { recursive: true });
}
for (const file of ['package.json', 'README.md', 'LICENSE', 'icon.svg']) {
  fs.copyFileSync(path.join(root, file), path.join(runtimeDir, file));
}
fs.writeFileSync(path.join(runtimeDir, 'VERSION.txt'), `${JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version}\n`, 'utf8');

fs.mkdirSync(binDir, { recursive: true });
fs.copyFileSync(process.execPath, nodeSidecar);
fs.writeFileSync(path.join(runtimeDir, 'NODE_RUNTIME.txt'), `Bundled Node.js ${process.version} (${path.basename(nodeSidecar)})\n`, 'utf8');

const files = fs.readdirSync(runtimeDir, { withFileTypes: true }).length;
console.log(`Tauri runtime staged: ${runtimeDir} (${files} top-level entries)`);
console.log(`Node sidecar: ${nodeSidecar} (${fs.statSync(nodeSidecar).size} bytes, ${process.version})`);
