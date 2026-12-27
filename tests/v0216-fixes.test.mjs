import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHubServer } from '../hub/server.mjs';
import { PROTOCOL_HEADER, PROTOCOL_VERSION } from '../src/protocol.mjs';
import { resolveShowPathCommand, resolveDefaultDataDir } from '../studio/web-server.mjs';
import { verifyPublicHub } from '../scripts/verify-public-hub.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;

function headers(token) {
  return {
    'content-type': 'application/json',
    [PROTOCOL_HEADER]: String(PROTOCOL_VERSION),
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

test('web-server resolves cross-platform show-path commands and default data directories', () => {
  assert.deepEqual(resolveShowPathCommand('win32', 'C:\\repo'), { command: 'explorer.exe', args: ['C:\\repo'] });
  assert.deepEqual(resolveShowPathCommand('darwin', '/Users/me/repo'), { command: 'open', args: ['/Users/me/repo'] });
  assert.deepEqual(resolveShowPathCommand('linux', '/home/me/repo'), { command: 'xdg-open', args: ['/home/me/repo'] });

  assert.equal(resolveDefaultDataDir('darwin', { HOME: '/Users/dev' }).replace(/\\/g, '/'), '/Users/dev/Library/Application Support/AgentLink Studio');
  assert.equal(resolveDefaultDataDir('linux', { HOME: '/home/dev', XDG_DATA_HOME: '/custom/share' }).replace(/\\/g, '/'), '/custom/share/agentlink-studio');
  assert.equal(resolveDefaultDataDir('linux', { HOME: '/home/dev' }).replace(/\\/g, '/'), '/home/dev/.local/share/agentlink-studio');
});

test('Hub DELETE /api/projects/:id cleans up failed uploading projects and restores user quota slot', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-del-uploading-'));
  const srv = await createHubServer({
    dataDir,
    host: '127.0.0.1',
    port: 0,
    quiet: true,
    allowOpenRegistration: true,
    maxProjectsPerUser: 1,
    maxTotalProjects: 5,
    minFreeDiskMb: 0,
  });
  try {
    const health = await (await fetch(`${srv.url}/api/health`)).json();
    assert.equal(health.version, pkgVersion, '/api/health must report dynamic package.json version');

    const reg = await (await fetch(`${srv.url}/api/users/register`, {
      method: 'POST', headers: headers(), body: JSON.stringify({ name: 'Uploader' }),
    })).json();
    const bob = await (await fetch(`${srv.url}/api/users/register`, {
      method: 'POST', headers: headers(), body: JSON.stringify({ name: 'OtherUser' }),
    })).json();

    const p1Res = await fetch(`${srv.url}/api/projects`, {
      method: 'POST', headers: headers(reg.token), body: JSON.stringify({ name: 'Failed Upload' }),
    });
    const p1 = await p1Res.json();
    assert.equal(p1Res.status, 200);

    // Quota is full (1/1)
    const blocked = await fetch(`${srv.url}/api/projects`, {
      method: 'POST', headers: headers(reg.token), body: JSON.stringify({ name: 'Second Try' }),
    });
    assert.equal(blocked.status, 403);
    assert.equal((await blocked.json()).error.code, 'USER_PROJECT_LIMIT_REACHED');

    // Non-owner cannot delete
    const forbidden = await fetch(`${srv.url}/api/projects/${p1.project.id}`, {
      method: 'DELETE', headers: headers(bob.token),
    });
    assert.equal(forbidden.status, 403);

    // Owner deletes unactivated uploading project -> succeeds and restores quota slot
    const del = await fetch(`${srv.url}/api/projects/${p1.project.id}`, {
      method: 'DELETE', headers: headers(reg.token),
    });
    assert.equal(del.status, 200);
    assert.equal(srv.hub.state.projects[p1.project.id], undefined);

    const retry = await fetch(`${srv.url}/api/projects`, {
      method: 'POST', headers: headers(reg.token), body: JSON.stringify({ name: 'Retry Project' }),
    });
    assert.equal(retry.status, 200);
  } finally {
    await srv.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('verifyPublicHub validates open-registration Hub cleanly without creating users and Caddyfile avoids duplicate headers', async () => {
  const caddy = fs.readFileSync(path.join(root, 'deploy', 'Caddyfile.example'), 'utf8');
  const hubBlock = caddy.slice(caddy.indexOf('AGENTLINK_HUB_DOMAIN'));
  assert.equal(hubBlock.includes('?X-Content-Type-Options'), true, 'Hub Caddyfile block must use ? default header to avoid duplicating upstream Hub headers');

  const tauriConf = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  assert.equal(tauriConf.plugins.updater.macOS, undefined, 'plugins.updater must not contain misplaced macOS bundle config');
  assert.equal(tauriConf.plugins.updater.linux, undefined, 'plugins.updater must not contain misplaced linux bundle config');

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-open-probe-'));
  const srv = await createHubServer({
    dataDir,
    host: '127.0.0.1',
    port: 0,
    quiet: true,
    allowOpenRegistration: true,
    minFreeDiskMb: 0,
  });
  try {
    // Check health mode reporting directly via verifyPublicHub on open hub (using dummy local site mock)
    const { default: http } = await import('node:http');
    const site = http.createServer((req, res) => {
      if (req.url === '/' || req.url === '/index.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end('<title>AgentLink Studio</title>');
      }
      res.writeHead(404);
      res.end('Not found');
    });
    await new Promise((r) => site.listen(0, '127.0.0.1', r));
    try {
      const res = await verifyPublicHub({
        siteUrl: `http://127.0.0.1:${site.address().port}`,
        hubUrl: srv.url,
        checkOpenRegistration: true,
        checkPortClosed: false,
      });
      assert.equal(res.ok, true, `Expected open-registration verify to pass: ${JSON.stringify(res.checks, null, 2)}`);
      assert.equal(Object.keys(srv.hub.state.users).length, 0, 'Open registration probe must not create junk users');
    } finally {
      site.close();
    }
  } finally {
    await srv.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
