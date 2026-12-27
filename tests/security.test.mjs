import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHubServer } from '../hub/server.mjs';
import { acceptanceEnvironment } from '../hub/git-service.mjs';
import { Hub } from '../hub/hub.mjs';
import { createStudioWebServer } from '../studio/web-server.mjs';
import { StudioService } from '../studio/lib/studio-service.mjs';
import { PROTOCOL_VERSION, PROTOCOL_HEADER } from '../src/protocol.mjs';
import { consumeRateLimit, pruneExpiredBuckets, createLoginFailureGuard } from '../hub/rate-limit.mjs';
import { normalizeScope, isUnsafeRepoPath } from '../src/scope.mjs';
import { LocalGit } from '../studio/lib/local-git.mjs';
import { runGit } from '../src/git.mjs';

test('acceptance checks get a minimal environment without Hub secrets', () => {
  const env = acceptanceEnvironment({
    PATH: 'C:\\bin',
    SystemRoot: 'C:\\Windows',
    AGENTLINK_STUDIO_TOKEN: 'alt_secret-token',
    GEMINI_API_KEY: 'secret-gemini-key',
    OPENAI_API_KEY: 'secret-openai-key',
    AGENTLINK_CHECK: 'should-be-overwritten',
    AGENTLINK_HARNESS_GEMINI_CLI: 'C:\\secret\\gemini.js',
  });
  assert.equal(env.PATH, 'C:\\bin');
  assert.equal(env.SystemRoot, 'C:\\Windows');
  assert.equal(env.AGENTLINK_CHECK, 'hub');
  assert.equal(env.GIT_TERMINAL_PROMPT, '0');
  for (const forbidden of ['AGENTLINK_STUDIO_TOKEN', 'GEMINI_API_KEY', 'OPENAI_API_KEY', 'AGENTLINK_HARNESS_GEMINI_CLI']) {
    assert.equal(Object.hasOwn(env, forbidden), false, `${forbidden} must not leak to an acceptance check`);
  }
});

test('Hub registration throttle returns 429 and API responses carry baseline security headers', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-security-hub-'));
  const server = await createHubServer({ dataDir, host: '127.0.0.1', port: 0, quiet: true, registerLimitPerMinute: 2, allowOpenRegistration: true });
  try {
    const register = (name) => fetch(`${server.url}/api/users/register`, {
      method: 'POST', headers: { 'content-type': 'application/json', [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) }, body: JSON.stringify({ name }),
    });
    assert.equal((await register('first')).status, 200);
    assert.equal((await register('second')).status, 200);
    const throttled = await register('third');
    assert.equal(throttled.status, 429);
    assert.ok(Number(throttled.headers.get('retry-after')) >= 1);
    const body = await throttled.json();
    assert.equal(body.ok, false);
    assert.equal(body.error.code, 'RATE_LIMITED');

    const health = await fetch(`${server.url}/api/health`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('x-frame-options'), 'DENY');
    assert.equal(health.headers.get('referrer-policy'), 'no-referrer');
    const pkgVersion = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
    assert.equal((await health.json()).version, pkgVersion);
    assert.equal((await (await fetch(`${server.url}/api/health`)).json()).protocolVersion, PROTOCOL_VERSION);
    assert.equal(health.headers.get(PROTOCOL_HEADER), String(PROTOCOL_VERSION));

    const noProtocol = await fetch(`${server.url}/api/projects`);
    assert.equal(noProtocol.status, 426);
    assert.equal((await noProtocol.json()).error.code, 'PROTOCOL_VERSION_MISMATCH');
    const wrongProtocol = await fetch(`${server.url}/api/projects`, { headers: { [PROTOCOL_HEADER]: '999' } });
    assert.equal(wrongProtocol.status, 426);
    assert.equal((await wrongProtocol.json()).error.details.required, PROTOCOL_VERSION);

    const protectedResponse = await fetch(`${server.url}/api/projects`, { headers: { [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) } });
    assert.equal(protectedResponse.status, 401);
    assert.equal(protectedResponse.headers.get('x-content-type-options'), 'nosniff');
  } finally {
    await server.close().catch(() => {});
    try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* temp */ }
  }
});

test('Studio data directory is single-writer and reclaims a stale lock', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-studio-lock-'));
  let first; let second;
  try {
    first = await createStudioWebServer({ dataDir, port: 0, autoHub: false, quiet: true });
    const lockFile = path.join(dataDir, 'studio.lock');
    assert.ok(fs.existsSync(lockFile));
    await assert.rejects(
      () => createStudioWebServer({ dataDir, port: 0, autoHub: false, quiet: true }),
      (error) => error.code === 'DATA_DIR_IN_USE' && error.ownerPid === process.pid,
    );
    await first.close(); first = null;
    assert.equal(fs.existsSync(lockFile), false, 'closing must release the data directory lock');
    fs.writeFileSync(lockFile, JSON.stringify({ pid: -1, token: 'stale-lock' }));
    second = await createStudioWebServer({ dataDir, port: 0, autoHub: false, quiet: true });
    assert.ok(fs.existsSync(lockFile), 'a stale lock should be replaced by the new owner');
    await second.close(); second = null;
    assert.equal(fs.existsSync(lockFile), false);
  } finally {
    if (first) await first.close().catch(() => {});
    if (second) await second.close().catch(() => {});
    try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* temp */ }
  }
});

test('Studio reports an old Hub without a matching protocol version as disconnected', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-protocol-health-'));
  const fakeHub = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'agentlink-hub', version: '0.0.0-old' }));
  });
  await new Promise((resolve) => fakeHub.listen(0, '127.0.0.1', resolve));
  const port = fakeHub.address().port;
  let service;
  try {
    service = new StudioService({ dataDir });
    const health = await service.hubHealth(`http://127.0.0.1:${port}`, 1000);
    assert.equal(health.connected, false);
    assert.equal(health.error.code, 'PROTOCOL_VERSION_MISMATCH');
    assert.match(health.error.message, /协议版本不匹配/);
  } finally {
    if (service) await service.dispose().catch(() => {});
    await new Promise((resolve) => fakeHub.close(resolve));
    try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* temp */ }
  }
});

test('Hub access token expires, refresh rotates both tokens, and logout revokes the session', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-token-lifecycle-'));
  const server = await createHubServer({ dataDir, host: '127.0.0.1', port: 0, quiet: true });
  const base = { 'content-type': 'application/json', [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) };
  const bearer = (token) => ({ ...base, authorization: `Bearer ${token}` });
  try {
    const register = await fetch(`${server.url}/api/users/register`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Token Lifecycle' }) });
    const created = await register.json();
    assert.equal(register.status, 200, register.text);
    assert.match(created.token, /^alt_/);
    assert.match(created.refreshToken, /^alr_/);
    assert.ok(Date.parse(created.expiresAt) > Date.now());
    assert.ok(Date.parse(created.refreshExpiresAt) > Date.parse(created.expiresAt));
    assert.equal((await fetch(`${server.url}/api/me`, { headers: bearer(created.token) })).status, 200);

    server.hub.state.users[created.user.id].tokenExpiresAt = new Date(Date.now() - 1000).toISOString();
    server.hub.save();
    assert.equal((await fetch(`${server.url}/api/me`, { headers: bearer(created.token) })).status, 401);

    const refresh = await fetch(`${server.url}/api/auth/refresh`, { method: 'POST', headers: base, body: JSON.stringify({ refreshToken: created.refreshToken }) });
    assert.equal(refresh.status, 200, refresh.text);
    const refreshed = await refresh.json();
    assert.match(refreshed.token, /^alt_/);
    assert.match(refreshed.refreshToken, /^alr_/);
    assert.notEqual(refreshed.token, created.token);
    assert.notEqual(refreshed.refreshToken, created.refreshToken);
    assert.equal((await fetch(`${server.url}/api/me`, { headers: bearer(refreshed.token) })).status, 200);

    const reused = await fetch(`${server.url}/api/auth/refresh`, { method: 'POST', headers: base, body: JSON.stringify({ refreshToken: created.refreshToken }) });
    assert.equal(reused.status, 401, 'a rotated refresh token must be single-use');
    assert.equal((await reused.json()).error.code, 'REFRESH_INVALID');

    const logout = await fetch(`${server.url}/api/auth/logout`, { method: 'POST', headers: bearer(refreshed.token), body: '{}' });
    assert.equal(logout.status, 200, logout.text);
    assert.equal((await fetch(`${server.url}/api/me`, { headers: bearer(refreshed.token) })).status, 401);
    assert.equal((await fetch(`${server.url}/api/auth/refresh`, { method: 'POST', headers: base, body: JSON.stringify({ refreshToken: refreshed.refreshToken }) })).status, 401);
  } finally {
    await server.close().catch(() => {});
    try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* temp */ }
  }
});

test('Hub global API rate limit returns 429 + Retry-After while health remains reachable', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-api-limit-'));
  const server = await createHubServer({ dataDir, host: '127.0.0.1', port: 0, quiet: true, apiLimitPerMinute: 3 });
  const headers = { [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) };
  try {
    for (let i = 0; i < 3; i += 1) {
      assert.equal((await fetch(`${server.url}/api/projects`, { headers })).status, 401);
    }
    const limited = await fetch(`${server.url}/api/projects`, { headers });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) >= 1);
    const body = await limited.json();
    assert.equal(body.error.code, 'RATE_LIMITED');
    assert.equal(body.error.details.limitPerMinute, 3);
    assert.equal((await fetch(`${server.url}/api/health`)).status, 200, 'health checks must not be blocked by the API budget');
  } finally {
    await server.close().catch(() => {});
    try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* temp */ }
  }
});

test('Hub password accounts: scrypt hash, login, recovery-code rotation, and invalid-credential handling', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-password-accounts-'));
  const server = await createHubServer({ dataDir, host: '127.0.0.1', port: 0, quiet: true });
  const base = { 'content-type': 'application/json', [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) };
  const bearer = (token) => ({ ...base, authorization: `Bearer ${token}` });
  try {
    const registered = await (await fetch(`${server.url}/api/users/register`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Password Owner' }) })).json();
    const set = await fetch(`${server.url}/api/auth/password`, { method: 'POST', headers: bearer(registered.token), body: JSON.stringify({ newPassword: 'first-password' }) });
    assert.equal(set.status, 200);
    const setBody = await set.json();
    assert.match(setBody.recoveryCode, /^alrc_/);
    assert.equal(setBody.user.hasPassword, true);
    const stored = server.hub.state.users[registered.user.id];
    assert.match(stored.passwordHash, /^scrypt\$16384\$8\$1\$/);
    assert.equal(stored.passwordHash.includes('first-password'), false, 'password must never be stored in plaintext');
    assert.equal(JSON.stringify(stored).includes(setBody.recoveryCode), false, 'recovery code plaintext must not be stored');
    assert.ok(stored.recoveryHash);
    assert.equal((await fetch(`${server.url}/api/auth/password`, { method: 'POST', headers: bearer(registered.token), body: JSON.stringify({ newPassword: 'another-password' }) })).status, 403);

    const wrong = await fetch(`${server.url}/api/auth/login`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Password Owner', password: 'wrong-password' }) });
    assert.equal(wrong.status, 401);
    assert.equal((await wrong.json()).error.code, 'INVALID_CREDENTIALS');
    const login = await fetch(`${server.url}/api/auth/login`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Password Owner', password: 'first-password' }) });
    assert.equal(login.status, 200);
    const loggedIn = await login.json();
    assert.equal(loggedIn.user.hasPassword, true);
    assert.match(loggedIn.refreshToken, /^alr_/);

    const recovered = await fetch(`${server.url}/api/auth/recover`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Password Owner', recoveryCode: setBody.recoveryCode, newPassword: 'second-password' }) });
    assert.equal(recovered.status, 200);
    const recoveredBody = await recovered.json();
    assert.match(recoveredBody.recoveryCode, /^alrc_/);
    assert.notEqual(recoveredBody.recoveryCode, setBody.recoveryCode);
    assert.equal((await fetch(`${server.url}/api/auth/login`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Password Owner', password: 'first-password' }) })).status, 401);
    assert.equal((await fetch(`${server.url}/api/auth/login`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Password Owner', password: 'second-password' }) })).status, 200);
    const reuse = await fetch(`${server.url}/api/auth/recover`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Password Owner', recoveryCode: setBody.recoveryCode, newPassword: 'third-password' }) });
    assert.equal(reuse.status, 401);
    assert.equal((await reuse.json()).error.code, 'RECOVERY_INVALID');
  } finally {
    await server.close().catch(() => {});
    try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* temp */ }
  }
});

test('Hub only trusts X-Forwarded-For rate-limit keys when trustProxy is explicitly enabled', async () => {
  for (const trustProxy of [false, true]) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `agentlink-trust-proxy-${trustProxy}-`));
    const server = await createHubServer({ dataDir, host: '127.0.0.1', port: 0, quiet: true, apiLimitPerMinute: 1, trustProxy });
    const request = (address) => fetch(`${server.url}/api/projects`, { headers: { [PROTOCOL_HEADER]: String(PROTOCOL_VERSION), 'x-forwarded-for': address } });
    try {
      const first = await request('198.51.100.1');
      const second = await request('198.51.100.2');
      assert.equal(first.status, 401);
      assert.equal(second.status, trustProxy ? 401 : 429, `trustProxy=${trustProxy} should ${trustProxy ? 'isolate' : 'ignore'} the forwarded address`);
    } finally {
      await server.close().catch(() => {});
      try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* temp */ }
    }
  }
});

test('Hub audit.log records request metadata and never request bodies or bearer tokens', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-audit-log-'));
  const server = await createHubServer({ dataDir, host: '127.0.0.1', port: 0, quiet: true });
  const base = { 'content-type': 'application/json', [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) };
  try {
    const register = await (await fetch(`${server.url}/api/users/register`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Audit Owner' }) })).json();
    assert.equal((await fetch(`${server.url}/api/projects`, { headers: { ...base, authorization: `Bearer ${register.token}` } })).status, 200);
    await new Promise((resolve) => setTimeout(resolve, 80));
    const text = fs.readFileSync(path.join(dataDir, 'audit.log'), 'utf8');
    const lines = text.trim().split(/\r?\n/).map((line) => JSON.parse(line));
    const registered = lines.find((line) => line.path === '/api/users/register' && line.status === 200);
    const projects = lines.find((line) => line.path === '/api/projects' && line.status === 200);
    assert.ok(registered && registered.method === 'POST' && registered.ip);
    assert.equal(projects.userId, register.user.id);
    assert.equal(typeof projects.durationMs, 'number');
    assert.equal(text.includes(register.token), false, 'bearer tokens must never enter the audit file');
    assert.equal(text.includes('Audit Owner'), false, 'request bodies must not be logged');
  } finally {
    await server.close().catch(() => {});
    try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* temp */ }
  }
});

test('rate-limit buckets expire and prune stale keys without affecting a fresh window', () => {
  const buckets = new Map();
  assert.equal(consumeRateLimit(buckets, 'client', 1, 1000, 1000).allowed, true);
  assert.equal(consumeRateLimit(buckets, 'client', 1, 1000, 1500).allowed, false);
  for (let i = 0; i < 300; i += 1) buckets.set(`stale:${i}`, { count: 1, resetAt: 1000 });
  assert.equal(pruneExpiredBuckets(buckets, 2001), 301);
  assert.equal(buckets.size, 0);
  assert.equal(consumeRateLimit(buckets, 'client', 1, 1000, 3000).allowed, true, 'a new window should be allowed after expiry');
});

test('failed password logins temporarily lock the account, then recover after the lock window', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-login-lock-'));
  const server = await createHubServer({ dataDir, host: '127.0.0.1', port: 0, quiet: true, loginFailureLimit: 2, loginLockSeconds: 1, loginWindowSeconds: 30 });
  const base = { 'content-type': 'application/json', [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) };
  try {
    const owner = await (await fetch(`${server.url}/api/users/register`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Locked Owner' }) })).json();
    assert.equal((await fetch(`${server.url}/api/auth/password`, { method: 'POST', headers: { ...base, authorization: `Bearer ${owner.token}` }, body: JSON.stringify({ newPassword: 'correct-password' }) })).status, 200);
    for (let i = 0; i < 2; i += 1) {
      const wrong = await fetch(`${server.url}/api/auth/login`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Locked Owner', password: 'wrong-password' }) });
      assert.equal(wrong.status, 401);
    }
    const locked = await fetch(`${server.url}/api/auth/login`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Locked Owner', password: 'correct-password' }) });
    assert.equal(locked.status, 429);
    assert.equal((await locked.json()).error.code, 'ACCOUNT_TEMPORARILY_LOCKED');
    assert.ok(Number(locked.headers.get('retry-after')) >= 1);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const login = await fetch(`${server.url}/api/auth/login`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Locked Owner', password: 'correct-password' }) });
    assert.equal(login.status, 200);
    // One new wrong attempt should not immediately relock; a success resets the streak.
    assert.equal((await fetch(`${server.url}/api/auth/login`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Locked Owner', password: 'wrong-password' }) })).status, 401);
    assert.equal((await fetch(`${server.url}/api/auth/login`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Locked Owner', password: 'correct-password' }) })).status, 200);
  } finally {
    await server.close().catch(() => {});
    try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* temp */ }
  }
});

test('authenticated API calls have a separate per-user rate budget', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-user-rate-'));
  const server = await createHubServer({ dataDir, host: '127.0.0.1', port: 0, quiet: true, apiLimitPerMinute: 1000, userLimitPerMinute: 2 });
  const base = { 'content-type': 'application/json', [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) };
  try {
    const owner = await (await fetch(`${server.url}/api/users/register`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Quota Owner' }) })).json();
    const auth = { ...base, authorization: `Bearer ${owner.token}` };
    assert.equal((await fetch(`${server.url}/api/projects`, { headers: auth })).status, 200);
    assert.equal((await fetch(`${server.url}/api/projects`, { headers: auth })).status, 200);
    const limited = await fetch(`${server.url}/api/projects`, { headers: auth });
    assert.equal(limited.status, 429);
    const body = await limited.json();
    assert.equal(body.error.code, 'RATE_LIMITED');
    assert.equal(body.error.details.limitPerMinute, 2);
    assert.ok(Number(limited.headers.get('retry-after')) >= 1);
  } finally {
    await server.close().catch(() => {});
    try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* temp */ }
  }
});

test('Hub is invite-only after the first user; a valid invite creates and joins an account atomically', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-invite-only-'));
  const server = await createHubServer({ dataDir, host: '127.0.0.1', port: 0, quiet: true });
  const base = { 'content-type': 'application/json', [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) };
  try {
    const founderRes = await fetch(`${server.url}/api/users/register`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Founder' }) });
    assert.equal(founderRes.status, 200);
    const founder = await founderRes.json();
    const stranger = await fetch(`${server.url}/api/users/register`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Stranger' }) });
    assert.equal(stranger.status, 403);
    assert.equal((await stranger.json()).error.code, 'REGISTRATION_REQUIRES_INVITE');

    const projectRes = await fetch(`${server.url}/api/projects`, { method: 'POST', headers: { ...base, authorization: `Bearer ${founder.token}` }, body: JSON.stringify({ name: 'Invite Only Project' }) });
    assert.equal(projectRes.status, 200);
    const projectId = (await projectRes.json()).project.id;
    const inviteRes = await fetch(`${server.url}/api/projects/${projectId}/members`, { method: 'POST', headers: { ...base, authorization: `Bearer ${founder.token}` }, body: JSON.stringify({ name: 'Invited Member' }) });
    assert.equal(inviteRes.status, 200);
    const inviteCode = (await inviteRes.json()).invite.inviteCode;

    const registerRes = await fetch(`${server.url}/api/users/register`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Invited Member', inviteCode }) });
    assert.equal(registerRes.status, 200);
    const registered = await registerRes.json();
    assert.equal(registered.joinedProjectId, projectId);
    assert.match(registered.token, /^alt_/);
    const viewRes = await fetch(`${server.url}/api/projects/${projectId}`, { headers: { [PROTOCOL_HEADER]: String(PROTOCOL_VERSION), authorization: `Bearer ${registered.token}` } });
    assert.equal(viewRes.status, 200);
    assert.equal((await viewRes.json()).project.viewerRole, 'member');

    const reuse = await fetch(`${server.url}/api/users/register`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Another Stranger', inviteCode }) });
    assert.equal(reuse.status, 403, 'an accepted invite must not register another account');
    assert.equal((await reuse.json()).error.code, 'REGISTRATION_REQUIRES_INVITE');
    assert.equal(Object.keys(server.hub.state.users).length, 2);
  } finally {
    await server.close().catch(() => {});
    try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* temp */ }
  }
});

test('Hub restores the previous known-good state when state.json is damaged', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-security-backup-'));
  try {
    const first = new Hub({ dataDir });
    first.createUser('first');
    first.createUser('second');
    assert.ok(fs.existsSync(path.join(dataDir, 'state.json.bak')), 'a previous state snapshot should exist');
    fs.writeFileSync(path.join(dataDir, 'state.json'), '{ damaged', 'utf8');
    const restored = new Hub({ dataDir });
    const names = Object.values(restored.state.users).map((u) => u.name).sort();
    assert.deepEqual(names, ['first'], 'the backup is one mutation behind the damaged primary');
    assert.doesNotThrow(() => JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8')), 'recovered state should be written back as valid JSON');
  } finally {
    try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* temp */ }
  }
});

test('login failure guard expires stale non-locked streaks and prunes bounded memory', () => {
  const guard = createLoginFailureGuard({ failureLimit: 3, windowMs: 10_000, lockMs: 5_000 });
  assert.equal(guard.fail('alice', 1000).locked, false);
  assert.equal(guard.fail('alice', 2000).locked, false);
  // After windowMs elapses without locking, a new failure must start a fresh count=1 instead of locking.
  const afterWindow = guard.fail('alice', 15_000);
  assert.equal(afterWindow.count, 1);
  assert.equal(afterWindow.locked, false);

  for (let i = 0; i < 300; i += 1) guard.fail(`ephemeral-${i}`, 1000);
  guard.fail('trigger-prune', 20_000);
  assert.ok(guard.size <= 5, `stale failure entries must be pruned (got size=${guard.size})`);
});

test('scope & path guards block .gitmodules, .gitattributes, shortnames, NTFS streams, and trailing dots', () => {
  for (const unsafeScope of [
    '.gitmodules',
    '.gitattributes',
    'sub/.git/hooks/post-checkout',
    'GIT~1/config',
    'AGENTL~1/state.json',
    'agentlink.json.',
    'src/file:stream',
    'src/bad\x07name.js',
  ]) {
    assert.throws(() => normalizeScope(unsafeScope), (err) => err.code === 'INVALID_MANIFEST', `must reject scope: ${unsafeScope}`);
  }
  assert.ok(isUnsafeRepoPath('docs\\..\\src\\x.js'));
  assert.ok(isUnsafeRepoPath('.gitmodules'));
  assert.ok(isUnsafeRepoPath('.gitattributes'));
  assert.ok(isUnsafeRepoPath('docs/.git/config'));
  assert.ok(isUnsafeRepoPath('docs/GIT~1/config'));
  assert.ok(isUnsafeRepoPath('docs/file:ads'));
  assert.equal(isUnsafeRepoPath('docs/guide.md'), null);
});

test('multi-user collaboration: per-member push namespaces prevent branch sabotage, viewer push is 403, duplicate invite is 409, and revision conflicts return 409', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-multiuser-sec-'));
  const server = await createHubServer({ dataDir: path.join(root, 'hub'), host: '127.0.0.1', port: 0, quiet: true });
  const base = { 'content-type': 'application/json', [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) };
  const auth = (t) => ({ ...base, authorization: `Bearer ${t}` });
  const localGit = new LocalGit(path.join(root, 'git-helper'));
  const gitPushWithToken = (cwd, url, refspec, token, allowFailure = false) => localGit.run(
    cwd,
    ['push', url, refspec],
    { token, allowFailure, timeoutMs: 30_000 },
  );
  const gitCloneWithToken = (cwd, url, dest, token) => localGit.run(
    cwd,
    ['clone', '--branch', 'agentlink/integration', url, dest],
    { token, timeoutMs: 30_000 },
  );
  try {
    const owner = await (await fetch(`${server.url}/api/users/register`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Owner' }) })).json();
    const prj = (await (await fetch(`${server.url}/api/projects`, { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ name: 'MultiUser Sec' }) })).json()).project;

    // Seed initial repo
    const seed = path.join(root, 'seed');
    fs.mkdirSync(path.join(seed, 'docs'), { recursive: true });
    fs.mkdirSync(path.join(seed, 'src'), { recursive: true });
    fs.writeFileSync(path.join(seed, 'docs', 'a.md'), '# A\n');
    fs.writeFileSync(path.join(seed, 'src', 'b.js'), 'export const b = 1;\n');
    runGit(seed, ['init', '-b', 'main']);
    runGit(seed, ['-c', 'user.name=Owner', '-c', 'user.email=o@local', '-c', 'commit.gpgsign=false', 'add', '-A']);
    runGit(seed, ['-c', 'user.name=Owner', '-c', 'user.email=o@local', '-c', 'commit.gpgsign=false', 'commit', '-m', 'init']);

    // Invite Alice (member), Mallory (member), and Bob (viewer) BEFORE activation to test uploading RBAC too
    const invAlice = (await (await fetch(`${server.url}/api/projects/${prj.id}/members`, { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ name: 'Alice', role: 'member' }) })).json()).invite;
    const invMallory = (await (await fetch(`${server.url}/api/projects/${prj.id}/members`, { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ name: 'Mallory', role: 'member' }) })).json()).invite;
    const invViewer = (await (await fetch(`${server.url}/api/projects/${prj.id}/members`, { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ name: 'ViewerBob', role: 'viewer' }) })).json()).invite;
    const invExtra = (await (await fetch(`${server.url}/api/projects/${prj.id}/members`, { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ name: 'ExtraSlot', role: 'member' }) })).json()).invite;

    const alice = await (await fetch(`${server.url}/api/users/register`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Alice', inviteCode: invAlice.inviteCode }) })).json();
    const mallory = await (await fetch(`${server.url}/api/users/register`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'Mallory', inviteCode: invMallory.inviteCode }) })).json();
    const viewer = await (await fetch(`${server.url}/api/users/register`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'ViewerBob', inviteCode: invViewer.inviteCode }) })).json();

    // 1. Duplicate invite backdoor blocked: Viewer cannot accept another invite into the same project
    const dupRes = await fetch(`${server.url}/api/invites/accept`, { method: 'POST', headers: auth(viewer.token), body: JSON.stringify({ code: invExtra.inviteCode }) });
    assert.equal(dupRes.status, 409);
    assert.equal((await dupRes.json()).error.code, 'ALREADY_PROJECT_MEMBER');

    // 2. Non-admin member cannot push initial repo during 'uploading' state
    const unauthUpload = await gitPushWithToken(seed, `${server.url}${prj.gitPath}`, 'HEAD:refs/heads/main', alice.token, true);
    assert.notEqual(unauthUpload.status, 0, 'regular member must not push initial truth repo');

    // Owner uploads & activates
    await gitPushWithToken(seed, `${server.url}${prj.gitPath}`, 'HEAD:refs/heads/main', owner.token);
    await gitPushWithToken(seed, `${server.url}${prj.gitPath}`, 'HEAD:refs/heads/agentlink/integration', owner.token);
    assert.equal((await fetch(`${server.url}/api/projects/${prj.id}/activate`, { method: 'POST', headers: auth(owner.token), body: '{}' })).status, 200);

    // 3. Optimistic concurrency control on package mutations
    const createdPkgRes = await fetch(`${server.url}/api/projects/${prj.id}/packages`, {
      method: 'POST', headers: auth(owner.token),
      body: JSON.stringify({ title: 'Docs Pkg', write: ['docs/'] }),
    });
    assert.equal(createdPkgRes.status, 200);
    const viewAfterCreate = (await createdPkgRes.json()).project;
    const docsPkg = viewAfterCreate.packages[0];
    const stalePatch = await fetch(`${server.url}/api/projects/${prj.id}/packages/${docsPkg.id}`, {
      method: 'PATCH', headers: auth(owner.token),
      body: JSON.stringify({ title: 'Stale Edit', expectedRevision: viewAfterCreate.revision - 1 }),
    });
    assert.equal(stalePatch.status, 409);
    assert.equal((await stalePatch.json()).error.code, 'REVISION_CONFLICT');

    // 4. Viewer cannot push to /push/<project>.git
    const viewerPush = await gitPushWithToken(seed, `${server.url}${prj.pushPath}`, 'HEAD:refs/heads/agentlink/viewer-attempt', viewer.token, true);
    assert.notEqual(viewerPush.status, 0, 'viewer role must be forbidden from git-receive-pack on /push/');

    // 5. Per-member push namespace isolation: Mallory cannot clobber Alice's leased branch
    const claimRes = await (await fetch(`${server.url}/api/projects/${prj.id}/packages/${docsPkg.id}/claim`, {
      method: 'POST', headers: auth(alice.token), body: '{}',
    })).json();
    const lease = claimRes.lease;

    const aliceWt = path.join(root, 'alice-wt');
    await gitCloneWithToken(root, `${server.url}${prj.gitPath}`, aliceWt, alice.token);
    runGit(aliceWt, ['switch', '-c', lease.branch, lease.baseCommit]);
    fs.writeFileSync(path.join(aliceWt, 'docs', 'a.md'), '# Alice legitimate change\n');
    runGit(aliceWt, ['-c', 'user.name=Alice', '-c', 'user.email=a@local', '-c', 'commit.gpgsign=false', 'commit', '-am', 'alice work']);
    const aliceCommit = runGit(aliceWt, ['rev-parse', 'HEAD']).stdout.trim();
    await gitPushWithToken(aliceWt, `${server.url}${prj.pushPath}`, `HEAD:refs/heads/${lease.branch}`, alice.token);

    // Mallory pushes a conflicting commit to the EXACT SAME branch name on /push/
    const malloryWt = path.join(root, 'mallory-wt');
    await gitCloneWithToken(root, `${server.url}${prj.gitPath}`, malloryWt, mallory.token);
    runGit(malloryWt, ['switch', '-c', lease.branch, lease.baseCommit]);
    fs.writeFileSync(path.join(malloryWt, 'docs', 'a.md'), '# Mallory sabotage\n');
    runGit(malloryWt, ['-c', 'user.name=Mallory', '-c', 'user.email=m@local', '-c', 'commit.gpgsign=false', 'commit', '-am', 'sabotage']);
    await gitPushWithToken(malloryWt, `${server.url}${prj.pushPath}`, `HEAD:refs/heads/${lease.branch}`, mallory.token);

    // Alice's submit still succeeds with Alice's exact commit!
    const submitRes = await fetch(`${server.url}/api/projects/${prj.id}/packages/${docsPkg.id}/submit`, {
      method: 'POST', headers: auth(alice.token),
      body: JSON.stringify({ token: lease.token, commit: aliceCommit, message: 'Alice clean submit' }),
    });
    assert.equal(submitRes.status, 200, 'Mallory push must not clobber Alice namespaced push branch');

    // 6. Symlink (mode 120000) inside allowed write scope is rejected by Hub submit gate
    const pkg2 = (await (await fetch(`${server.url}/api/projects/${prj.id}/packages`, {
      method: 'POST', headers: auth(owner.token),
      body: JSON.stringify({ title: 'Src Pkg', write: ['src/'] }),
    })).json()).project.packages.find((p) => p.title === 'Src Pkg');
    const lease2 = (await (await fetch(`${server.url}/api/projects/${prj.id}/packages/${pkg2.id}/claim`, {
      method: 'POST', headers: auth(mallory.token), body: '{}',
    })).json()).lease;
    runGit(malloryWt, ['switch', '-c', lease2.branch, lease2.baseCommit]);
    // Create blob pointing outside src/ and stage as mode 120000 symlink
    const tmpTarget = path.join(root, 'symlink-target.txt');
    fs.writeFileSync(tmpTarget, '../agentlink.json');
    const blobSha = runGit(malloryWt, ['hash-object', '-w', tmpTarget]).stdout.trim();
    runGit(malloryWt, ['update-index', '--add', '--cacheinfo', `120000,${blobSha},src/escape-link`]);
    runGit(malloryWt, ['-c', 'user.name=Mallory', '-c', 'user.email=m@local', '-c', 'commit.gpgsign=false', 'commit', '-m', 'add symlink']);
    const symlinkCommit = runGit(malloryWt, ['rev-parse', 'HEAD']).stdout.trim();
    await gitPushWithToken(malloryWt, `${server.url}${prj.pushPath}`, `HEAD:refs/heads/${lease2.branch}`, mallory.token);

    const badSubmit = await fetch(`${server.url}/api/projects/${prj.id}/packages/${pkg2.id}/submit`, {
      method: 'POST', headers: auth(mallory.token),
      body: JSON.stringify({ token: lease2.token, commit: symlinkCommit, message: 'symlink escape' }),
    });
    assert.equal(badSubmit.status, 422);
    assert.equal((await badSubmit.json()).error.code, 'UNSAFE_GIT_ENTRY');
  } finally {
    await server.close().catch(() => {});
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* temp */ }
  }
});

test('Studio local server enforces CSP, cross-site Sec-Fetch-Site block, UNC path block, and zero-trust Hub workspace bounds', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-studio-sec-'));
  let studio;
  try {
    studio = await createStudioWebServer({ dataDir: path.join(root, 'studio'), port: 0, autoHub: false, quiet: true });

    // 1. HTML carries strict CSP & security headers
    const htmlRes = await fetch(`${studio.url}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get('content-security-policy') || '', /script-src 'self'/);
    assert.equal(htmlRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');

    // 2. Browser cross-site request (even GET /api/studio/info without Origin header) blocked via Sec-Fetch-Site
    const crossSiteGet = await fetch(`${studio.url}/api/studio/info`, { headers: { 'sec-fetch-site': 'cross-site' } });
    assert.equal(crossSiteGet.status, 403);

    // 3. Tauri WebView origin remains allowed
    const tauriReq = await fetch(`${studio.url}/api/studio/info`, {
      headers: { origin: 'http://tauri.localhost', 'sec-fetch-site': 'cross-site' },
    });
    assert.equal(tauriReq.status, 200);

    // 4. Windows UNC path rejected on show-path & LocalGit.previewFolder (prevents SMB/NTLM hash leak)
    if (process.platform === 'win32') {
      const showUnc = await fetch(`${studio.url}/api/studio/show-path`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: '\\\\198.51.100.99\\share\\proj' }),
      });
      assert.equal((await showUnc.json()).ok, false);
      await assert.rejects(
        () => studio.service.localGit.previewFolder('\\\\198.51.100.99\\share\\proj'),
        (err) => err.code === 'UNSAFE_FOLDER_PATH',
      );
    }

    // 5. Malicious Hub traversal / option injection rejected before touching filesystem or git
    const localGit = new LocalGit(path.join(root, 'lg'));
    await assert.rejects(
      () => localGit.createTaskWorkspace({
        projectId: '../../escape', packageId: 'pkg1', generation: 1,
        gitUrl: 'http://127.0.0.1:9/git/p.git', pushUrl: 'http://127.0.0.1:9/push/p.git',
        baseCommit: 'a'.repeat(40), branch: 'agentlink/pkg1-g1', memberName: 'A', memberId: 'a', token: 't',
      }),
      (err) => err.code === 'INVALID_PROJECT_ID',
    );
    await assert.rejects(
      () => localGit.createTaskWorkspace({
        projectId: 'p_123', packageId: 'pkg1', generation: 1,
        gitUrl: 'http://127.0.0.1:9/git/p.git', pushUrl: 'http://127.0.0.1:9/push/p.git',
        baseCommit: 'a'.repeat(40), branch: '--upload-pack=evil', memberName: 'A', memberId: 'a', token: 't',
      }),
      (err) => err.code === 'INVALID_BRANCH',
    );

    // 6. Static check: Tauri default capability does not expose shell:allow-spawn/execute to WebView, and app.js escapes occupiedBy.title
    const tauriCap = JSON.parse(fs.readFileSync(path.resolve('src-tauri/capabilities/default.json'), 'utf8'));
    const flatPerms = JSON.stringify(tauriCap.permissions);
    assert.equal(/shell:allow-spawn|shell:allow-execute/.test(flatPerms), false, 'WebView must not have raw sidecar spawn capability');
    const appJs = fs.readFileSync(path.resolve('studio/renderer/app.js'), 'utf8');
    assert.equal(appJs.includes('已被 #${occupiedBy.id}（${occupiedBy.title}）占用"`'), false, 'occupiedBy.title must be HTML-escaped');
  } finally {
    if (studio) await studio.close().catch(() => {});
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* temp */ }
  }
});

test('small-studio 5-worker online limit: caps concurrent workers at 5, deduplicates tokens, avoids owner/reviewer lockout, and revokes seats on kick/demote/logout/leave', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-5worker-sec-'));
  const server = await createHubServer({ dataDir: path.join(root, 'hub'), host: '127.0.0.1', port: 0, quiet: true });
  const localGit = new LocalGit(path.join(root, 'git-helper'));
  const base = { 'content-type': 'application/json', [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) };
  const auth = (t) => ({ ...base, authorization: `Bearer ${t}` });
  try {
    const owner = await (await fetch(`${server.url}/api/users/register`, { method: 'POST', headers: base, body: JSON.stringify({ name: 'StudioOwner' }) })).json();

    // Reject invalid maxOnlineWorkers outside 1..5
    for (const badCap of [0, -1, 6, 99, 2.5]) {
      const badRes = await fetch(`${server.url}/api/projects`, {
        method: 'POST', headers: auth(owner.token),
        body: JSON.stringify({ name: 'Bad Cap', maxOnlineWorkers: badCap }),
      });
      assert.equal(badRes.status, 400, `maxOnlineWorkers=${badCap} must be rejected`);
      assert.equal((await badRes.json()).error.code, 'INVALID_SETTING');
    }

    const prj = (await (await fetch(`${server.url}/api/projects`, {
      method: 'POST', headers: auth(owner.token),
      body: JSON.stringify({ name: 'Small Studio 5' }),
    })).json()).project;
    assert.equal(prj.maxOnlineWorkers, 5);
    assert.equal(prj.onlineWorkers.limit, 5);
    assert.equal(prj.onlineWorkers.count, 0);

    // Seed & activate repo with 6 disjoint work packages
    const seed = path.join(root, 'seed');
    fs.mkdirSync(seed, { recursive: true });
    for (let i = 1; i <= 6; i += 1) fs.writeFileSync(path.join(seed, `task${i}.txt`), `init ${i}\n`);
    runGit(seed, ['init', '-b', 'main']);
    runGit(seed, ['-c', 'user.name=Owner', '-c', 'user.email=o@local', '-c', 'commit.gpgsign=false', 'add', '-A']);
    runGit(seed, ['-c', 'user.name=Owner', '-c', 'user.email=o@local', '-c', 'commit.gpgsign=false', 'commit', '-m', 'init']);
    await localGit.run(seed, ['push', `${server.url}${prj.gitPath}`, 'HEAD:refs/heads/main'], { token: owner.token });
    await localGit.run(seed, ['push', `${server.url}${prj.gitPath}`, 'HEAD:refs/heads/agentlink/integration'], { token: owner.token });
    assert.equal((await fetch(`${server.url}/api/projects/${prj.id}/activate`, { method: 'POST', headers: auth(owner.token), body: '{}' })).status, 200);

    const pkgIds = [];
    for (let i = 1; i <= 6; i += 1) {
      const r = await (await fetch(`${server.url}/api/projects/${prj.id}/packages`, {
        method: 'POST', headers: auth(owner.token),
        body: JSON.stringify({ title: `Task ${i}`, write: [`task${i}.txt`] }),
      })).json();
      pkgIds.push(r.project.packages.find((p) => p.title === `Task ${i}`).id);
    }

    // Invite 6 contributors + 1 reviewer + 1 viewer (total roster > 5 allowed)
    const inviteAndJoin = async (name, role) => {
      const inv = (await (await fetch(`${server.url}/api/projects/${prj.id}/members`, {
        method: 'POST', headers: auth(owner.token),
        body: JSON.stringify({ name, role }),
      })).json()).invite;
      const u = await (await fetch(`${server.url}/api/users/register`, {
        method: 'POST', headers: base,
        body: JSON.stringify({ name, inviteCode: inv.inviteCode }),
      })).json();
      return { ...u, memberId: inv.id };
    };
    const workers = [];
    for (let i = 1; i <= 6; i += 1) workers.push(await inviteAndJoin(`Worker${i}`, 'member'));
    const reviewer = await inviteAndJoin('LeadReviewer', 'reviewer');
    const viewer = await inviteAndJoin('Observer', 'viewer');

    // Non-claim roles (viewer, reviewer) never consume worker seats
    for (const nonWorker of [viewer, reviewer]) {
      const pres = await (await fetch(`${server.url}/api/projects/${prj.id}/presence`, {
        method: 'POST', headers: auth(nonWorker.token), body: JSON.stringify({ memberId: workers[0].memberId }),
      })).json();
      assert.equal(pres.ok, true);
      assert.equal(pres.seatAllocated, false);
      assert.equal(pres.onlineWorkers.count, 0);
    }

    // Multi-window deduplication + spoofed body ignored: Worker1 heartbeats 3 times -> still 1 seat
    for (let k = 0; k < 3; k += 1) {
      const pres = await (await fetch(`${server.url}/api/projects/${prj.id}/presence`, {
        method: 'POST', headers: auth(workers[0].token),
        body: JSON.stringify({ memberId: 'spoofed-other-member' }),
      })).json();
      assert.equal(pres.seatAllocated, true);
      assert.equal(pres.onlineWorkers.count, 1);
      assert.deepEqual(pres.onlineWorkers.memberIds, [workers[0].memberId]);
    }

    // Workers 2..5 come online -> 5/5 seats occupied
    for (let i = 1; i < 5; i += 1) {
      const res = await fetch(`${server.url}/api/projects/${prj.id}/presence`, {
        method: 'POST', headers: auth(workers[i].token), body: '{}',
      });
      assert.equal(res.status, 200);
      assert.equal((await res.json()).onlineWorkers.count, i + 1);
    }

    // 6th contributor blocked on BOTH presence AND direct claimPackage API
    const sixthPresence = await fetch(`${server.url}/api/projects/${prj.id}/presence`, {
      method: 'POST', headers: auth(workers[5].token), body: '{}',
    });
    assert.equal(sixthPresence.status, 409);
    assert.equal((await sixthPresence.json()).error.code, 'PROJECT_ONLINE_LIMIT_REACHED');

    const sixthClaim = await fetch(`${server.url}/api/projects/${prj.id}/packages/${pkgIds[5]}/claim`, {
      method: 'POST', headers: auth(workers[5].token), body: '{}',
    });
    assert.equal(sixthClaim.status, 409);
    assert.equal((await sixthClaim.json()).error.code, 'PROJECT_ONLINE_LIMIT_REACHED');

    // Anti-Lockout: while 5/5 worker seats are full, Owner & Reviewer can still view board, integrate, and remove a squatting member
    assert.equal((await fetch(`${server.url}/api/projects/${prj.id}`, { headers: auth(owner.token) })).status, 200);
    assert.equal((await fetch(`${server.url}/api/projects/${prj.id}`, { headers: auth(reviewer.token) })).status, 200);

    // Worker1 claims, edits, pushes, submits pkgIds[0]; Reviewer integrates while 5 seats are full!
    const w1Lease = (await (await fetch(`${server.url}/api/projects/${prj.id}/packages/${pkgIds[0]}/claim`, {
      method: 'POST', headers: auth(workers[0].token), body: '{}',
    })).json()).lease;
    const w1Dir = path.join(root, 'w1-wt');
    await localGit.run(root, ['clone', '--branch', 'agentlink/integration', `${server.url}${prj.gitPath}`, w1Dir], { token: workers[0].token });
    runGit(w1Dir, ['switch', '-c', w1Lease.branch, w1Lease.baseCommit]);
    fs.writeFileSync(path.join(w1Dir, 'task1.txt'), 'worker1 done\n');
    runGit(w1Dir, ['-c', 'user.name=W1', '-c', 'user.email=w1@local', '-c', 'commit.gpgsign=false', 'commit', '-am', 'w1']);
    const w1Sha = runGit(w1Dir, ['rev-parse', 'HEAD']).stdout.trim();
    await localGit.run(w1Dir, ['push', `${server.url}${prj.pushPath}`, `HEAD:refs/heads/${w1Lease.branch}`], { token: workers[0].token });
    assert.equal((await fetch(`${server.url}/api/projects/${prj.id}/packages/${pkgIds[0]}/submit`, {
      method: 'POST', headers: auth(workers[0].token),
      body: JSON.stringify({ token: w1Lease.token, commit: w1Sha }),
    })).status, 200);
    const integratedRes = await fetch(`${server.url}/api/projects/${prj.id}/packages/${pkgIds[0]}/integrate`, {
      method: 'POST', headers: auth(reviewer.token), body: '{}',
    });
    assert.equal(integratedRes.status, 200, 'reviewer must be able to integrate even when 5 worker seats are full');

    // Immediate revocation 1: Owner kicks Worker5 -> seat frees immediately -> Worker6 can claim!
    const kickRes = await fetch(`${server.url}/api/projects/${prj.id}/members/${workers[4].memberId}`, {
      method: 'DELETE', headers: auth(owner.token),
    });
    assert.equal(kickRes.status, 200);
    assert.equal((await kickRes.json()).project.onlineWorkers.count, 4);

    const w6Claim = await fetch(`${server.url}/api/projects/${prj.id}/packages/${pkgIds[5]}/claim`, {
      method: 'POST', headers: auth(workers[5].token), body: '{}',
    });
    assert.equal(w6Claim.status, 200, 'Worker6 should claim once Worker5 seat was revoked');

    // Immediate revocation 2: Demote Worker4 to viewer -> seat frees immediately
    const demoteRes = await fetch(`${server.url}/api/projects/${prj.id}/members/${workers[3].memberId}`, {
      method: 'PATCH', headers: auth(owner.token), body: JSON.stringify({ role: 'viewer' }),
    });
    assert.equal(demoteRes.status, 200);
    assert.equal((await demoteRes.json()).project.onlineWorkers.count, 4);

    // Immediate revocation 3: Worker3 logs out -> seat frees immediately
    assert.equal((await fetch(`${server.url}/api/auth/logout`, { method: 'POST', headers: auth(workers[2].token), body: '{}' })).status, 200);
    const afterLogout = (await (await fetch(`${server.url}/api/projects/${prj.id}`, { headers: auth(owner.token) })).json()).project;
    assert.equal(afterLogout.onlineWorkers.count, 3);

    // Immediate revocation 4: Worker2 calls DELETE /presence -> seat frees immediately; Worker6 (holding active lease!) stays counted
    const delW2 = await (await fetch(`${server.url}/api/projects/${prj.id}/presence`, {
      method: 'DELETE', headers: auth(workers[1].token),
    })).json();
    assert.equal(delW2.released, true);
    assert.equal(delW2.onlineWorkers.count, 2);

    const delW6WhileLeased = await (await fetch(`${server.url}/api/projects/${prj.id}/presence`, {
      method: 'DELETE', headers: auth(workers[5].token),
    })).json();
    assert.equal(delW6WhileLeased.released, false, 'active lease holder continues occupying their worker seat');
    assert.equal(delW6WhileLeased.onlineWorkers.count, 2);

    // Automatic 75s TTL expiry: expire Worker1's idle presence and verify seat drops from 2 -> 1 (only leased Worker6 remains)
    server.hub.state.projects[prj.id].presence[workers[0].memberId].expiresAt = new Date(Date.now() - 1000).toISOString();
    const afterTtl = (await (await fetch(`${server.url}/api/projects/${prj.id}`, { headers: auth(owner.token) })).json()).project;
    assert.equal(afterTtl.onlineWorkers.count, 1);
    assert.deepEqual(afterTtl.onlineWorkers.memberIds, [workers[5].memberId]);
  } finally {
    await server.close().catch(() => {});
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* temp */ }
  }
});
