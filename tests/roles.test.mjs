import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHubServer } from '../hub/server.mjs';
import { PROJECT_ROLES, projectRolePermissions } from '../hub/hub.mjs';
import { PROTOCOL_VERSION, PROTOCOL_HEADER } from '../src/protocol.mjs';
import { spawnCaptureAsync } from '../src/spawn-capture-async.mjs';

async function gitAsync(cwd, args, token) {
  const pre = ['-c', 'credential.helper='];
  if (token) pre.push('-c', `http.extraHeader=Authorization: Bearer ${token}`);
  return spawnCaptureAsync('git', ['-C', cwd, ...pre, ...args], {
    timeoutMs: 30_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '' },
  });
}

async function gitOk(cwd, args, token) {
  const result = await gitAsync(cwd, args, token);
  if (result.error || result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout || result.error?.message}`);
  return result.stdout.trim();
}

test('project role matrix, member management, transfer and active-lease guards', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-roles-test-'));
  const repo = path.join(root, 'project');
  let server;
  try {
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'a.txt'), 'a\n');
    fs.writeFileSync(path.join(repo, 'src', 'b.txt'), 'b\n');
    await gitOk(repo, ['init', '-b', 'main']);
    await gitOk(repo, ['config', 'user.name', 'Role Matrix Tester']);
    await gitOk(repo, ['config', 'user.email', 'roles@example.invalid']);
    await gitOk(repo, ['config', 'core.autocrlf', 'false']);
    await gitOk(repo, ['add', '-A']);
    await gitOk(repo, ['commit', '-m', 'initial role fixture']);

    assert.deepEqual([...PROJECT_ROLES], ['owner', 'admin', 'reviewer', 'member', 'viewer']);
    assert.deepEqual(projectRolePermissions('owner'), { managePackages: true, createPackage: true, manageMembers: true, integrate: true, claim: true, transferOwnership: true });
    assert.equal(projectRolePermissions('viewer').claim, false);

    server = await createHubServer({ dataDir: path.join(root, 'hub-data'), host: '127.0.0.1', port: 0, quiet: true, allowOpenRegistration: true });
    const api = async (method, route, token, body) => {
      const headers = { [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) };
      if (token) headers.authorization = `Bearer ${token}`;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const response = await fetch(`${server.url}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await response.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* non-JSON */ }
      return { status: response.status, json, text };
    };
    const register = async (name) => (await api('POST', '/api/users/register', null, { name })).json;
    const owner = await register('Alice Owner');
    const bob = await register('Bob Admin');
    const carol = await register('Carol Reviewer');
    const dave = await register('Dave Member');
    const eve = await register('Eve Viewer');
    const frank = await register('Frank Leaver');
    const gina = await register('Gina Expired');

    const created = await api('POST', '/api/projects', owner.token, { name: 'Role Matrix Fixture' });
    assert.equal(created.status, 200, created.text);
    const projectId = created.json.project.id;
    const ownerMemberId = created.json.project.viewerMemberId;
    const projectPath = `/api/projects/${projectId}`;
    const gitUrl = `${server.url}${created.json.project.gitPath}`;
    const pushed = await gitAsync(repo, ['push', gitUrl, 'main:refs/heads/main', 'main:refs/heads/agentlink/integration'], owner.token);
    assert.equal(pushed.status, 0, pushed.stderr || pushed.stdout);
    assert.equal((await api('POST', `${projectPath}/activate`, owner.token, {})).status, 200);

    async function inviteAndJoin(name, token, role) {
      const invited = await api('POST', `${projectPath}/members`, owner.token, { name, ...(role ? { role } : {}) });
      assert.equal(invited.status, 200, invited.text);
      assert.equal(invited.json.project.members.find((m) => m.name === name).role, role || 'member');
      const accepted = await api('POST', '/api/invites/accept', token, { code: invited.json.invite.inviteCode });
      assert.equal(accepted.status, 200, accepted.text);
      return invited.json.project.members.find((m) => m.name === name).id;
    }
    const adminId = await inviteAndJoin('Bob Admin', bob.token, 'admin');
    const reviewerId = await inviteAndJoin('Carol Reviewer', carol.token, 'reviewer');
    const memberId = await inviteAndJoin('Dave Member', dave.token);
    const viewerId = await inviteAndJoin('Eve Viewer', eve.token, 'viewer');
    const leaverId = await inviteAndJoin('Frank Leaver', frank.token);
    const expiredMemberId = await inviteAndJoin('Gina Expired', gina.token);
    assert.ok([adminId, reviewerId, memberId, viewerId, leaverId].every(Boolean));

    const view = async (token) => (await api('GET', projectPath, token)).json.project;
    const ownerView = await view(owner.token);
    assert.deepEqual(ownerView.permissions, { managePackages: true, createPackage: true, manageMembers: true, integrate: true, claim: true, transferOwnership: true });
    assert.equal(ownerView.canManage, true);
    const adminView = await view(bob.token);
    assert.deepEqual(adminView.permissions, { managePackages: true, createPackage: true, manageMembers: true, integrate: true, claim: true, transferOwnership: false });
    assert.equal(adminView.viewerRole, 'admin');
    assert.equal(adminView.canManage, true);
    assert.deepEqual((await view(carol.token)).permissions, { managePackages: false, createPackage: false, manageMembers: false, integrate: true, claim: false, transferOwnership: false });
    assert.deepEqual((await view(dave.token)).permissions, { managePackages: false, createPackage: true, manageMembers: false, integrate: false, claim: true, transferOwnership: false });
    assert.deepEqual((await view(eve.token)).permissions, { managePackages: false, createPackage: false, manageMembers: false, integrate: false, claim: false, transferOwnership: false });

    const p1res = await api('POST', `${projectPath}/packages`, owner.token, { title: 'Role Gate One', description: 'role gate', owner: memberId, write: ['src/a.txt'], acceptance: [] });
    assert.equal(p1res.status, 200, p1res.text);
    const p1 = p1res.json.project.packages.find((p) => p.title === 'Role Gate One');
    assert.equal((await api('PATCH', `${projectPath}/packages/${p1.id}`, bob.token, { description: 'admin edit' })).status, 200);
    assert.equal((await api('PATCH', `${projectPath}/packages/${p1.id}`, carol.token, { description: 'reviewer no' })).status, 403);
    assert.equal((await api('PATCH', `${projectPath}/packages/${p1.id}`, dave.token, { description: 'member cannot edit others' })).status, 403);
    assert.equal((await api('PATCH', `${projectPath}/packages/${p1.id}`, eve.token, { description: 'viewer no' })).status, 403);
    assert.equal((await api('POST', `${projectPath}/packages`, carol.token, { title: 'Carol cannot create', write: ['src/b.txt'] })).status, 403);
    assert.equal((await api('POST', `${projectPath}/packages`, eve.token, { title: 'Eve cannot create', write: ['src/b.txt'] })).status, 403);
    const p2res = await api('POST', `${projectPath}/packages`, dave.token, { title: 'Role Gate Two', description: 'member-created', write: ['src/b.txt'], acceptance: [] });
    assert.equal(p2res.status, 200, p2res.text);
    const p2 = p2res.json.project.packages.find((p) => p.title === 'Role Gate Two');

    assert.equal((await api('POST', `${projectPath}/members`, carol.token, { name: 'No Reviewer Invite' })).status, 403);
    assert.equal((await api('POST', `${projectPath}/members`, dave.token, { name: 'No Member Invite' })).status, 403);
    assert.equal((await api('POST', `${projectPath}/members`, eve.token, { name: 'No Viewer Invite' })).status, 403);
    const adminInvite = await api('POST', `${projectPath}/members`, bob.token, { name: 'Temp Pending' });
    assert.equal(adminInvite.status, 200, adminInvite.text);
    const pendingId = adminInvite.json.project.members.find((m) => m.name === 'Temp Pending').id;
    const ownerAdminInvite = await api('POST', `${projectPath}/members`, owner.token, { name: 'Pending Admin', role: 'admin' });
    assert.equal(ownerAdminInvite.status, 200, ownerAdminInvite.text);
    const pendingAdminId = ownerAdminInvite.json.invite.id;
    const pendingAdminCode = ownerAdminInvite.json.invite.inviteCode;
    const adminViewOfAdminInvite = await view(bob.token);
    assert.equal(adminViewOfAdminInvite.members.find((m) => m.id === pendingAdminId).inviteCode, undefined, 'admin must not see a pending admin invite code');
    assert.equal((await view(owner.token)).members.find((m) => m.id === pendingAdminId).inviteCode, pendingAdminCode);
    assert.equal((await api('POST', `${projectPath}/members/${pendingAdminId}/invite/renew`, bob.token, {})).status, 403, 'admin cannot reissue an admin invitation');
    assert.equal((await api('POST', `${projectPath}/members/${pendingAdminId}/invite/revoke`, bob.token, {})).status, 403, 'admin cannot revoke an admin invitation');
    const ownerRenewAdminInvite = await api('POST', `${projectPath}/members/${pendingAdminId}/invite/renew`, owner.token, {});
    assert.equal(ownerRenewAdminInvite.status, 200, ownerRenewAdminInvite.text);
    assert.notEqual(ownerRenewAdminInvite.json.invite.inviteCode, pendingAdminCode);
    assert.equal((await view(bob.token)).members.find((m) => m.id === pendingAdminId).inviteCode, undefined, 'renewed admin invite stays hidden from admin');
    assert.equal((await api('POST', `${projectPath}/members/${pendingAdminId}/invite/revoke`, owner.token, {})).status, 200);

    assert.equal((await api('POST', `${projectPath}/packages/${p1.id}/claim`, carol.token, {})).status, 403);
    assert.equal((await api('POST', `${projectPath}/packages/${p1.id}/claim`, eve.token, {})).status, 403);
    const daveClaim = await api('POST', `${projectPath}/packages/${p1.id}/claim`, dave.token, {});
    assert.equal(daveClaim.status, 200, daveClaim.text);
    const bobClaim = await api('POST', `${projectPath}/packages/${p2.id}/claim`, bob.token, {});
    assert.equal(bobClaim.status, 200, bobClaim.text);
    assert.match(daveClaim.json.lease.token, /^all_/);
    assert.match(bobClaim.json.lease.token, /^all_/);

    const p3res = await api('POST', `${projectPath}/packages`, owner.token, { title: 'Role Gate Expired Lease', owner: expiredMemberId, write: ['src/c.txt'], acceptance: [] });
    assert.equal(p3res.status, 200, p3res.text);
    const p3 = p3res.json.project.packages.find((p) => p.title === 'Role Gate Expired Lease');
    const ginaClaim = await api('POST', `${projectPath}/packages/${p3.id}/claim`, gina.token, {});
    assert.equal(ginaClaim.status, 200, ginaClaim.text);
    server.hub.state.projects[projectId].packages[p3.id].lease.expiresAt = new Date(Date.now() - 1000).toISOString();
    server.hub.save();
    const demoteExpired = await api('PATCH', `${projectPath}/members/${expiredMemberId}`, owner.token, { role: 'viewer' });
    assert.equal(demoteExpired.status, 200, 'expired leases are reconciled before the active-lease guard');
    assert.equal(demoteExpired.json.project.packages.find((p) => p.id === p3.id).state, 'idle');
    assert.equal(demoteExpired.json.project.packages.find((p) => p.id === p3.id).lease, null);

    const reviewerIntegrate = await api('POST', `${projectPath}/packages/${p1.id}/integrate`, carol.token, {});
    assert.equal(reviewerIntegrate.status, 409);
    assert.equal(reviewerIntegrate.json.error.code, 'NOT_SUBMITTED', 'reviewer passes the permission gate and reaches the submission-state check');
    assert.equal((await api('POST', `${projectPath}/packages/${p1.id}/integrate`, dave.token, {})).status, 403);
    assert.equal((await api('POST', `${projectPath}/packages/${p1.id}/integrate`, eve.token, {})).status, 403);

    assert.equal((await api('PATCH', `${projectPath}/members/${ownerMemberId}`, bob.token, { role: 'viewer' })).status, 403, 'admin cannot change owner role');
    assert.equal((await api('PATCH', `${projectPath}/members/${memberId}`, bob.token, { role: 'admin' })).status, 403, 'admin cannot grant admin');
    assert.equal((await api('PATCH', `${projectPath}/members/${memberId}`, owner.token, { role: 'owner' })).status, 400, 'owner role only via transfer');
    const blockedDemote = await api('PATCH', `${projectPath}/members/${memberId}`, owner.token, { role: 'viewer' });
    assert.equal(blockedDemote.status, 409);
    assert.equal(blockedDemote.json.error.code, 'MEMBER_HAS_ACTIVE_LEASE');

    assert.equal((await api('POST', `${projectPath}/packages/${p1.id}/release`, dave.token, { token: daveClaim.json.lease.token })).status, 200);
    assert.equal((await api('POST', `${projectPath}/packages/${p2.id}/release`, bob.token, { token: bobClaim.json.lease.token })).status, 200);
    const demoted = await api('PATCH', `${projectPath}/members/${memberId}`, owner.token, { role: 'viewer' });
    assert.equal(demoted.status, 200, demoted.text);
    assert.equal(demoted.json.project.packages.find((p) => p.id === p1.id).owner, null, 'demoting a non-contributor clears owned work packages');
    assert.equal((await api('POST', `${projectPath}/packages/${p1.id}/claim`, dave.token, {})).status, 403);
    const promotedReviewer = await api('PATCH', `${projectPath}/members/${viewerId}`, bob.token, { role: 'reviewer' });
    assert.equal(promotedReviewer.status, 200, 'admin can change reviewer/member/viewer roles');
    assert.equal((await view(eve.token)).viewerRole, 'reviewer');

    assert.equal((await api('DELETE', `${projectPath}/members/${ownerMemberId}`, owner.token)).status, 400, 'use leaveProject for self');
    assert.equal((await api('POST', `${projectPath}/leave`, owner.token, {})).status, 409, 'owner must transfer before leaving');
    assert.equal((await api('DELETE', `${projectPath}/members/${ownerMemberId}`, bob.token)).status, 403);
    assert.equal((await api('DELETE', `${projectPath}/members/${pendingId}`, bob.token)).status, 200, 'admin can remove pending invite');
    assert.equal((await api('DELETE', `${projectPath}/members/${memberId}`, owner.token)).status, 200);
    assert.equal((await api('GET', projectPath, dave.token)).status, 403, 'removed member loses project access');
    const left = await api('POST', `${projectPath}/leave`, frank.token, {});
    assert.equal(left.status, 200, left.text);
    assert.equal((await api('GET', projectPath, frank.token)).status, 403, 'member who left loses project access');

    const transferred = await api('POST', `${projectPath}/transfer-owner`, owner.token, { memberId: adminId });
    assert.equal(transferred.status, 200, transferred.text);
    const bobOwnerView = await view(bob.token);
    assert.equal(bobOwnerView.viewerRole, 'owner');
    assert.equal(bobOwnerView.permissions.transferOwnership, true);
    const formerOwnerView = await view(owner.token);
    assert.equal(formerOwnerView.viewerRole, 'admin');
    assert.equal(formerOwnerView.permissions.transferOwnership, false);
    assert.equal((await api('POST', `${projectPath}/transfer-owner`, owner.token, { memberId: reviewerId })).status, 403, 'former owner can no longer transfer');
    assert.equal((await api('DELETE', `${projectPath}/members/${ownerMemberId}`, bob.token)).status, 200, 'new owner can remove the former owner');
    assert.equal((await api('GET', projectPath, owner.token)).status, 403);
  } finally {
    if (server) await server.close().catch(() => {});
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* temp */ }
  }
});
