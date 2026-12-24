import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTempProjectFixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-config-rel-'));
  fs.mkdirSync(path.join(tmp, 'website'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'deploy'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'src-tauri'), { recursive: true });
  fs.copyFileSync(path.join(root, 'website', 'site-config.js'), path.join(tmp, 'website', 'site-config.js'));
  fs.writeFileSync(path.join(tmp, 'src-tauri', 'tauri.conf.json'), JSON.stringify({
    version: '0.2.14',
    plugins: {
      updater: {
        pubkey: 'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDExMDUxMzJGM0EyRTNDNkEKUldScVBDNDZMeE1GRWVIaGEwdktnVldoR3pleFJKUUVleVYyaDFDNDB4TXJJRDZSQm05VDRwVG8K',
        endpoints: ['https://agentlink.example.com/updates/latest.json'],
        requireSignedVersion: true,
      },
    },
  }, null, 2));
  fs.writeFileSync(path.join(tmp, 'deploy', 'Caddyfile.example'), [
    '{$AGENTLINK_SITE_DOMAIN:agentlink.example.com} {',
    '  root * /var/www/agentlink-site',
    '}',
    '{$AGENTLINK_HUB_DOMAIN:hub.agentlink.example.com} {',
    '  reverse_proxy 127.0.0.1:8787',
    '}',
  ].join('\n'));
  fs.writeFileSync(path.join(tmp, 'README.md'), [
    '# AgentLink Studio',
    '<!-- agentlink:quick-links:start -->',
    '[官网](https://agentlink.example.com) · [下载安装包](https://github.com/your-org/agentlink-studio/releases/latest) · [GitHub](https://github.com/your-org/agentlink-studio)',
    '<!-- agentlink:quick-links:end -->',
    '<!-- agentlink:release-badge:start -->',
    '![Version](https://img.shields.io/badge/version-v0.2.14-141615)',
    '<!-- agentlink:release-badge:end -->',
  ].join('\n'));
  return tmp;
}

test('configureRelease injects site/hub domains, github repo, version, Caddyfile.generated, and supports idempotent re-runs', async () => {
  const { configureRelease } = await import('../scripts/configure-release.mjs');
  const tmp = makeTempProjectFixture();
  try {
    const first = configureRelease(tmp, {
      siteDomain: 'studio.acme.dev',
      hubDomain: 'hub.acme.dev',
      githubRepo: 'acme-team/agentlink-studio',
      version: '0.2.15',
      installerUrlMode: 'github',
    });

    assert.equal(fs.existsSync(first.caddyfilePath), true);
    const caddy = fs.readFileSync(first.caddyfilePath, 'utf8');
    assert.equal(caddy.includes('studio.acme.dev'), true);
    assert.equal(caddy.includes('hub.acme.dev'), true);
    assert.equal(caddy.includes('example.com'), false);

    const cfg1 = (await import(`${pathToFileURL(path.join(tmp, 'website', 'site-config.js')).href}?t=1`)).SITE_CONFIG;
    assert.equal(cfg1.version, '0.2.15');
    assert.equal(cfg1.siteUrl, 'https://studio.acme.dev');
    assert.equal(cfg1.hubUrl, 'https://hub.acme.dev');
    assert.equal(cfg1.githubRepoUrl, 'https://github.com/acme-team/agentlink-studio');
    assert.equal(cfg1.releaseDownloadUrl, 'https://github.com/acme-team/agentlink-studio/releases/latest');
    assert.equal(cfg1.releaseNotesUrl, 'https://github.com/acme-team/agentlink-studio/releases');
    assert.equal(cfg1.docsUrl, 'https://github.com/acme-team/agentlink-studio/tree/main/docs');

    const readme1 = fs.readFileSync(path.join(tmp, 'README.md'), 'utf8');
    assert.equal(readme1.includes('https://studio.acme.dev'), true);
    assert.equal(readme1.includes('https://github.com/acme-team/agentlink-studio/releases/latest'), true);
    assert.equal(readme1.includes('v0.2.15'), true);

    // Second idempotent re-run with new domain, VPS installer mode, and --apply-tauri-updater
    const second = configureRelease(tmp, {
      siteDomain: 'overlink.org',
      hubDomain: 'hub.overlink.org',
      githubRepo: 'overlink-hq/studio',
      version: '0.2.16',
      updaterPubkey: 'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IFRFU1QxMjM0Cg==',
      installerUrlMode: 'vps',
      applyTauriUpdater: true,
    });
    assert.ok(second.updatedFiles.includes('src-tauri/tauri.conf.json'));

    const cfg2 = (await import(`${pathToFileURL(path.join(tmp, 'website', 'site-config.js')).href}?t=2`)).SITE_CONFIG;
    assert.equal(cfg2.version, '0.2.16');
    assert.equal(cfg2.siteUrl, 'https://overlink.org');
    assert.equal(cfg2.hubUrl, 'https://hub.overlink.org');
    assert.equal(cfg2.releaseDownloadUrl, 'https://overlink.org/updates/AgentLink-Studio-0.2.16-win-x64-tauri-setup.exe');

    const readme2 = fs.readFileSync(path.join(tmp, 'README.md'), 'utf8');
    assert.equal(readme2.includes('https://overlink.org'), true);
    assert.equal(readme2.includes('studio.acme.dev'), false, 'Old domain must be cleanly replaced on re-run');
    assert.equal(readme2.includes('v0.2.16'), true);

    const tauriConf = JSON.parse(fs.readFileSync(path.join(tmp, 'src-tauri', 'tauri.conf.json'), 'utf8'));
    assert.equal(tauriConf.version, '0.2.16');
    assert.deepEqual(tauriConf.plugins.updater.endpoints, ['https://overlink.org/updates/latest.json']);
    assert.equal(tauriConf.plugins.updater.pubkey, 'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IFRFU1QxMjM0Cg==');
    assert.equal(tauriConf.plugins.updater.dangerousInsecureTransportProtocol, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('configureRelease rejects malformed domains, github repos, and versions', async () => {
  const { configureRelease } = await import('../scripts/configure-release.mjs');
  const tmp = makeTempProjectFixture();
  try {
    assert.throws(() => configureRelease(tmp, {
      siteDomain: 'https://bad.example.com',
      hubDomain: 'hub.example.com',
      githubRepo: 'org/repo',
    }), /domain/i);
    assert.throws(() => configureRelease(tmp, {
      siteDomain: 'good.example.com',
      hubDomain: 'hub.example.com',
      githubRepo: 'invalid-repo-format',
    }), /github/i);
    assert.throws(() => configureRelease(tmp, {
      siteDomain: 'good.example.com',
      hubDomain: 'hub.example.com',
      githubRepo: 'org/repo',
      version: 'not-a-semver',
    }), /version/i);
    // Refuses to apply production updater config while keeping the known local test pubkey
    assert.throws(() => configureRelease(tmp, {
      siteDomain: 'studio.acme.dev',
      hubDomain: 'hub.acme.dev',
      githubRepo: 'acme/agentlink',
      version: '0.2.15',
      applyTauriUpdater: true,
    }), /updater-pubkey|test.*key/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
