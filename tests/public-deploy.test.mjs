import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHubServer } from '../hub/server.mjs';
import { initHubOwner } from '../scripts/hub-init-owner.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function startMockSite({ includeUpdateManifest = true } = {}) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.url === '/' || req.url === '/index.html') {
        const html = fs.readFileSync(path.join(root, 'website', 'index.html'), 'utf8');
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      if (req.url === '/updates/latest.json' && includeUpdateManifest) {
        const manifest = {
          version: '0.2.15',
          notes: 'Public release',
          pub_date: '2026-12-25T00:00:00Z',
          platforms: { 'windows-x86_64': { signature: 'dGVzdA==', url: 'https://github.com/org/repo/releases/download/v0.2.15/setup.exe' } },
        };
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' });
        return res.end(JSON.stringify(manifest));
      }
      res.writeHead(404);
      res.end('Not found');
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

test('deploy templates and vps-install.sh satisfy dual-site HTTPS, 200MB Git push, loopback Hub, owner init before Caddy, and 04:00 consistent backup invariants', () => {
  const caddy = fs.readFileSync(path.join(root, 'deploy', 'Caddyfile.example'), 'utf8');
  assert.equal(caddy.includes('AGENTLINK_SITE_DOMAIN'), true);
  assert.equal(caddy.includes('AGENTLINK_HUB_DOMAIN'), true);
  assert.equal(caddy.includes('/var/www/agentlink-site'), true);
  assert.equal(caddy.includes('/var/www/agentlink-updates'), true);
  assert.equal(caddy.includes('no-cache'), true, 'latest.json must carry Cache-Control: no-cache');
  assert.equal(caddy.includes('127.0.0.1:8787'), true);
  assert.equal(/200MB|210MB/i.test(caddy), true, 'Caddyfile must allow >= 200MB Git push bodies');
  assert.equal(/600s|10m/.test(caddy), true, 'Caddyfile must allow long acceptance/push timeouts');

  const unit = fs.readFileSync(path.join(root, 'deploy', 'agentlink-hub.service.example'), 'utf8');
  assert.equal(unit.includes('User=agentlink'), true);
  assert.equal(unit.includes('--host 127.0.0.1 --port 8787'), true);
  assert.equal(unit.includes('AGENTLINK_HUB_TRUST_PROXY=1'), true);
  assert.equal(unit.includes('AGENTLINK_HUB_ALLOW_OPEN_REGISTRATION=1'), true);
  assert.equal(unit.includes('ProtectSystem=strict'), true);
  assert.equal(unit.includes('ReadWritePaths=/var/lib/agentlink-hub'), true);

  const installPath = path.join(root, 'deploy', 'vps-install.sh');
  assert.equal(fs.existsSync(installPath), true, 'deploy/vps-install.sh must exist');
  const script = fs.readFileSync(installPath, 'utf8');
  assert.equal(script.startsWith('#!/usr/bin/env bash'), true);
  assert.equal(script.includes('set -euo pipefail'), true);
  const initIdx = script.indexOf('hub-init-owner.mjs');
  const caddyReloadIdx = script.indexOf('systemctl reload caddy');
  assert.ok(initIdx > 0, 'vps-install.sh must call scripts/hub-init-owner.mjs');
  assert.ok(caddyReloadIdx > initIdx, 'vps-install.sh must initialize owner BEFORE reloading/exposing Caddy');
  assert.equal(script.includes('--invite-only'), true, 'vps-install.sh must allow opting into --invite-only mode');
  assert.equal(script.includes('hub/quotas.mjs'), true, 'vps-install.sh must auto-size backup retention via hub/quotas.mjs');
  assert.equal(script.includes('agentlink-hub-backup.timer'), true, 'vps-install.sh must install daily backup timer');
  assert.equal(script.includes('04:00:00'), true, 'Daily consistent backup timer must run at 04:00');
  assert.equal(script.includes('hub-backup.mjs'), true, 'Backup service must invoke scripts/hub-backup.mjs');
  assert.equal(script.includes('-mtime +${backupDays}'), true, 'Backup script must prune snapshots older than auto-sized retention days');
  assert.equal(script.includes('systemctl stop agentlink-hub'), true, 'Consistent backup must briefly stop Hub');
  assert.equal(script.includes('systemctl start agentlink-hub'), true, 'Consistent backup must restart Hub');
  assert.equal(script.includes('EXIT INT TERM'), true, 'Backup trap must catch EXIT INT TERM to guarantee Hub restart');
  assert.equal(script.includes('ExecStopPost=/bin/systemctl start agentlink-hub.service'), true, 'Backup unit must guarantee Hub restart via ExecStopPost');
  assert.equal(script.includes('TMP_CADDY'), true, 'vps-install.sh must render Caddyfile to a temp file and validate BEFORE overwriting /etc/caddy/Caddyfile');
  const validateTmpIdx = script.indexOf('caddy validate --config "${TMP_CADDY}" --adapter caddyfile');
  const mvCaddyIdx = script.indexOf('mv "${TMP_CADDY}" /etc/caddy/Caddyfile');
  assert.ok(validateTmpIdx > 0 && mvCaddyIdx > validateTmpIdx, 'Must validate temp Caddyfile before moving into /etc/caddy/Caddyfile');
  assert.equal(script.includes('SITE_DOMAIN}" == "${HUB_DOMAIN}'), true, 'Must reject identical site and hub domains');
  assert.equal(script.includes('command -v sudo') && script.includes('command -v curl'), true, 'Must verify sudo and curl prerequisites');
  assert.equal(script.includes('/root') && script.includes('/home'), true, 'Must guard against ProtectHome=true paths under /root or /home');
});

test('verifyPublicHub validates site, updates manifest, Hub health/protocol/headers, 426 gate, and invite-only 403 gate', async () => {
  const { verifyPublicHub } = await import('../scripts/verify-public-hub.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-pub-verify-'));
  const site = await startMockSite({ includeUpdateManifest: true });
  let hubSrv;
  try {
    initHubOwner({ dataDir: tmp, name: 'ProdOwner' });
    hubSrv = await createHubServer({ dataDir: tmp, host: '127.0.0.1', port: 0, quiet: true });

    const res = await verifyPublicHub({
      siteUrl: site.url,
      hubUrl: hubSrv.url,
      checkInviteOnly: true,
      checkPortClosed: false,
    });
    assert.equal(res.ok, true, `Expected pass, got:\n${JSON.stringify(res.checks, null, 2)}`);
    const names = new Set(res.checks.map((c) => c.name));
    assert.equal(names.has('site-home'), true);
    assert.equal(names.has('updates-manifest'), true);
    assert.equal(names.has('hub-health'), true);
    assert.equal(names.has('hub-protocol-426'), true);
    assert.equal(names.has('hub-invite-only-403'), true);
  } finally {
    if (hubSrv) await hubSrv.close();
    site.server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('verifyPublicHub does NOT mutate an empty Hub unless --check-invite-only is explicitly passed, and fails if empty Hub allows open registration', async () => {
  const { verifyPublicHub } = await import('../scripts/verify-public-hub.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-pub-empty-'));
  const site = await startMockSite({ includeUpdateManifest: false });
  let hubSrv;
  try {
    hubSrv = await createHubServer({ dataDir: tmp, host: '127.0.0.1', port: 0, quiet: true });

    // Without checkInviteOnly: must NOT touch /api/users/register, leaving empty Hub untouched
    const safeRes = await verifyPublicHub({
      siteUrl: site.url,
      hubUrl: hubSrv.url,
      checkInviteOnly: false,
      checkPortClosed: false,
    });
    assert.equal(safeRes.ok, true, `Expected non-mutating check to pass:\n${JSON.stringify(safeRes.checks, null, 2)}`);
    assert.equal(Object.keys(hubSrv.hub.state.users).length, 0, 'Without --check-invite-only, verifyPublicHub must NOT create any user on empty Hub');

    // With checkInviteOnly on uninitialized empty Hub: must detect 200 instead of 403 and FAIL clearly
    const strictRes = await verifyPublicHub({
      siteUrl: site.url,
      hubUrl: hubSrv.url,
      checkInviteOnly: true,
      checkPortClosed: false,
    });
    assert.equal(strictRes.ok, false, 'Empty Hub returning 200 to uninvited register must FAIL --check-invite-only');
    const inviteCheck = strictRes.checks.find((c) => c.name === 'hub-invite-only-403');
    assert.equal(inviteCheck?.ok, false);
    assert.equal(inviteCheck?.detail.includes('state.json'), true, 'Failed invite-only check should explain recovery on a fresh Hub');
  } finally {
    if (hubSrv) await hubSrv.close();
    site.server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('checkTcpPortClosed fails on DNS resolution errors instead of false-positive PASS, and passes on refused closed port', async () => {
  const { checkTcpPortClosed } = await import('../scripts/verify-public-hub.mjs');
  const badDns = await checkTcpPortClosed('nonexistent-agentlink-host.invalid', 8787, 1500);
  assert.equal(badDns.closed, false, `DNS failure must NOT report port-closed PASS, got: ${JSON.stringify(badDns)}`);

  // Find a genuinely closed ephemeral port on 127.0.0.1
  const srv = http.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const closedPort = srv.address().port;
  await new Promise((r) => srv.close(r));
  const refused = await checkTcpPortClosed('127.0.0.1', closedPort, 1500);
  assert.equal(refused.closed, true, `Refused closed port should report closed=true, got: ${JSON.stringify(refused)}`);
});
