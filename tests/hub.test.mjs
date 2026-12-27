import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHubServer } from '../hub/server.mjs';
import { spawnCaptureAsync } from '../src/spawn-capture-async.mjs';
import { LocalGit } from '../studio/lib/local-git.mjs';
import { PROTOCOL_VERSION, PROTOCOL_HEADER } from '../src/protocol.mjs';

async function gitAsync(cwd, args, token) {
  // Never let an unauthenticated probe open Git Credential Manager (or any
  // other interactive credential helper) — it can leave a GUI prompt behind.
  const pre = ['-c', 'credential.helper='];
  if (token) pre.push('-c', `http.extraHeader=Authorization: Bearer ${token}`);
  const result = await spawnCaptureAsync('git', ['-C', cwd, ...pre, ...args], {
    timeoutMs: 30_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '' },
  });
  if (result.status === null) {
    throw new Error(`git ${args.join(' ')} did not finish: ${result.error?.message || 'timeout'}`);
  }
  return result;
}

async function gitOk(cwd, args, token) {
  const result = await gitAsync(cwd, args, token);
  if (result.error || result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed (${result.status}):\n${result.stderr}\n${result.stdout}`);
  }
  return result.stdout.trim();
}

test('Hub: upload, built-in Git HTTP, invite, scoped claim/submit/integrate', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-hub-test-'));
  const dataDir = path.join(root, 'hub-data');
  const repo = path.join(root, 'local-project');
  fs.mkdirSync(repo, { recursive: true });
  let server;
  try {
    await gitOk(repo, ['init', '-b', 'main']);
    await gitOk(repo, ['config', 'user.name', 'Hub Test']);
    await gitOk(repo, ['config', 'user.email', 'hub-test@example.invalid']);
    await gitOk(repo, ['config', 'core.autocrlf', 'false']);
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'a.txt'), 'start\n');
    fs.writeFileSync(path.join(repo, 'src', 'b.txt'), 'b\n');
    fs.writeFileSync(path.join(repo, 'check.mjs'), "import fs from 'node:fs';\nif (!fs.readFileSync('src/a.txt','utf8').includes('OK')) { console.error('src/a.txt must say OK'); process.exit(1); }\n");
    await gitOk(repo, ['add', '-A']);
    await gitOk(repo, ['commit', '-m', 'Initial hub test project']);
    const baseSha = await gitOk(repo, ['rev-parse', 'HEAD']);

    server = await createHubServer({ dataDir, host: '127.0.0.1', port: 0, quiet: true, allowOpenRegistration: true });
    const base = server.url;
    const api = async (method, route, token, body) => {
      const headers = { [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) };
      if (token) headers.authorization = `Bearer ${token}`;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const response = await fetch(`${base}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await response.text();
      let json;
      try { json = JSON.parse(text); } catch { json = null; }
      return { status: response.status, json, text };
    };

    assert.equal((await api('GET', '/api/health')).json.ok, true);
    assert.equal((await api('GET', '/api/projects')).status, 401);

    const owner = (await api('POST', '/api/users/register', null, { name: 'Alice Owner' })).json;
    assert.match(owner.token, /^alt_/);
    const created = await api('POST', '/api/projects', owner.token, { name: 'Hub Test Project', description: 'Git integration fixture' });
    assert.equal(created.status, 200, created.text);
    const project = created.json.project;
    assert.equal(project.viewerRole, 'owner');
    assert.equal(project.state, 'uploading');
    assert.equal(project.members[0].joined, true);

    // Git HTTP smart protocol requires auth; authenticated push creates branches.
    const gitUrl = `${base}${project.gitPath}`;
    const localGit = new LocalGit(path.join(root, 'local-git-data'));
    const unauthLocal = await localGit.run(repo, ['ls-remote', gitUrl], { allowFailure: true, timeoutMs: 15_000 });
    assert.notEqual(unauthLocal.status, null, 'unauthorized LocalGit probe must fail promptly, not wait for credentials');
    assert.notEqual(unauthLocal.status, 0, 'unauthorized LocalGit probe should be refused');
    assert.notEqual((await gitAsync(repo, ['ls-remote', gitUrl])).status, 0, 'unauthenticated git should be refused');
    const pushUrl = `${base}${project.pushPath}`;
    const pushed = await gitAsync(repo, ['push', gitUrl, 'main:refs/heads/main', 'main:refs/heads/agentlink/integration'], owner.token);
    assert.equal(pushed.status, 0, `git push failed:\n${pushed.stderr}\n${pushed.stdout}`);
    const activated = await api('POST', `/api/projects/${project.id}/activate`, owner.token, {});
    assert.equal(activated.status, 200, activated.text);
    assert.equal(activated.json.project.state, 'ready');
    assert.equal(activated.json.project.integrationHead, baseSha);

    // Protected branches are now blocked over Git HTTP.
    fs.writeFileSync(path.join(repo, 'src', 'b.txt'), 'local-change\n');
    await gitOk(repo, ['commit', '-am', 'Try to bypass main']);
    const blocked = await gitAsync(repo, ['push', gitUrl, 'main:refs/heads/main'], owner.token);
    assert.notEqual(blocked.status, 0, 'protected branch push should be blocked');
    assert.match(`${blocked.stderr}\n${blocked.stdout}`, /403|read-only|protected/i);

    const tree = await api('GET', `/api/projects/${project.id}/tree`, owner.token);
    assert.equal(tree.status, 200, tree.text);
    assert.deepEqual(tree.json.files.sort(), ['check.mjs', 'src/a.txt', 'src/b.txt']);

    // Invite Bob, accept, verify membership and restrictions.
    const invite = await api('POST', `/api/projects/${project.id}/members`, owner.token, { name: 'Bob Builder' });
    assert.equal(invite.status, 200, invite.text);
    assert.match(invite.json.invite.inviteCode, /^ainv_/);
    const bob = (await api('POST', '/api/users/register', null, { name: 'Bob Builder' })).json;
    const bobJoin = await api('POST', '/api/invites/accept', bob.token, { code: invite.json.invite.inviteCode });
    assert.equal(bobJoin.status, 200, bobJoin.text);
    assert.equal(bobJoin.json.project.viewerRole, 'member');
    assert.equal((await api('POST', '/api/invites/accept', bob.token, { code: invite.json.invite.inviteCode })).status, 404);
    assert.equal((await api('POST', `/api/projects/${project.id}/members`, bob.token, { name: 'Unauthorized Invite' })).status, 403);

    // Scope editor -> Hub validates ownership.
    const authPkg = await api('POST', `/api/projects/${project.id}/packages`, owner.token, {
      title: 'Make A say OK', description: 'Change only src/a.txt so check.mjs passes.',
      owner: project.members[0].id, write: ['src/a.txt'], read: ['check.mjs'], acceptance: ['node check.mjs'],
    });
    assert.equal(authPkg.status, 200, authPkg.text);
    assert.equal(authPkg.json.project.packages.length, 1);
    assert.equal(authPkg.json.project.revision, 3, 'member invite also bumps the manifest revision');
    const authId = authPkg.json.project.packages[0].id;

    const badPackage = await api('POST', `/api/projects/${project.id}/packages`, owner.token, {
      title: 'Overlap', write: ['src/'], owner: project.members[0].id, acceptance: [],
    });
    assert.equal(badPackage.status, 422);
    assert.equal(badPackage.json.error.code, 'INVALID_MANIFEST');

    const bPkg = await api('POST', `/api/projects/${project.id}/packages`, owner.token, {
      title: 'Bob changes B', owner: invite.json.invite.id, write: ['src/b.txt'], acceptance: [],
    });
    assert.equal(bPkg.status, 200, bPkg.text);

    // Claim auth package as Bob is NOT_OWNER; as Alice succeeds and token never appears in the view.
    assert.equal((await api('POST', `/api/projects/${project.id}/packages/${authId}/claim`, bob.token, {})).json.error.code, 'NOT_OWNER');
    const claimed = await api('POST', `/api/projects/${project.id}/packages/${authId}/claim`, owner.token, {});
    assert.equal(claimed.status, 200, claimed.text);
    const lease = claimed.json.lease;
    assert.match(lease.token, /^all_/);
    assert.equal(lease.generation, 1);
    assert.equal(lease.baseCommit, baseSha);
    assert.ok(!JSON.stringify(claimed.json.project).includes(lease.token), 'claim view must not expose the raw lease token');
    assert.ok(!JSON.stringify(claimed.json.project).includes('tokenHash'), 'view must not expose tokenHash');
    const listed = await api('GET', '/api/projects', owner.token);
    assert.ok(Array.isArray(listed.json?.projects), `listProjects should return projects: ${listed.status} ${listed.text.slice(0, 500)}`);
    assert.equal(listed.json.projects[0].states.claimed, 1);

    // Clone the hub-hosted repo over Git HTTP and claim a work branch.
    const wsParent = path.join(root, 'workspaces');
    fs.mkdirSync(wsParent);
    const ws = path.join(wsParent, 'auth-task');
    const cloned = await gitAsync(wsParent, ['clone', '--branch', 'agentlink/integration', '--single-branch', '--no-tags', gitUrl, ws], owner.token);
    assert.equal(cloned.status, 0, cloned.stderr);
    await gitOk(ws, ['switch', '-c', lease.branch]);
    await gitOk(ws, ['config', 'user.name', 'Alice Owner']);
    await gitOk(ws, ['config', 'user.email', 'alice@example.invalid']);

    // Server-side diff verification: a pushed commit with an out-of-scope file must be rejected.
    fs.writeFileSync(path.join(ws, 'src', 'a.txt'), 'OK\n');
    fs.writeFileSync(path.join(ws, 'src', 'b.txt'), 'hack\n');
    await gitOk(ws, ['add', '-A']);
    await gitOk(ws, ['commit', '-m', 'out-of-scope commit']);
    await gitOk(ws, ['push', pushUrl, `HEAD:refs/heads/${lease.branch}`], owner.token);
    const outOfScope = await api('POST', `/api/projects/${project.id}/packages/${authId}/submit`, owner.token, {
      token: lease.token, commit: await gitOk(ws, ['rev-parse', 'HEAD']),
    });
    assert.equal(outOfScope.status, 422, outOfScope.text);
    assert.equal(outOfScope.json.error.code, 'OUT_OF_SCOPE');
    assert.deepEqual(outOfScope.json.error.details.violations, ['src/b.txt']);

    // Rewind to the lease base; commit a failing state; Hub re-runs check.mjs itself -> CHECKS_FAILED.
    await gitOk(ws, ['reset', '--hard', lease.baseCommit]);
    fs.writeFileSync(path.join(ws, 'src', 'a.txt'), 'still broken\n');
    await gitOk(ws, ['add', '-A']);
    await gitOk(ws, ['commit', '-m', 'failing state']);
    const forcePush = await gitAsync(ws, ['push', '--force', pushUrl, `HEAD:refs/heads/${lease.branch}`], owner.token);
    assert.equal(forcePush.status, 0, forcePush.stderr);
    const failedCheck = await api('POST', `/api/projects/${project.id}/packages/${authId}/submit`, owner.token, {
      token: lease.token, commit: await gitOk(ws, ['rev-parse', 'HEAD']),
    });
    assert.equal(failedCheck.status, 422, failedCheck.text);
    assert.equal(failedCheck.json.error.code, 'CHECKS_FAILED');
    assert.match(failedCheck.json.error.message, /must say OK/);
    assert.equal((await api('GET', `/api/projects/${project.id}`, owner.token)).json.project.packages.find((p) => p.id === authId).state, 'claimed');

    // Fix, fast-forward push, submit -> verified by Hub acceptance, then integrate.
    fs.writeFileSync(path.join(ws, 'src', 'a.txt'), 'OK\n');
    await gitOk(ws, ['add', '-A']);
    await gitOk(ws, ['commit', '-m', 'Now it passes']);
    await gitOk(ws, ['push', pushUrl, `HEAD:refs/heads/${lease.branch}`], owner.token);
    const submit = await api('POST', `/api/projects/${project.id}/packages/${authId}/submit`, owner.token, {
      token: lease.token,
      commit: await gitOk(ws, ['rev-parse', 'HEAD']),
      message: 'Make A say OK',
      runtime: { agent: 'DSH', model: 'deepseek-account/deepseek-flash' },
    });
    assert.equal(submit.status, 200, submit.text);
    const submittedPkg = submit.json.project.packages.find((p) => p.id === authId);
    assert.equal(submittedPkg.state, 'submitted');
    assert.equal(submittedPkg.lease, null);
    assert.equal(submittedPkg.submission.checks[0].ok, true);
    assert.equal(submittedPkg.submission.runtime.agent, 'DSH');

    // Stale lease tokens cannot submit again.
    const again = await api('POST', `/api/projects/${project.id}/packages/${authId}/submit`, owner.token, { token: lease.token, commit: await gitOk(ws, ['rev-parse', 'HEAD']) });
    assert.equal(again.status, 409);
    assert.equal(again.json.error.code, 'NO_ACTIVE_LEASE');

    // Only owner integrates. Integration lands on the protected branch through Hub logic.
    assert.equal((await api('POST', `/api/projects/${project.id}/packages/${authId}/integrate`, bob.token, {})).status, 403);
    const integrated = await api('POST', `/api/projects/${project.id}/packages/${authId}/integrate`, owner.token, {});
    assert.equal(integrated.status, 200, integrated.text);
    const integratedPkg = integrated.json.project.packages.find((p) => p.id === authId);
    assert.equal(integratedPkg.state, 'integrated');
    assert.notEqual(integratedPkg.submission.integrationCommit, baseSha);
    const fileAtIntegration = await gitOk(server.hub.git.repoDir(project.id), ['show', `${integrated.json.project.integrationBranch}:src/a.txt`]);
    assert.equal(fileAtIntegration, 'OK');
    assert.notEqual((await gitAsync(repo, ['push', gitUrl, 'main:refs/heads/main'], owner.token)).status, 0);
  } finally {
    if (server) await server.close();
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* temp cleanup */ }
  }
});

test('Hub: dependency gate, cycle/unknown/delete guards, and invite expiry/revoke/renew lifecycle', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-hub-collab-test-'));
  const dataDir = path.join(root, 'hub-data');
  const repo = path.join(root, 'local-project');
  fs.mkdirSync(repo, { recursive: true });
  let server;
  try {
    await gitOk(repo, ['init', '-b', 'main']);
    await gitOk(repo, ['config', 'user.name', 'Hub Collab Test']);
    await gitOk(repo, ['config', 'user.email', 'hub-collab@example.invalid']);
    await gitOk(repo, ['config', 'core.autocrlf', 'false']);
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'a.txt'), 'a\n');
    fs.writeFileSync(path.join(repo, 'src', 'b.txt'), 'b\n');
    await gitOk(repo, ['add', '-A']);
    await gitOk(repo, ['commit', '-m', 'Initial collab fixture']);

    server = await createHubServer({ dataDir, host: '127.0.0.1', port: 0, quiet: true, allowOpenRegistration: true });
    const base = server.url;
    const api = async (method, route, token, body) => {
      const headers = { [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) };
      if (token) headers.authorization = `Bearer ${token}`;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const response = await fetch(`${base}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await response.text();
      let json; try { json = JSON.parse(text); } catch { json = null; }
      return { status: response.status, json, text };
    };
    const owner = (await api('POST', '/api/users/register', null, { name: 'Dependency Owner' })).json;
    const created = await api('POST', '/api/projects', owner.token, { name: 'Dependency Project', description: 'Dependency and invite lifecycle fixture' });
    assert.equal(created.status, 200, created.text);
    const projectId = created.json.project.id;
    const projectPath = `/api/projects/${projectId}`;
    const gitUrl = `${base}${created.json.project.gitPath}`;
    const pushed = await gitAsync(repo, ['push', gitUrl, 'main:refs/heads/main', 'main:refs/heads/agentlink/integration'], owner.token);
    assert.equal(pushed.status, 0, pushed.stderr);
    assert.equal((await api('POST', `${projectPath}/activate`, owner.token, {})).status, 200);

    const ownerMemberId = created.json.project.viewerMemberId;
    const mk = (title, write, extra = {}) => api('POST', `${projectPath}/packages`, owner.token, { title, write, owner: ownerMemberId, ...extra });
    const basePkgRes = await mk('Dependency base', ['src/a.txt']);
    assert.equal(basePkgRes.status, 200, basePkgRes.text);
    const basePkg = basePkgRes.json.project.packages.find((p) => p.title === 'Dependency base');
    assert.deepEqual(basePkg.dependsOn, []);
    assert.equal(basePkg.harness, null);
    assert.deepEqual(basePkg.unmetDependencies, []);

    const followRes = await mk('Dependent work', ['src/b.txt'], { dependsOn: [basePkg.id], harness: 'gemini' });
    assert.equal(followRes.status, 200, followRes.text);
    const follow = followRes.json.project.packages.find((p) => p.title === 'Dependent work');
    assert.deepEqual(follow.dependsOn, [basePkg.id]);
    assert.equal(follow.harness, 'gemini');
    assert.deepEqual(follow.unmetDependencies, [basePkg.id]);

    const blocked = await api('POST', `${projectPath}/packages/${follow.id}/claim`, owner.token, {});
    assert.equal(blocked.status, 409, blocked.text);
    assert.equal(blocked.json.error.code, 'DEPENDENCIES_NOT_MET');
    assert.deepEqual(blocked.json.error.details.dependencies, [basePkg.id]);
    assert.equal((await api('GET', projectPath, owner.token)).json.project.packages.find((p) => p.id === follow.id).state, 'idle');

    const unknown = await mk('Unknown dependency', ['src/c.txt'], { dependsOn: ['missing-package'] });
    assert.equal(unknown.status, 422, unknown.text);
    assert.match(unknown.json.error.message, /unknown package "missing-package"/);

    const cycle = await api('PATCH', `${projectPath}/packages/${basePkg.id}`, owner.token, { dependsOn: [follow.id] });
    assert.equal(cycle.status, 422, cycle.text);
    assert.match(cycle.json.error.message, /package dependency cycle/);

    const self = await api('PATCH', `${projectPath}/packages/${basePkg.id}`, owner.token, { dependsOn: [basePkg.id] });
    assert.equal(self.status, 422, self.text);
    assert.match(self.json.error.message, /cannot depend on itself/);

    const deleteBlocked = await api('DELETE', `${projectPath}/packages/${basePkg.id}`, owner.token);
    assert.equal(deleteBlocked.status, 409, deleteBlocked.text);
    assert.equal(deleteBlocked.json.error.code, 'PACKAGE_DEPENDENCY_REFERENCED');

    // Simulate the only dependency reaching integrated; the gate should now open.
    server.hub.state.projects[projectId].packages[basePkg.id].state = 'integrated';
    server.hub.save();
    const claimed = await api('POST', `${projectPath}/packages/${follow.id}/claim`, owner.token, {});
    assert.equal(claimed.status, 200, claimed.text);
    assert.equal(claimed.json.lease.generation, 1);
    const afterClaim = claimed.json.project.packages.find((p) => p.id === follow.id);
    assert.equal(afterClaim.state, 'claimed');
    assert.deepEqual(afterClaim.unmetDependencies, []);

    // Invite expiry: expired code cannot be accepted; the owner view flags it.
    const inviteCarol = await api('POST', `${projectPath}/members`, owner.token, { name: 'Carol Expiry', ttlSeconds: 0.05 });
    assert.equal(inviteCarol.status, 200, inviteCarol.text);
    const carolMember = inviteCarol.json.project.members.find((m) => m.name === 'Carol Expiry');
    assert.ok(carolMember.inviteExpiresAt);
    const carol = (await api('POST', '/api/users/register', null, { name: 'Carol Expiry' })).json;
    await new Promise((resolve) => setTimeout(resolve, 120));
    const expiredView = await api('GET', projectPath, owner.token);
    assert.equal(expiredView.json.project.members.find((m) => m.id === carolMember.id).inviteExpired, true);
    const expiredAccept = await api('POST', '/api/invites/accept', carol.token, { code: inviteCarol.json.invite.inviteCode });
    assert.equal(expiredAccept.status, 404, expiredAccept.text);

    // Non-owner cannot renew; owner can issue a fresh code which works.
    const forbiddenRenew = await api('POST', `${projectPath}/members/${carolMember.id}/invite/renew`, carol.token, {});
    assert.ok([403, 404].includes(forbiddenRenew.status), forbiddenRenew.text);
    const renewed = await api('POST', `${projectPath}/members/${carolMember.id}/invite/renew`, owner.token, {});
    assert.equal(renewed.status, 200, renewed.text);
    assert.match(renewed.json.invite.inviteCode, /^ainv_/);
    assert.notEqual(renewed.json.invite.inviteCode, inviteCarol.json.invite.inviteCode);
    const accepted = await api('POST', '/api/invites/accept', carol.token, { code: renewed.json.invite.inviteCode });
    assert.equal(accepted.status, 200, accepted.text);
    assert.equal(accepted.json.project.viewerRole, 'member');

    // Revocation immediately invalidates the old code and allows re-issue.
    const inviteDave = await api('POST', `${projectPath}/members`, owner.token, { name: 'Dave Revoked' });
    assert.equal(inviteDave.status, 200, inviteDave.text);
    const daveMember = inviteDave.json.project.members.find((m) => m.name === 'Dave Revoked');
    const revoked = await api('POST', `${projectPath}/members/${daveMember.id}/invite/revoke`, owner.token, {});
    assert.equal(revoked.status, 200, revoked.text);
    const revokedMember = revoked.json.project.members.find((m) => m.id === daveMember.id);
    assert.equal(revokedMember.inviteCode, null);
    assert.ok(revokedMember.inviteRevokedAt);
    const dave = (await api('POST', '/api/users/register', null, { name: 'Dave Revoked' })).json;
    const revokedAccept = await api('POST', '/api/invites/accept', dave.token, { code: inviteDave.json.invite.inviteCode });
    assert.equal(revokedAccept.status, 404, revokedAccept.text);
    const reissuedDave = await api('POST', `${projectPath}/members/${daveMember.id}/invite/renew`, owner.token, {});
    assert.equal(reissuedDave.status, 200, reissuedDave.text);
    const revokedReaccept = await api('POST', '/api/invites/accept', dave.token, { code: reissuedDave.json.invite.inviteCode });
    assert.equal(revokedReaccept.status, 200, revokedReaccept.text);
  } finally {
    if (server) await server.close();
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* temp cleanup */ }
  }
});
