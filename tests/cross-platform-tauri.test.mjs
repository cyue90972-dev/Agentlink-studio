import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveTargetTriple, sidecarFilename, stageTauriRuntime } from '../scripts/tauri/prepare.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('prepare.mjs resolves Rust target triples and sidecar filenames for Windows, macOS, and Linux', () => {
  assert.equal(resolveTargetTriple({ platform: 'win32', arch: 'x64', env: {} }), 'x86_64-pc-windows-msvc');
  assert.equal(resolveTargetTriple({ platform: 'darwin', arch: 'arm64', env: {} }), 'aarch64-apple-darwin');
  assert.equal(resolveTargetTriple({ platform: 'darwin', arch: 'x64', env: {} }), 'x86_64-apple-darwin');
  assert.equal(resolveTargetTriple({ platform: 'linux', arch: 'x64', env: {} }), 'x86_64-unknown-linux-gnu');
  assert.equal(resolveTargetTriple({ platform: 'linux', arch: 'arm64', env: {} }), 'aarch64-unknown-linux-gnu');

  // Explicit target env takes precedence over host platform/arch
  assert.equal(
    resolveTargetTriple({ platform: 'darwin', arch: 'arm64', env: { TAURI_ENV_TARGET_TRIPLE: 'x86_64-apple-darwin' } }),
    'x86_64-apple-darwin',
  );

  assert.equal(sidecarFilename('x86_64-pc-windows-msvc'), 'node-x86_64-pc-windows-msvc.exe');
  assert.equal(sidecarFilename('aarch64-apple-darwin'), 'node-aarch64-apple-darwin');
  assert.equal(sidecarFilename('x86_64-unknown-linux-gnu'), 'node-x86_64-unknown-linux-gnu');
});

test('stageTauriRuntime succeeds on a clean Git checkout where optional examples/ directory is absent', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-stage-clean-'));
  try {
    for (const dir of ['studio', 'hub', 'src', 'scripts', 'docs', 'dsh', 'bin', 'locale']) {
      fs.mkdirSync(path.join(tmp, dir), { recursive: true });
      fs.writeFileSync(path.join(tmp, dir, 'keep.txt'), 'ok', 'utf8');
    }
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ version: '0.2.15' }), 'utf8');
    for (const file of ['README.md', 'LICENSE', 'icon.svg']) {
      fs.writeFileSync(path.join(tmp, file), 'ok', 'utf8');
    }
    const fakeNode = path.join(tmp, 'fake-node');
    fs.writeFileSync(fakeNode, 'binary', 'utf8');

    const res = stageTauriRuntime({ rootDir: tmp, triple: 'x86_64-unknown-linux-gnu', nodeExecPath: fakeNode });
    assert.equal(fs.existsSync(res.nodeSidecar), true);
    assert.equal(path.basename(res.nodeSidecar), 'node-x86_64-unknown-linux-gnu');
    assert.equal(fs.existsSync(path.join(res.runtimeDir, 'studio', 'keep.txt')), true);
    assert.equal(fs.existsSync(path.join(res.runtimeDir, 'examples')), false);

    // Cross-compile sidecar binary override via AGENTLINK_NODE_SIDECAR_BIN
    const armNode = path.join(tmp, 'node-arm64');
    fs.writeFileSync(armNode, 'arm64-macho', 'utf8');
    const prev = process.env.AGENTLINK_NODE_SIDECAR_BIN;
    process.env.AGENTLINK_NODE_SIDECAR_BIN = armNode;
    try {
      const armRes = stageTauriRuntime({ rootDir: tmp, triple: 'aarch64-apple-darwin' });
      assert.equal(path.basename(armRes.nodeSidecar), 'node-aarch64-apple-darwin');
      assert.equal(fs.readFileSync(armRes.nodeSidecar, 'utf8'), 'arm64-macho');
    } finally {
      if (prev === undefined) delete process.env.AGENTLINK_NODE_SIDECAR_BIN;
      else process.env.AGENTLINK_NODE_SIDECAR_BIN = prev;
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('src-tauri Cargo.toml, main.rs, and tauri.conf.json support Windows, macOS, and Linux builds cleanly', () => {
  const cargoToml = fs.readFileSync(path.join(root, 'src-tauri', 'Cargo.toml'), 'utf8');
  assert.match(cargoToml, /\[target\.'cfg\(windows\)'\.dependencies\]/, 'windows-sys must be scoped to cfg(windows)');
  const depsSection = cargoToml.split(/\[target\.'cfg\(windows\)'\.dependencies\]/)[0];
  assert.equal(depsSection.includes('windows-sys'), false, 'windows-sys must not appear in unconditional [dependencies]');

  const mainRs = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'main.rs'), 'utf8');
  assert.equal(mainRs.includes('target_os = "macos"'), true, 'main.rs must handle macOS data directory');
  assert.equal(mainRs.includes('XDG_DATA_HOME'), true, 'main.rs must handle Linux XDG data directory');
  assert.equal(mainRs.includes('Library'), true, 'main.rs must use ~/Library/Application Support on macOS');

  const tauriConf = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  assert.equal(tauriConf.bundle.icon.includes('icons/icon.icns'), true, 'macOS icon.icns must be listed in bundle.icon');
  assert.equal(tauriConf.bundle.icon.includes('icons/icon.png'), true, 'Linux icon.png must be listed in bundle.icon');
  assert.equal(fs.existsSync(path.join(root, 'src-tauri', 'icons', 'icon.icns')), true);
});

test('GitHub Actions release workflow builds Windows, macOS (arm64 + x64), and Linux (deb + AppImage)', () => {
  const wfPath = path.join(root, '.github', 'workflows', 'release.yml');
  assert.equal(fs.existsSync(wfPath), true, '.github/workflows/release.yml must exist');
  const wf = fs.readFileSync(wfPath, 'utf8');
  assert.equal(wf.includes('workflow_dispatch'), true);
  assert.equal(/macos-(latest|14|15)/.test(wf), true);
  assert.equal(wf.includes('ubuntu-22.04'), true);
  assert.equal(wf.includes('windows-latest'), true);
  assert.equal(wf.includes('libwebkit2gtk-4.1-dev'), true, 'Linux runner must install WebKitGTK 4.1 dependencies');
  assert.equal(/bundles:\s*"?dmg"?/.test(wf), true);
  assert.equal(/bundles:\s*"?deb,appimage"?/.test(wf), true);
  assert.equal(/bundles:\s*"?nsis"?/.test(wf), true);
  assert.equal(wf.includes('--bundles "${{ matrix.bundles }}"'), true);
  assert.equal(wf.includes('gh release upload'), true);
});
