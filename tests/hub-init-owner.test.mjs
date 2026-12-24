import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hub } from '../hub/hub.mjs';
import { createHubServer } from '../hub/server.mjs';
import { PROTOCOL_HEADER, PROTOCOL_VERSION } from '../src/protocol.mjs';
import { spawnCapture } from '../src/spawn-capture.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('initHubOwner creates first owner with strong password & recovery code, locks Hub to invite-only, and skips idempotently on re-run', async () => {
  const { initHubOwner } = await import('../scripts/hub-init-owner.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-init-owner-'));
  let hubSrv;
  try {
    const first = initHubOwner({ dataDir: tmp, name: 'SiteOwner' });
    assert.equal(first.initialized, true);
    assert.equal(first.skipped, false);
    assert.equal(first.userCount, 1);
    assert.equal(first.user.name, 'SiteOwner');
    assert.equal(first.user.hasPassword, true);
    assert.ok(typeof first.password === 'string' && first.password.length >= 16);
    assert.ok(typeof first.recoveryCode === 'string' && first.recoveryCode.startsWith('alrc_'));

    // Password login succeeds against persisted Hub state
    const hub = new Hub({ dataDir: tmp });
    const login = hub.loginWithPassword('SiteOwner', first.password);
    assert.equal(login.user.id, first.user.id);

    // Second run is strictly idempotent and must NOT overwrite or add another account
    const second = initHubOwner({ dataDir: tmp, name: 'AnotherName', password: 'NewPassword12345!' });
    assert.equal(second.initialized, false);
    assert.equal(second.skipped, true);
    assert.equal(second.userCount, 1);
    assert.equal(second.password, undefined);

    // Original password still works
    const hubAfter = new Hub({ dataDir: tmp });
    assert.equal(Object.keys(hubAfter.state.users).length, 1);
    assert.equal(hubAfter.loginWithPassword('SiteOwner', first.password).user.id, first.user.id);

    // Starting HTTP server immediately enforces invite-only (403 without invite code)
    hubSrv = await createHubServer({ dataDir: tmp, host: '127.0.0.1', port: 0, quiet: true });
    const reg = await fetch(`${hubSrv.url}/api/users/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) },
      body: JSON.stringify({ name: 'Stranger' }),
    });
    assert.equal(reg.status, 403);
    const body = await reg.json();
    assert.equal(body.error?.code, 'REGISTRATION_REQUIRES_INVITE');
  } finally {
    if (hubSrv) await hubSrv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('initHubOwner rejects weak explicit password and supports CLI --json output', async () => {
  const { initHubOwner } = await import('../scripts/hub-init-owner.mjs');
  const tmpWeak = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-init-weak-'));
  const tmpCli = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-init-cli-'));
  try {
    assert.throws(() => initHubOwner({ dataDir: tmpWeak, name: 'Admin', password: 'short' }), /8 to 256|weak/i);
    // Weak password failure must NOT leave a dangling passwordless user in state.json
    const hubAfterWeak = new Hub({ dataDir: tmpWeak });
    assert.equal(Object.keys(hubAfterWeak.state.users).length, 0, 'Failed init must not persist a partial passwordless user');

    const res = spawnCapture(process.execPath, [
      path.join(root, 'scripts', 'hub-init-owner.mjs'),
      '--data', tmpCli,
      '--name', 'CliAdmin',
      '--json',
    ], { cwd: root, windowsHide: true });
    assert.equal(res.status, 0, `CLI failed: ${res.stderr}`);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.initialized, true);
    assert.equal(parsed.user.name, 'CliAdmin');
    assert.ok(parsed.recoveryCode.startsWith('alrc_'));
  } finally {
    fs.rmSync(tmpWeak, { recursive: true, force: true });
    fs.rmSync(tmpCli, { recursive: true, force: true });
  }
});

test('initHubOwner rolls back created user cleanly if setPassword fails unexpectedly', async () => {
  const { initHubOwner } = await import('../scripts/hub-init-owner.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-init-rollback-'));
  try {
    assert.throws(() => initHubOwner({
      dataDir: tmp,
      name: 'RollbackOwner',
      password: 'ValidStrongPassword123!',
      _onBeforeSetPassword() { throw new Error('Simulated crash before password save'); },
    }), /Simulated crash/);
    const hub = new Hub({ dataDir: tmp });
    assert.equal(Object.keys(hub.state.users).length, 0, 'Rollback must leave 0 users so Hub is not locked out without password');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
