import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHubServer } from '../hub/server.mjs';
import { PROTOCOL_HEADER, PROTOCOL_VERSION } from '../src/protocol.mjs';
import { resolveAutoQuotas, checkFreeDiskSpace } from '../hub/quotas.mjs';

const GiB = 1024 ** 3;

function baseHeaders(token) {
  return {
    'content-type': 'application/json',
    [PROTOCOL_HEADER]: String(PROTOCOL_VERSION),
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

test('resolveAutoQuotas selects small, standard (2C2G/40GB), and large tiers from hardware and honors overrides', () => {
  const small = resolveAutoQuotas({ totalDiskBytes: 20 * GiB, totalMemoryBytes: 2 * GiB, env: {} });
  assert.equal(small.tier, 'small');
  assert.equal(small.maxProjectsPerUser, 2);
  assert.equal(small.maxTotalProjects, 20);
  assert.equal(small.maxTotalUsers, 200);
  assert.equal(small.maxGitBodyMb, 30);
  assert.equal(small.minFreeDiskMb, 2048);
  assert.equal(small.registerLimitPerMinute, 6);
  assert.equal(small.registerLimitPerDay, 15);
  assert.equal(small.backupRetentionDays, 5);

  const standard = resolveAutoQuotas({ totalDiskBytes: 40 * GiB, totalMemoryBytes: 2 * GiB, env: {} });
  assert.equal(standard.tier, 'standard');
  assert.equal(standard.maxProjectsPerUser, 3);
  assert.equal(standard.maxTotalProjects, 40);
  assert.equal(standard.maxTotalUsers, 300);
  assert.equal(standard.maxGitBodyMb, 50);
  assert.equal(standard.minFreeDiskMb, 3072);
  assert.equal(standard.registerLimitPerMinute, 10);
  assert.equal(standard.registerLimitPerDay, 25);
  assert.equal(standard.projectCreateLimitPerHour, 5);
  assert.equal(standard.backupRetentionDays, 7);

  // Even a 60GB disk with only 2GB RAM stays on standard tier (RAM-bound)
  const ramBound = resolveAutoQuotas({ totalDiskBytes: 80 * GiB, totalMemoryBytes: 2 * GiB, env: {} });
  assert.equal(ramBound.tier, 'standard');

  const large = resolveAutoQuotas({ totalDiskBytes: 80 * GiB, totalMemoryBytes: 4 * GiB, env: {} });
  assert.equal(large.tier, 'large');
  assert.equal(large.maxProjectsPerUser, 5);
  assert.equal(large.maxTotalProjects, 80);
  assert.equal(large.maxTotalUsers, 500);
  assert.equal(large.maxGitBodyMb, 80);
  assert.equal(large.minFreeDiskMb, 5120);

  // Env and programmatic overrides take precedence, and 0 disables a cap
  const overridden = resolveAutoQuotas({
    totalDiskBytes: 40 * GiB,
    totalMemoryBytes: 2 * GiB,
    env: {
      AGENTLINK_HUB_MAX_PROJECTS_PER_USER: '7',
      AGENTLINK_HUB_MAX_TOTAL_PROJECTS: '0',
      AGENTLINK_HUB_MAX_GIT_BODY_MB: '64',
    },
    overrides: { maxTotalUsers: 120 },
  });
  assert.equal(overridden.maxProjectsPerUser, 7);
  assert.equal(overridden.maxTotalProjects, 0);
  assert.equal(overridden.maxGitBodyMb, 64);
  assert.equal(overridden.maxTotalUsers, 120);
});

test('checkFreeDiskSpace enforces safety floor via statfs', () => {
  const low = checkFreeDiskSpace(os.tmpdir(), 3072, () => ({ bsize: 4096, bavail: Math.floor((1500 * 1024 * 1024) / 4096) }));
  assert.equal(low.ok, false);
  assert.ok(low.freeMb < 3072);

  const ok = checkFreeDiskSpace(os.tmpdir(), 3072, () => ({ bsize: 4096, bavail: Math.floor((10_000 * 1024 * 1024) / 4096) }));
  assert.equal(ok.ok, true);
  assert.ok(ok.freeMb >= 9999);
});

test('Hub enforces per-user owned project quota without blocking invited collaborations, plus global project and user caps', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-quotas-hub-'));
  const server = await createHubServer({
    dataDir,
    host: '127.0.0.1',
    port: 0,
    quiet: true,
    allowOpenRegistration: true,
    maxProjectsPerUser: 2,
    maxTotalProjects: 3,
    maxTotalUsers: 2,
    minFreeDiskMb: 0,
  });
  try {
    const health = await (await fetch(`${server.url}/api/health`)).json();
    assert.equal(health.registrationMode, 'open');
    assert.equal(health.limits.maxProjectsPerUser, 2);
    assert.equal(health.limits.maxTotalProjects, 3);
    assert.equal(health.limits.maxTotalUsers, 2);

    const reg = async (name) => {
      const r = await fetch(`${server.url}/api/users/register`, { method: 'POST', headers: baseHeaders(), body: JSON.stringify({ name }) });
      return { status: r.status, body: await r.json() };
    };
    const alice = await reg('Alice');
    const bob = await reg('Bob');
    assert.equal(alice.status, 200);
    assert.equal(bob.status, 200);

    // 3rd user blocked by maxTotalUsers=2
    const charlie = await reg('Charlie');
    assert.equal(charlie.status, 403);
    assert.equal(charlie.body.error.code, 'HUB_USER_LIMIT_REACHED');

    const createProj = async (token, name) => {
      const r = await fetch(`${server.url}/api/projects`, { method: 'POST', headers: baseHeaders(token), body: JSON.stringify({ name }) });
      return { status: r.status, body: await r.json() };
    };

    // Alice creates 2 projects (reaches maxProjectsPerUser=2)
    const a1 = await createProj(alice.body.token, 'Alice One');
    const a2 = await createProj(alice.body.token, 'Alice Two');
    assert.equal(a1.status, 200);
    assert.equal(a2.status, 200);
    const a3 = await createProj(alice.body.token, 'Alice Three');
    assert.equal(a3.status, 403);
    assert.equal(a3.body.error.code, 'USER_PROJECT_LIMIT_REACHED');

    // Bob creates 1 project (reaches maxTotalProjects=3), then invites Alice — Alice CAN still join!
    const b1 = await createProj(bob.body.token, 'Bob One');
    assert.equal(b1.status, 200);
    const b2 = await createProj(bob.body.token, 'Bob Two');
    assert.equal(b2.status, 403);
    assert.equal(b2.body.error.code, 'HUB_PROJECT_LIMIT_REACHED');

    const inv = await fetch(`${server.url}/api/projects/${b1.body.project.id}/members`, {
      method: 'POST', headers: baseHeaders(bob.body.token), body: JSON.stringify({ name: 'Alice Collaborator', role: 'member' }),
    });
    const invJson = await inv.json();
    assert.equal(inv.status, 200);
    const accept = await fetch(`${server.url}/api/invites/accept`, {
      method: 'POST', headers: baseHeaders(alice.body.token), body: JSON.stringify({ code: invJson.invite.inviteCode }),
    });
    assert.equal(accept.status, 200, 'Joining someone else project must not be blocked by own project creation quota');
  } finally {
    await server.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Hub anti-abuse guards enforce daily registration cap, hourly project-creation cap, free-disk floor (507), and configurable Git body limit (413)', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-antiabuse-hub-'));
  let simulatedFreeMb = 10_000;
  const server = await createHubServer({
    dataDir,
    host: '127.0.0.1',
    port: 0,
    quiet: true,
    allowOpenRegistration: true,
    registerLimitPerMinute: 10,
    registerLimitPerDay: 2,
    projectCreateLimitPerHour: 1,
    maxProjectsPerUser: 5,
    maxTotalProjects: 10,
    maxTotalUsers: 10,
    maxGitBodyMb: 1,
    minFreeDiskMb: 3072,
    statfsImpl: () => ({
      bsize: 4096,
      blocks: Math.floor((40 * GiB) / 4096),
      bavail: Math.floor((simulatedFreeMb * 1024 * 1024) / 4096),
    }),
  });
  try {
    const reg = async (name) => fetch(`${server.url}/api/users/register`, {
      method: 'POST', headers: baseHeaders(), body: JSON.stringify({ name }),
    });
    const u1 = await (await reg('User1')).json();
    const u2Res = await reg('User2');
    assert.equal(u2Res.status, 200);

    // 3rd registration from same IP hits daily anti-abuse cap (even though per-minute cap is 10)
    const u3Res = await reg('User3');
    assert.equal(u3Res.status, 429);
    const u3Body = await u3Res.json();
    assert.equal(u3Body.error.code, 'RATE_LIMITED');
    assert.ok(Number(u3Res.headers.get('retry-after')) >= 1);

    // 1st project succeeds, 2nd within same hour hits hourly anti-spam cap
    const p1Res = await fetch(`${server.url}/api/projects`, {
      method: 'POST', headers: baseHeaders(u1.token), body: JSON.stringify({ name: 'First Repo' }),
    });
    const p1 = await p1Res.json();
    assert.equal(p1Res.status, 200);

    const p2Res = await fetch(`${server.url}/api/projects`, {
      method: 'POST', headers: baseHeaders(u1.token), body: JSON.stringify({ name: 'Burst Repo' }),
    });
    assert.equal(p2Res.status, 429);
    assert.equal((await p2Res.json()).error.code, 'RATE_LIMITED');

    // Oversized Git push (> 1MB) is rejected with 413
    const bigPayload = Buffer.alloc(1.2 * 1024 * 1024, 0x61);
    const bigPush = await fetch(`${server.url}/git/${p1.project.id}.git/git-receive-pack`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${u1.token}`,
        'content-type': 'application/x-git-receive-pack-request',
      },
      body: bigPayload,
    });
    assert.equal(bigPush.status, 413);

    // Low disk space (< 3072 MB) blocks BOTH new project creation (507) and Git push (507)
    simulatedFreeMb = 512;
    const u2 = await u2Res.json();
    const lowProj = await fetch(`${server.url}/api/projects`, {
      method: 'POST', headers: baseHeaders(u2.token), body: JSON.stringify({ name: 'Low Disk Repo' }),
    });
    assert.equal(lowProj.status, 507);
    assert.equal((await lowProj.json()).error.code, 'DISK_SPACE_LOW');

    const lowPush = await fetch(`${server.url}/git/${p1.project.id}.git/git-receive-pack`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${u1.token}`,
        'content-type': 'application/x-git-receive-pack-request',
      },
      body: Buffer.from('0000'),
    });
    assert.equal(lowPush.status, 507);
  } finally {
    await server.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
