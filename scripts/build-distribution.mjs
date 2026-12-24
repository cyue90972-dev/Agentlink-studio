#!/usr/bin/env node
/**
 * Builds the self-contained Windows distribution:
 *   dist/AgentLink-Studio-<version>-win-x64/
 *   dist/AgentLink-Studio-<version>-win-x64.zip
 *
 * Includes a bundled node.exe (no Node.js install required by end users),
 * portable VBS launcher, PowerShell per-user installer/uninstaller, docs,
 * and the demo project. Uses PowerShell's .NET ZipFile to create the archive.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnCapture } from '../src/spawn-capture.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (process.platform !== 'win32') throw new Error('This distribution builder targets Windows x64.');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version;
const name = `AgentLink-Studio-${version}-win-x64`;
const distRoot = path.join(root, 'dist');
const stage = path.join(distRoot, name);
const zipPath = path.join(distRoot, `${name}.zip`);
const winTemplates = path.join(root, 'packaging', 'windows');
const appDir = path.join(stage, 'app');

fs.rmSync(stage, { recursive: true, force: true });
fs.rmSync(zipPath, { force: true });
fs.mkdirSync(appDir, { recursive: true });
fs.mkdirSync(path.join(appDir, 'scripts'), { recursive: true });

function copyDir(relative, destRelative = relative) {
  const source = path.join(root, relative);
  if (!fs.existsSync(source)) throw new Error(`Missing distribution input: ${relative}`);
  fs.cpSync(source, path.join(appDir, destRelative), { recursive: true, dereference: false });
}
for (const dir of ['studio', 'hub', 'src', 'scripts', 'dsh', 'bin', 'locale', 'docs', 'examples']) copyDir(dir);
for (const file of ['package.json', 'README.md', 'LICENSE', 'icon.svg']) fs.copyFileSync(path.join(root, file), path.join(appDir, file));

// Runtime pieces specific to the packaged app.
fs.copyFileSync(process.execPath, path.join(appDir, 'node.exe'));
fs.writeFileSync(path.join(appDir, 'VERSION.txt'), `${version}\n`, 'utf8');
fs.copyFileSync(path.join(winTemplates, 'Start AgentLink Studio.vbs'), path.join(appDir, 'Start AgentLink Studio.vbs'));
fs.copyFileSync(path.join(winTemplates, 'Start AgentLink Studio (debug).cmd'), path.join(appDir, 'Start AgentLink Studio (debug).cmd'));
// This report contains the hash of the zip itself, so it intentionally lives
// outside the package (otherwise rebuilding would change the hash forever).
fs.rmSync(path.join(appDir, 'docs', 'distribution-verification.json'), { force: true });
for (const file of ['Install AgentLink Studio.cmd', 'Install-AgentLinkStudio.ps1', 'Uninstall AgentLink Studio.cmd', 'Uninstall-AgentLinkStudio.ps1', 'README-DISTRIBUTION.txt']) {
  fs.copyFileSync(path.join(winTemplates, file), path.join(stage, file));
}
fs.writeFileSync(path.join(stage, 'VERSION.txt'), `${version}\n`, 'utf8');

// Node.js is MIT-licensed and included as an unmodified node.exe.
fs.writeFileSync(path.join(appDir, 'THIRD-PARTY-NOTICES.md'), `# Third-party notices\n\n## Node.js ${process.version}\n\nAgentLink Studio bundles the official Node.js runtime as \`node.exe\`.\nNode.js is licensed under the MIT License.\n\nCopyright Node.js contributors. All rights reserved.\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the "Software"), to deal\nin the Software without restriction, including without limitation the rights\nto use, copy, modify, merge, publish, distribute, sublicense, and/or sell\ncopies of the Software, and to permit persons to whom the Software is\nfurnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in\nall copies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\nFITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\nLIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\nOUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN\nTHE SOFTWARE.\n`, 'utf8');

function countFiles(dir) {
  let count = 0; let bytes = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { const sub = countFiles(full); count += sub.count; bytes += sub.bytes; }
    else { count += 1; bytes += fs.statSync(full).size; }
  }
  return { count, bytes };
}
function psQuote(value) { return `'${String(value).replaceAll("'", "''")}'`; }
const zipScript = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory(${psQuote(stage)}, ${psQuote(zipPath)}, [System.IO.Compression.CompressionLevel]::Optimal, $true)`;
const zipped = spawnCapture('powershell.exe', ['-NoProfile', '-Command', zipScript], { timeoutMs: 600_000, windowsHide: true, encoding: 'utf8' });
if (zipped.status !== 0) throw new Error(`Zip creation failed: ${zipped.stderr || zipped.stdout || zipped.error?.message}`);
if (!fs.existsSync(zipPath)) throw new Error('Zip creation completed without producing the archive.');
const stat = countFiles(stage);
const zipBytes = fs.statSync(zipPath).size;
const hash = crypto.createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
const manifest = {
  name, version, builtAt: new Date().toISOString(), platform: 'windows-x64',
  bundledNode: process.version, files: stat.count, uncompressedBytes: stat.bytes,
  zip: { file: path.basename(zipPath), bytes: zipBytes, sha256: hash },
  binary: { file: 'app/node.exe', bytes: fs.statSync(path.join(appDir, 'node.exe')).size },
};
fs.writeFileSync(path.join(distRoot, `${name}-manifest.json`), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log(JSON.stringify(manifest, null, 2));
console.log(`\nDistribution ready:\n  folder: ${stage}\n  zip:    ${zipPath}`);
