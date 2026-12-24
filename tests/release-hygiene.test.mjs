import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('.gitignore blocks build outputs, local secrets, verification JSONs, and internal planning artifacts', () => {
  const ignorePath = path.join(root, '.gitignore');
  assert.equal(fs.existsSync(ignorePath), true, '.gitignore must exist at repo root');
  const raw = fs.readFileSync(ignorePath, 'utf8');
  for (const requiredRule of [
    'node_modules/',
    'dist/',
    'backups/',
    '.studio-ui-e2e/',
    'src-tauri/target*/',
    'src-tauri/binaries/',
    'src-tauri/resources/',
    'src-tauri/gen/',
    'design/',
    '.cargo/config.toml',
    'docs/*-verification*.json',
    'docs/studio-*-ui.json',
    'docs/studio-ui-e2e.json',
    'docs/superpowers/',
    'examples/demo-taskflow/',
    'examples/studio-demo-project/',
    'deploy/Caddyfile.generated',
    '*.key',
    '*.pem',
    '.env',
  ]) {
    assert.equal(raw.includes(requiredRule), true, `.gitignore missing rule: ${requiredRule}`);
  }
});

test('src-tauri/tauri.conf.json uses clean HTTPS updater template while local test config lives in tauri.local-update.conf.json', () => {
  const prodConf = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  const updater = prodConf.plugins?.updater;
  assert.ok(updater, 'plugins.updater must exist in tauri.conf.json');
  assert.ok(Array.isArray(updater.endpoints) && updater.endpoints.length > 0);
  for (const ep of updater.endpoints) {
    assert.equal(ep.startsWith('https://'), true, `Updater endpoint must use https://, got ${ep}`);
    assert.equal(ep.includes('127.0.0.1'), false, `Updater endpoint must not contain 127.0.0.1: ${ep}`);
  }
  assert.notEqual(updater.dangerousInsecureTransportProtocol, true, 'Production tauri.conf.json must not enable dangerousInsecureTransportProtocol');
  assert.equal(updater.requireSignedVersion, true);

  const localPath = path.join(root, 'src-tauri', 'tauri.local-update.conf.json');
  assert.equal(fs.existsSync(localPath), true, 'src-tauri/tauri.local-update.conf.json must exist');
  const localConf = JSON.parse(fs.readFileSync(localPath, 'utf8'));
  assert.deepEqual(localConf.plugins?.updater?.endpoints, ['http://127.0.0.1:8791/latest.json']);
  assert.equal(localConf.plugins?.updater?.dangerousInsecureTransportProtocol, true);
});

test('scanWorkspaceHygiene catches oversized files, secret keys, tokens, PII, insecure tauri.conf.json, and production placeholders without .git', async () => {
  const { scanWorkspaceHygiene } = await import('../scripts/check-release-hygiene.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-hygiene-'));
  try {
    fs.writeFileSync(path.join(tmp, '.gitignore'), 'ignored-dir/\n*.log\n');
    fs.mkdirSync(path.join(tmp, 'ignored-dir'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'ignored-dir', 'secret.key'), 'ignored secret');
    fs.mkdirSync(path.join(tmp, 'src-tauri'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'docs'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'website'), { recursive: true });

    // Nested .git repo inside a non-ignored directory
    fs.mkdirSync(path.join(tmp, 'examples', 'bad-subrepo', '.git'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'examples', 'bad-subrepo', '.git', 'HEAD'), 'ref: refs/heads/main\n');
    // Oversized file (> 1 KB custom limit in test)
    fs.writeFileSync(path.join(tmp, 'big.bin'), Buffer.alloc(2048, 0x41));
    // Forbidden key file
    const sampleSecretHeader = ['untrusted comment:', 'minisign', 'secret', 'key'].join(' ');
    fs.writeFileSync(path.join(tmp, 'prod.key'), `${sampleSecretHeader}\n`);
    // Token + PII leak in docs (assembled dynamically so this test file itself stays clean)
    const sampleToken = `${'alt'}_${'abcdef0123456789abcdef0123456789'}`;
    const sampleUserPath = ['C:', 'Users', '27949', 'Desktop'].join('\\');
    const sampleLanIp = ['192', '168', '1', '101'].join('.');
    fs.writeFileSync(path.join(tmp, 'docs', 'leak.md'), `token=${sampleToken}\npath=${sampleUserPath}\nip=${sampleLanIp}\n`);
    // Insecure tauri.conf.json
    fs.writeFileSync(path.join(tmp, 'src-tauri', 'tauri.conf.json'), JSON.stringify({
      plugins: { updater: { pubkey: 'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDExMDUxMzJGM0EyRTNDNkEK', endpoints: ['http://127.0.0.1:8791/latest.json'], dangerousInsecureTransportProtocol: true } },
    }));
    // Placeholder site-config.js
    fs.writeFileSync(path.join(tmp, 'website', 'site-config.js'), 'export const SITE_CONFIG = { siteUrl: "https://agentlink.example.com", githubRepoUrl: "https://github.com/your-org/agentlink-studio" };\n');

    const res = scanWorkspaceHygiene(tmp, { maxFileBytes: 1024, production: true });
    assert.equal(res.ok, false);
    const codes = new Set(res.errors.map((e) => e.code));
    assert.equal(codes.has('FILE_TOO_LARGE'), true, `Expected FILE_TOO_LARGE, got ${[...codes]}`);
    assert.equal(codes.has('FORBIDDEN_FILENAME'), true, `Expected FORBIDDEN_FILENAME, got ${[...codes]}`);
    assert.equal(codes.has('SECRET_PATTERN'), true, `Expected SECRET_PATTERN, got ${[...codes]}`);
    assert.equal(codes.has('PII_PATTERN'), true, `Expected PII_PATTERN, got ${[...codes]}`);
    assert.equal(codes.has('INSECURE_TAURI_UPDATER'), true, `Expected INSECURE_TAURI_UPDATER, got ${[...codes]}`);
    assert.equal(codes.has('TEST_TAURI_PUBKEY'), true, `Expected TEST_TAURI_PUBKEY, got ${[...codes]}`);
    assert.equal(codes.has('NESTED_GIT_REPO'), true, `Expected NESTED_GIT_REPO, got ${[...codes]}`);
    assert.equal(codes.has('PRODUCTION_PLACEHOLDER'), true, `Expected PRODUCTION_PLACEHOLDER, got ${[...codes]}`);
    // Ensure gitignored secret.key was NOT reported
    assert.equal(res.errors.some((e) => e.file.includes('ignored-dir')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('scanWorkspaceHygiene passes cleanly on the real repository (default mode)', async () => {
  const { scanWorkspaceHygiene } = await import('../scripts/check-release-hygiene.mjs');
  const res = scanWorkspaceHygiene(root);
  assert.equal(res.ok, true, `Hygiene errors:\n${res.errors.map((e) => `- [${e.code}] ${e.file}: ${e.message}`).join('\n')}`);
  assert.ok(res.checkedFiles > 30, `Expected >30 checked files, got ${res.checkedFiles}`);
});

test('public OSS README, changelog, release guide, cross-region checklist, and public lobby roadmap exist with valid local links', () => {
  const requiredDocs = [
    'README.md',
    'docs/changelog.md',
    'docs/github-release-guide.md',
    'docs/cross-region-test-checklist.md',
    'docs/roadmap-public-lobby.md',
  ];
  for (const rel of requiredDocs) {
    const abs = path.join(root, ...rel.split('/'));
    assert.equal(fs.existsSync(abs), true, `Missing public doc: ${rel}`);
    assert.ok(fs.statSync(abs).size > 800, `Doc looks incomplete: ${rel}`);
  }

  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  for (const marker of [
    '<!-- agentlink:quick-links:start -->',
    '<!-- agentlink:quick-links:end -->',
    '<!-- agentlink:release-badge:start -->',
    '<!-- agentlink:release-badge:end -->',
    '<!-- agentlink:vps-cmd:start -->',
    '<!-- agentlink:vps-cmd:end -->',
  ]) {
    assert.equal(readme.includes(marker), true, `README.md missing idempotent marker: ${marker}`);
  }
  assert.equal(/公开共创大厅/.test(readme), true, 'README.md must mention the public co-creation lobby roadmap');
  assert.equal(/邀请制/.test(readme), true, 'README.md must state the current invite-only security boundary');
  assert.equal(readme.includes('dist/AgentLink-Studio-'), false, 'README.md must not link gitignored local dist/ installers');

  // Verify every local relative markdown link across README.md and ALL non-ignored docs/*.md resolves to a tracked file
  const allPublicMarkdown = [
    'README.md',
    ...fs.readdirSync(path.join(root, 'docs')).filter((n) => n.endsWith('.md')).map((n) => `docs/${n}`),
  ];
  const badLinks = [];
  for (const rel of allPublicMarkdown) {
    const abs = path.join(root, ...rel.split('/'));
    const dir = path.dirname(abs);
    const content = fs.readFileSync(abs, 'utf8');
    const links = [...content.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((m) => m[1]);
    for (const target of links) {
      if (/^(?:https?:|mailto:|#)/i.test(target)) continue;
      const clean = target.split('#')[0];
      if (!clean) continue;
      const resolved = path.resolve(dir, clean);
      const relFromRoot = path.relative(root, resolved).replace(/\\/g, '/');
      const isIgnoredArtifact = /^(?:dist|design|backups)\//.test(relFromRoot)
        || /-verification.*\.json$|^studio-.*-ui\.json$|^studio-ui-e2e\.json$/i.test(path.basename(clean));
      if (!fs.existsSync(resolved) || isIgnoredArtifact) {
        badLinks.push(`${rel} -> ${target}`);
      }
    }
  }
  assert.deepEqual(badLinks, [], `Broken or gitignored Markdown links:\n${badLinks.join('\n')}`);
});
