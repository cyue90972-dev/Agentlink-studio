#!/usr/bin/env node
/**
 * Parameterized production release configurator for AgentLink Studio.
 * Idempotently updates website/site-config.js, README.md marker blocks,
 * deploy/Caddyfile.generated (gitignored), and optionally src-tauri/tauri.conf.json.
 *
 * Usage:
 *   node scripts/configure-release.mjs \
 *     --site-domain agentlink.yourdomain.com \
 *     --hub-domain hub.yourdomain.com \
 *     --github-repo owner/agentlink-studio \
 *     [--version 0.2.16] \
 *     [--updater-pubkey <base64>] \
 *     [--installer-url-mode github|vps] \
 *     [--apply-tauri-updater]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DOMAIN_RE = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const TEST_UPDATER_PUBKEY_FINGERPRINT = '1105132F3A2E3C6A';

function isKnownTestUpdaterPubkey(pubkeyBase64) {
  if (typeof pubkeyBase64 !== 'string' || !pubkeyBase64.trim()) return false;
  try {
    return Buffer.from(pubkeyBase64.trim(), 'base64').toString('utf8').includes(TEST_UPDATER_PUBKEY_FINGERPRINT);
  } catch {
    return false;
  }
}

function assertValidDomain(value, label) {
  const clean = String(value ?? '').trim().toLowerCase();
  if (!DOMAIN_RE.test(clean)) {
    throw new Error(`Invalid ${label} domain "${value}". Pass a bare hostname like agentlink.example.org (without https:// or trailing slash).`);
  }
  return clean;
}

function assertValidGithubRepo(value) {
  const clean = String(value ?? '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  if (!GITHUB_REPO_RE.test(clean)) {
    throw new Error(`Invalid GitHub repository "${value}". Expected "owner/repo".`);
  }
  return clean;
}

function assertValidVersion(value) {
  if (value === undefined || value === null || value === '') return null;
  const clean = String(value).trim().replace(/^v/i, '');
  if (!SEMVER_RE.test(clean)) {
    throw new Error(`Invalid semantic version "${value}". Expected e.g. 0.2.16.`);
  }
  return clean;
}

function replaceConfigField(source, key, newValue) {
  const escaped = JSON.stringify(newValue);
  const re = new RegExp(`(^\\s*${key}\\s*:\\s*)(['"\`][^'"\`]*['"\`])(,?)`, 'm');
  if (!re.test(source)) return source;
  return source.replace(re, `$1'${escaped.slice(1, -1).replace(/'/g, "\\'")}'$3`);
}

function replaceMarkerBlock(source, name, innerContent) {
  const re = new RegExp(`(<!--\\s*agentlink:${name}:start\\s*-->)[\\s\\S]*?(<!--\\s*agentlink:${name}:end\\s*-->)`, 'm');
  if (!re.test(source)) return source;
  return source.replace(re, `$1\n${innerContent}\n$2`);
}

export function configureRelease(rootDir, options = {}) {
  const absRoot = path.resolve(rootDir);
  const siteDomain = assertValidDomain(options.siteDomain, 'site');
  const hubDomain = assertValidDomain(options.hubDomain, 'hub');
  const githubRepo = assertValidGithubRepo(options.githubRepo);
  const explicitVersion = assertValidVersion(options.version);
  const installerUrlMode = options.installerUrlMode === 'vps' ? 'vps' : 'github';
  const updaterPubkey = typeof options.updaterPubkey === 'string' && options.updaterPubkey.trim() ? options.updaterPubkey.trim() : null;
  const applyTauriUpdater = Boolean(options.applyTauriUpdater);

  const siteConfigPath = path.join(absRoot, 'website', 'site-config.js');
  const readmePath = path.join(absRoot, 'README.md');
  const caddyExamplePath = path.join(absRoot, 'deploy', 'Caddyfile.example');
  const caddyGeneratedPath = path.join(absRoot, 'deploy', 'Caddyfile.generated');
  const tauriConfPath = path.join(absRoot, 'src-tauri', 'tauri.conf.json');

  // Determine version from explicit option or current tauri.conf.json / site-config.js
  let resolvedVersion = explicitVersion;
  if (!resolvedVersion && fs.existsSync(tauriConfPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
      if (typeof parsed.version === 'string' && SEMVER_RE.test(parsed.version)) resolvedVersion = parsed.version;
    } catch { /* fallback below */ }
  }
  if (!resolvedVersion) resolvedVersion = '0.2.16';

  const siteUrl = `https://${siteDomain}`;
  const hubUrl = `https://${hubDomain}`;
  const githubRepoUrl = `https://github.com/${githubRepo}`;
  const releaseNotesUrl = `${githubRepoUrl}/releases`;
  const docsUrl = `${githubRepoUrl}/tree/main/docs`;
  const deployGuideUrl = `${githubRepoUrl}/blob/main/docs/network-deploy.md`;
  const releaseDownloadUrl = installerUrlMode === 'vps'
    ? `${siteUrl}/updates/AgentLink-Studio-${resolvedVersion}-win-x64-tauri-setup.exe`
    : `${githubRepoUrl}/releases/latest`;
  const updaterEndpoint = `${siteUrl}/updates/latest.json`;

  const updatedFiles = [];

  // 1. Update website/site-config.js
  if (fs.existsSync(siteConfigPath)) {
    let cfg = fs.readFileSync(siteConfigPath, 'utf8');
    cfg = replaceConfigField(cfg, 'version', resolvedVersion);
    cfg = replaceConfigField(cfg, 'siteUrl', siteUrl);
    cfg = replaceConfigField(cfg, 'hubUrl', hubUrl);
    cfg = replaceConfigField(cfg, 'githubRepoUrl', githubRepoUrl);
    cfg = replaceConfigField(cfg, 'releaseDownloadUrl', releaseDownloadUrl);
    cfg = replaceConfigField(cfg, 'releaseNotesUrl', releaseNotesUrl);
    cfg = replaceConfigField(cfg, 'docsUrl', docsUrl);
    cfg = replaceConfigField(cfg, 'deployGuideUrl', deployGuideUrl);
    fs.writeFileSync(siteConfigPath, cfg, 'utf8');
    updatedFiles.push('website/site-config.js');
  }

  // 2. Update README.md idempotent marker blocks
  if (fs.existsSync(readmePath)) {
    let readme = fs.readFileSync(readmePath, 'utf8');
    const quickLinks = `[官方网站](${siteUrl}) · [下载桌面安装包（Win / macOS / Linux）](${releaseDownloadUrl}) · [快速上手](#快速上手) · [VPS 自托管](docs/network-deploy.md) · [路线图](docs/roadmap-public-lobby.md) · [GitHub](${githubRepoUrl})`;
    const releaseBadge = `![Version](https://img.shields.io/badge/version-v${resolvedVersion}-141615) ![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-2f5c52) ![Node](https://img.shields.io/badge/node-24.x-339933) ![License](https://img.shields.io/badge/license-MIT-f5e600)`;
    const vpsCmd = [
      '```bash',
      `sudo bash deploy/vps-install.sh --site-domain ${siteDomain} --hub-domain ${hubDomain} --owner-name Admin`,
      `node scripts/verify-public-hub.mjs --site ${siteUrl} --hub ${hubUrl} --check-open-registration --check-port-closed`,
      '```',
    ].join('\n');

    const next = replaceMarkerBlock(
      replaceMarkerBlock(
        replaceMarkerBlock(readme, 'quick-links', quickLinks),
        'release-badge',
        releaseBadge,
      ),
      'vps-cmd',
      vpsCmd,
    );
    if (next !== readme) {
      fs.writeFileSync(readmePath, next, 'utf8');
      updatedFiles.push('README.md');
    }
  }

  // 3. Render deploy/Caddyfile.generated
  if (fs.existsSync(caddyExamplePath)) {
    let caddy = fs.readFileSync(caddyExamplePath, 'utf8');
    caddy = caddy
      .replace(/\{\$AGENTLINK_SITE_DOMAIN(?::[^}]+)?\}/g, siteDomain)
      .replace(/\{\$AGENTLINK_HUB_DOMAIN(?::[^}]+)?\}/g, hubDomain)
      .replace(/\b(?:hub\.)?agentlink\.example\.com\b/g, (m) => (m.startsWith('hub.') ? hubDomain : siteDomain))
      .replace(/\bhub\.example\.com\b/g, hubDomain);
    fs.writeFileSync(caddyGeneratedPath, caddy, 'utf8');
    updatedFiles.push('deploy/Caddyfile.generated');
  }

  // 4. Optional --apply-tauri-updater update to src-tauri/tauri.conf.json
  if (applyTauriUpdater && fs.existsSync(tauriConfPath)) {
    const parsed = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
    if (explicitVersion) parsed.version = explicitVersion;
    parsed.plugins = parsed.plugins || {};
    parsed.plugins.updater = parsed.plugins.updater || {};
    const finalPubkey = updaterPubkey || parsed.plugins.updater.pubkey;
    if (!finalPubkey || isKnownTestUpdaterPubkey(finalPubkey)) {
      throw new Error('Refusing to apply production updater config with the local test Minisign key (1105132F3A2E3C6A). Generate a production keypair and pass --updater-pubkey <base64>.');
    }
    parsed.plugins.updater.endpoints = [updaterEndpoint];
    parsed.plugins.updater.requireSignedVersion = true;
    delete parsed.plugins.updater.dangerousInsecureTransportProtocol;
    parsed.plugins.updater.pubkey = finalPubkey;
    fs.writeFileSync(tauriConfPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
    updatedFiles.push('src-tauri/tauri.conf.json');
  }

  return {
    updatedFiles,
    caddyfilePath: caddyGeneratedPath,
    summary: {
      version: resolvedVersion,
      siteUrl,
      hubUrl,
      githubRepoUrl,
      releaseDownloadUrl,
      updaterEndpoint,
      applyTauriUpdater,
    },
  };
}

function isMain() {
  try { return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
  catch { return false; }
}

if (isMain()) {
  const argv = process.argv.slice(2);
  const option = (flag, fallback = undefined) => {
    const idx = argv.indexOf(`--${flag}`);
    return idx >= 0 && argv[idx + 1] !== undefined ? argv[idx + 1] : fallback;
  };
  const rootDir = path.resolve(option('root', path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')));
  const siteDomain = option('site-domain');
  const hubDomain = option('hub-domain');
  const githubRepo = option('github-repo');
  const version = option('version');
  const updaterPubkey = option('updater-pubkey');
  const installerUrlMode = option('installer-url-mode', 'github');
  const applyTauriUpdater = argv.includes('--apply-tauri-updater');

  if (!siteDomain || !hubDomain || !githubRepo) {
    console.error('Usage: node scripts/configure-release.mjs --site-domain <domain> --hub-domain <hub.domain> --github-repo <owner/repo> [--version 0.2.16] [--updater-pubkey <base64>] [--installer-url-mode github|vps] [--apply-tauri-updater]');
    process.exit(1);
  }

  try {
    const res = configureRelease(rootDir, {
      siteDomain,
      hubDomain,
      githubRepo,
      version,
      updaterPubkey,
      installerUrlMode,
      applyTauriUpdater,
    });
    console.log(JSON.stringify({ ok: true, ...res }, null, 2));
  } catch (err) {
    console.error(`[configure-release] Failed: ${err.message}`);
    process.exitCode = 1;
  }
}
