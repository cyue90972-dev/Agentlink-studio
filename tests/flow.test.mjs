import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import {
  AUTH_GOOD, AUTH_INITIAL, BILLING_GOOD, createFixture, cliJson, must, git,
  read, removeDir,
} from './helpers.mjs';

test('two owners claim, edit, get gated, submit and integrate without touching each other', () => {
  const repo = createFixture();
  try {
    const init = cliJson(repo, ['init']);
    assert.equal(init.status, 0, init.stderr);
    assert.equal(init.json.ok, true);
    assert.equal(init.json.alreadyInitialized, false);
    assert.equal(init.json.integrationBranch, 'agentlink/integration');
    assert.equal(git(repo, ['status', '--porcelain']), '', '.agentlink must be excluded from Git status');
    assert.match(read(repo, '.git/info/exclude'), /\.agentlink\//);
    assert.equal(cliJson(repo, ['init']).json.alreadyInitialized, true);

    let status = cliJson(repo, ['status']);
    assert.equal(status.status, 0);
    assert.deepEqual(status.json.packages.map((p) => p.state), ['idle', 'idle']);

    let result = cliJson(repo, ['claim', 'auth-api', '--member', 'bob']);
    assert.equal(result.status, 1);
    assert.equal(result.json.error.code, 'NOT_OWNER');

    const alice = cliJson(repo, ['claim', 'auth-api', '--member', 'alice']);
    assert.equal(alice.status, 0, alice.stderr);
    assert.match(alice.json.token, /^[A-Za-z0-9_-]{20,}$/);
    assert.match(alice.json.worktree.replaceAll('\\', '/'), /\.agentlink\/worktrees\/auth-api-g1$/);
    assert.ok(existsSync(path.join(alice.json.worktree, 'src', 'auth', 'auth.mjs')));
    assert.equal(read(repo, 'src/auth/auth.mjs'), AUTH_INITIAL, 'claim must not change the main checkout');

    const bob = cliJson(repo, ['claim', 'billing-api', '--member', 'bob']);
    assert.equal(bob.status, 0, bob.stderr);
    assert.match(bob.json.brief, /AgentLink work brief/);
    assert.match(bob.json.brief, /billing-api/);
    assert.ok(bob.json.token !== alice.json.token);

    result = cliJson(repo, ['claim', 'auth-api', '--member', 'alice']);
    assert.equal(result.status, 1);
    assert.equal(result.json.error.code, 'ALREADY_CLAIMED');

    status = cliJson(repo, ['status']);
    assert.equal(status.json.packages.find((p) => p.id === 'auth-api').state, 'claimed');
    assert.equal(status.json.packages.find((p) => p.id === 'auth-api').lease.member, 'alice');
    assert.equal(Object.hasOwn(status.json.packages[0].lease, 'token'), false, 'status must never expose tokens');

    result = cliJson(repo, ['guard', 'auth-api', '--token', alice.json.token, '--path', 'src/auth/new-file.mjs']);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.json.allowed, ['src/auth/new-file.mjs']);

    result = cliJson(repo, ['guard', 'auth-api', '--token', alice.json.token, '--path', 'src/billing/billing.mjs']);
    assert.equal(result.status, 1);
    assert.equal(result.json.error.code, 'OUT_OF_SCOPE');
    assert.equal(result.json.error.details.denied[0].owner, 'billing-api');

    // Simulate the exact failure mode this prototype exists to stop: Alice reaches into Bob's region.
    const aliceAuth = path.join(alice.json.worktree, 'src', 'auth', 'auth.mjs');
    const aliceBilling = path.join(alice.json.worktree, 'src', 'billing', 'billing.mjs');
    writeFileSync(aliceAuth, AUTH_GOOD, 'utf8');
    writeFileSync(aliceBilling, `${read(alice.json.worktree, 'src/billing/billing.mjs')}// accidental cross-boundary edit\n`, 'utf8');
    result = cliJson(repo, ['submit', 'auth-api', '--token', alice.json.token, '--message', 'add role validation']);
    assert.equal(result.status, 1);
    assert.equal(result.json.error.code, 'OUT_OF_SCOPE');
    assert.deepEqual(result.json.error.details.violations.map((v) => v.path), ['src/billing/billing.mjs']);
    assert.equal(cliJson(repo, ['status']).json.packages[0].state, 'claimed');
    git(alice.json.worktree, ['checkout', '--', 'src/billing/billing.mjs']);

    // A failing acceptance check is also a hard gate.
    writeFileSync(aliceAuth, AUTH_INITIAL.replace('return email.trim().toLowerCase();', 'return email;'), 'utf8');
    result = cliJson(repo, ['submit', 'auth-api', '--token', alice.json.token]);
    assert.equal(result.status, 1);
    assert.equal(result.json.error.code, 'CHECKS_FAILED');
    assert.equal(result.json.error.details.packageId, 'auth-api');
    assert.match(result.json.error.details.output, /normalizeEmail/);
    assert.equal(cliJson(repo, ['status']).json.packages[0].state, 'claimed');

    writeFileSync(aliceAuth, AUTH_GOOD, 'utf8');
    const submitted = cliJson(repo, ['submit', 'auth-api', '--token', alice.json.token, '--message', 'Add role validation']);
    assert.equal(submitted.status, 0, submitted.stderr);
    assert.equal(submitted.json.checks.length, 1);
    assert.deepEqual(submitted.json.changedFiles, ['src/auth/auth.mjs']);
    assert.equal(submitted.json.commit.length, 40);
    assert.match(submitted.json.changedFiles.join('\n'), /src\/auth\/auth\.mjs/);

    result = cliJson(repo, ['guard', 'auth-api', '--token', alice.json.token, '--path', 'src/auth/auth.mjs']);
    assert.equal(result.status, 1);
    assert.equal(result.json.error.code, 'NO_ACTIVE_LEASE');

    const integratedAlice = cliJson(repo, ['integrate', 'auth-api']);
    assert.equal(integratedAlice.status, 0, integratedAlice.stderr);
    assert.match(git(repo, ['show', 'agentlink/integration:src/auth/auth.mjs']), /ROLES/);
    assert.doesNotMatch(git(repo, ['show', 'main:src/auth/auth.mjs']), /ROLES/, 'main must not change until landing');
    assert.equal(cliJson(repo, ['integrate', 'auth-api']).json.error.code, 'NOT_SUBMITTED');

    // Bob was working in parallel from the old integration base. His disjoint scope still merges cleanly.
    writeFileSync(path.join(bob.json.worktree, 'src', 'billing', 'billing.mjs'), BILLING_GOOD, 'utf8');
    const submittedBob = cliJson(repo, ['submit', 'billing-api', '--token', bob.json.token, '--message', 'Round invoice totals to cents']);
    assert.equal(submittedBob.status, 0, submittedBob.stderr);
    const integratedBob = cliJson(repo, ['integrate', 'billing-api']);
    assert.equal(integratedBob.status, 0, integratedBob.stderr);

    status = cliJson(repo, ['status']);
    assert.deepEqual(status.json.packages.map((p) => p.state), ['integrated', 'integrated']);
    assert.ok(status.json.integrationAhead > 0);
    assert.equal(status.json.integrationBehind, 0);
    assert.match(git(repo, ['show', 'agentlink/integration:src/auth/auth.mjs']), /ROLES/);
    assert.match(git(repo, ['show', 'agentlink/integration:src/billing/billing.mjs']), /roundMoney/);

    git(repo, ['merge', '--ff-only', 'agentlink/integration']);
    assert.equal(read(repo, 'src/auth/auth.mjs'), AUTH_GOOD);
    assert.equal(read(repo, 'src/billing/billing.mjs'), BILLING_GOOD);
    assert.equal(cliJson(repo, ['status']).json.integrationAhead, 0);
    assert.equal(git(repo, ['status', '--porcelain']), '');
  } finally {
    removeDir(repo);
  }
});
