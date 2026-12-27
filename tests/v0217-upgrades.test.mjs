import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { HubClient } from '../studio/lib/hub-client.mjs';
import { createHubServer } from '../hub/server.mjs';
import { projectRolePermissions } from '../hub/hub.mjs';
import { StudioService } from '../studio/lib/studio-service.mjs';
import { CodexExecAgent } from '../studio/agent/codex-exec-agent.mjs';
import { PROTOCOL_HEADER, PROTOCOL_VERSION } from '../src/protocol.mjs';
import { spawnCaptureAsync } from '../src/spawn-capture-async.mjs';

async function gitOk(cwd, args) {
  const r = await spawnCaptureAsync('git', ['-C', cwd, ...args], { timeoutMs: 30_000 });
  if (r.error || r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

test('HubClient automatically retries transient network/timeout failures on idempotent requests', async () => {
  let calls = 0;
  const flakyFetch = async () => {
    calls += 1;
    if (calls < 3) {
      const err = new Error('network timeout');
      err.name = 'AbortError';
      throw err;
    }
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({ ok: true, service: 'agentlink-hub', protocolVersion: PROTOCOL_VERSION });
      },
    };
  };
  const client = new HubClient({ baseUrl: 'https://hub.example.invalid', fetchImpl: flakyFetch });
  const health = await client.health(2000);
  assert.equal(health.ok, true);
  assert.equal(calls, 3, 'health() should retry twice after transient timeouts before failing');
});

test('HubClient default transport uses persistent node:http/https keep-alive and retries stale reused-socket resets on POST', async () => {
  let postAttempts = 0;
  const flakyPostFetch = async () => {
    postAttempts += 1;
    if (postAttempts === 1) {
      const err = new Error('socket hang up');
      err.code = 'ECONNRESET';
      err.reusedSocket = true;
      throw err;
    }
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({ ok: true, lease: { id: 'l1' }, project: { id: 'p1', packages: [] } });
      },
    };
  };
  const postClient = new HubClient({ baseUrl: 'https://hub.example.invalid', token: 'tok', fetchImpl: flakyPostFetch });
  const claimed = await postClient.claimPackage('p1', 'pkg1', {});
  assert.equal(claimed.ok, true);
  assert.equal(postAttempts, 2, 'POST should retry once on stale keep-alive ECONNRESET');

  // Verify default transport (no fetchImpl) works cleanly with keep-alive reuse and respects timeoutMs
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-ka-'));
  let srv;
  try {
    srv = await createHubServer({ dataDir: path.join(tmp, 'hub'), host: '127.0.0.1', port: 0, quiet: true, allowOpenRegistration: true, minFreeDiskMb: 0 });
    const nativeClient = new HubClient({ baseUrl: srv.url });
    assert.notEqual(nativeClient.fetchImpl, globalThis.fetch, 'default HubClient transport must use persistent node:http/https instead of global undici fetch');
    const h1 = await nativeClient.health(5000);
    const h2 = await nativeClient.health(5000);
    assert.equal(h1.ok, true);
    assert.equal(h2.ok, true);
  } finally {
    if (srv) await srv.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ordinary member has createPackage permission while reviewer/viewer stay blocked, and member can create packages', async () => {
  assert.equal(projectRolePermissions('member').createPackage, true);
  assert.equal(projectRolePermissions('owner').createPackage, true);
  assert.equal(projectRolePermissions('admin').createPackage, true);
  assert.equal(projectRolePermissions('reviewer').createPackage, false);
  assert.equal(projectRolePermissions('viewer').createPackage, false);
  assert.equal(projectRolePermissions('member').managePackages, false);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-member-pkg-'));
  const repo = path.join(tmp, 'repo');
  let srv;
  try {
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'a.txt'), 'a\n');
    await gitOk(repo, ['init', '-b', 'main']);
    await gitOk(repo, ['config', 'user.name', 'Owner']);
    await gitOk(repo, ['config', 'user.email', 'owner@example.invalid']);
    await gitOk(repo, ['add', '-A']);
    await gitOk(repo, ['commit', '-m', 'init']);

    srv = await createHubServer({ dataDir: path.join(tmp, 'hub'), host: '127.0.0.1', port: 0, quiet: true, allowOpenRegistration: true, minFreeDiskMb: 0 });
    const req = async (method, route, token, body) => {
      const r = await fetch(`${srv.url}${route}`, {
        method,
        headers: {
          [PROTOCOL_HEADER]: String(PROTOCOL_VERSION),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: r.status, json: await r.json() };
    };
    const owner = (await req('POST', '/api/users/register', null, { name: 'Owner' })).json;
    const member = (await req('POST', '/api/users/register', null, { name: 'Member' })).json;
    const created = (await req('POST', '/api/projects', owner.token, { name: 'Demo' })).json;
    const pid = created.project.id;
    await spawnCaptureAsync('git', ['-C', repo, '-c', `http.extraHeader=Authorization: Bearer ${owner.token}`, 'push', `${srv.url}${created.project.gitPath}`, 'main:refs/heads/main', 'main:refs/heads/agentlink/integration'], { timeoutMs: 30_000 });
    await req('POST', `/api/projects/${pid}/activate`, owner.token, {});

    const inv = (await req('POST', `/api/projects/${pid}/members`, owner.token, { name: 'Member', role: 'member' })).json;
    await req('POST', '/api/invites/accept', member.token, { code: inv.invite.inviteCode });

    const pkgRes = await req('POST', `/api/projects/${pid}/packages`, member.token, {
      title: 'Member Applied Task',
      description: 'Requested by ordinary member',
      write: ['src/a.txt'],
      acceptance: [],
    });
    assert.equal(pkgRes.status, 200, JSON.stringify(pkgRes.json));
    assert.ok(pkgRes.json.project.packages.some((p) => p.title === 'Member Applied Task'));
  } finally {
    if (srv) await srv.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('StudioService caches verified sessions, dispatches in turbo permission mode, clones into custom workspaceDir, and cleans safely without touching outer files', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-turbo-dir-'));
  const repo = path.join(tmp, 'src-repo');
  const customWorkDir = path.join(tmp, 'custom-d-drive-work');
  fs.mkdirSync(customWorkDir, { recursive: true });
  fs.writeFileSync(path.join(customWorkDir, 'keep-my-other-file.txt'), 'do not touch\n');

  let srv;
  let svc;
  let capturedPermission = null;
  let capturedWorkspace = null;
  try {
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'hello.txt'), 'v1\n');
    await gitOk(repo, ['init', '-b', 'main']);
    await gitOk(repo, ['config', 'user.name', 'Tester']);
    await gitOk(repo, ['config', 'user.email', 'tester@example.invalid']);
    await gitOk(repo, ['add', '-A']);
    await gitOk(repo, ['commit', '-m', 'init']);

    srv = await createHubServer({ dataDir: path.join(tmp, 'hub'), host: '127.0.0.1', port: 0, quiet: true, allowOpenRegistration: true, minFreeDiskMb: 0 });
    let meCalls = 0;
    const origEmit = srv.server.listeners('request')[0];
    srv.server.removeAllListeners('request');
    srv.server.on('request', (req, res) => {
      if (req.url === '/api/me') meCalls += 1;
      origEmit(req, res);
    });

    const fakeAgentFactory = async () => {
      const ee = new EventEmitter();
      ee.newSession = async (ws) => {
        capturedWorkspace = ws;
        return {
          sessionId: 'sess-1',
          configOptions: [
            {
              id: 'permission',
              currentValue: 'ask',
              options: [{ value: 'ask' }, { value: 'workspace-write' }, { value: 'turbo' }],
            },
          ],
        };
      };
      ee.setConfigOption = async (_sid, id, val) => {
        if (id === 'permission') capturedPermission = val;
        return { ok: true };
      };
      ee.prompt = async () => {
        fs.writeFileSync(path.join(capturedWorkspace, 'src', 'hello.txt'), 'v2-from-custom-dir\n');
        return { stopReason: 'end_turn' };
      };
      ee.closeSession = async () => {};
      ee.dispose = async () => {};
      return ee;
    };

    svc = new StudioService({ dataDir: path.join(tmp, 'studio-data'), agentFactory: fakeAgentFactory });
    await svc.setHubUrl({ hubUrl: srv.url });
    assert.equal(svc.store.profile.safetyMode, 'turbo', 'default safetyMode must be turbo');

    // Repeated ensureSession calls should reuse cached verified token instead of hitting /api/me every time
    const beforeMe = meCalls;
    await svc.ensureSession(srv.url);
    await svc.ensureSession(srv.url);
    await svc.ensureSession(srv.url);
    assert.equal(meCalls, beforeMe, 'ensureSession should reuse recently verified session without extra GET /api/me calls');

    const proj = (await svc.createProject({ folder: repo, name: 'Custom Dir Demo' })).project;
    const withPkg = (await svc.createPackage({
      projectId: proj.id,
      payload: { title: 'Edit Hello', description: 'update hello.txt', write: ['src/hello.txt'], acceptance: [] },
    })).project;
    const pkgId = withPkg.packages[0].id;

    // Dispatch with custom workspaceDir
    await svc.startTask({ projectId: proj.id, packageId: pkgId, workspaceDir: customWorkDir });
    await svc.runExecutions.get(`${proj.id}:${pkgId}`);

    assert.equal(capturedPermission, 'turbo', 'auto-dispatch must select turbo permission when supported');
    assert.ok(capturedWorkspace && path.resolve(capturedWorkspace).startsWith(path.resolve(customWorkDir)), `workspace must be inside custom dir, got ${capturedWorkspace}`);

    // Integrate and verify ONLY the task workspace was cleaned, NOT the user's outer folder or sibling files
    await svc.integratePackage({ projectId: proj.id, packageId: pkgId });
    assert.equal(fs.existsSync(capturedWorkspace), false, 'task subfolder should be cleaned after integration');
    assert.equal(fs.existsSync(path.join(customWorkDir, 'keep-my-other-file.txt')), true, 'outer user folder files must remain untouched');
  } finally {
    if (svc) await svc.dispose().catch(() => {});
    if (srv) await srv.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CodexExecAgent honors turbo safety mode and StudioService auto-releases lease if clone fails during starting', async () => {
  const codex = new CodexExecAgent({ executable: 'codex' });
  codex.cwd = '/tmp/work';
  assert.ok(codex._args().includes('workspace-write'));
  await codex.setConfigOption('s1', 'permission', 'turbo');
  assert.ok(codex._args().includes('danger-full-access'), 'turbo permission must switch Codex sandbox to danger-full-access');

  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-clone-fail-')));
  const repo = path.join(tmp, 'repo');
  let srv;
  let svc;
  try {
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'a.txt'), 'init\n');
    await gitOk(repo, ['init', '-b', 'main']);
    await gitOk(repo, ['config', 'user.name', 'Owner']);
    await gitOk(repo, ['config', 'user.email', 'owner@example.invalid']);
    await gitOk(repo, ['add', '-A']);
    await gitOk(repo, ['commit', '-m', 'init']);

    srv = await createHubServer({ dataDir: path.join(tmp, 'hub'), host: '127.0.0.1', port: 0, quiet: true, allowOpenRegistration: true, minFreeDiskMb: 0 });
    svc = new StudioService({ dataDir: path.join(tmp, 'studio'), agentFactory: async () => ({}) });
    await svc.setHubUrl({ hubUrl: srv.url });
    const proj = (await svc.createProject({ folder: repo, name: 'Clone Fail Guard' })).project;
    const withPkg = (await svc.createPackage({
      projectId: proj.id,
      payload: { title: 'Test Clone Failure', write: ['src/a.txt'], acceptance: [] },
    })).project;
    const pkgId = withPkg.packages[0].id;

    // Simulate a hard git clone failure during starting phase
    svc.localGit.cloneTaskWorkspace = async () => { throw new Error('simulated clone failure'); };
    await svc.startTask({ projectId: proj.id, packageId: pkgId });
    await svc.runExecutions.get(`${proj.id}:${pkgId}`);

    const after = (await svc.getProject({ projectId: proj.id })).project;
    const pkgAfter = after.packages.find((p) => p.id === pkgId);
    assert.equal(pkgAfter.state, 'idle', 'Hub lease must be automatically released if clone fails before agent starts');
  } finally {
    if (svc) await svc.dispose().catch(() => {});
    if (srv) await srv.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
