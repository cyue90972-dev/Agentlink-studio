import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  AUTH_GOOD, createFixture, cliJson, read, removeDir, sleepSync,
} from './helpers.mjs';

test('renew extends a live lease; release frees the package for a newer generation', () => {
  const repo = createFixture();
  try {
    cliJson(repo, ['init']);
    const first = cliJson(repo, ['claim', 'auth-api', '--member', 'alice', '--ttl', '60']);
    assert.equal(first.status, 0, first.stderr);
    const firstExpires = Date.parse(first.json.lease.expiresAt);

    const renewed = cliJson(repo, ['renew', 'auth-api', '--token', first.json.token, '--ttl', '120']);
    assert.equal(renewed.status, 0, renewed.stderr);
    assert.ok(Date.parse(renewed.json.lease.expiresAt) > firstExpires);
    assert.equal(renewed.json.lease.generation, 1);

    let result = cliJson(repo, ['renew', 'auth-api', '--token', 'not-the-token', '--ttl', '120']);
    assert.equal(result.json.error.code, 'INVALID_TOKEN');

    result = cliJson(repo, ['release', 'auth-api', '--token', 'not-the-token']);
    assert.equal(result.json.error.code, 'INVALID_TOKEN');

    const released = cliJson(repo, ['release', 'auth-api', '--token', first.json.token]);
    assert.equal(released.status, 0, released.stderr);
    assert.equal(cliJson(repo, ['status']).json.packages[0].state, 'idle');
    assert.equal(cliJson(repo, ['guard', 'auth-api', '--token', first.json.token, '--path', 'src/auth/auth.mjs']).json.error.code, 'NO_ACTIVE_LEASE');

    const second = cliJson(repo, ['claim', 'auth-api', '--member', 'alice']);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.json.generation, 2);
    assert.match(second.json.worktree.replaceAll('\\', '/'), /auth-api-g2$/);
    assert.notEqual(second.json.token, first.json.token);
    assert.equal(cliJson(repo, ['guard', 'auth-api', '--token', first.json.token, '--path', 'src/auth/auth.mjs']).json.error.code, 'INVALID_TOKEN');
    assert.equal(cliJson(repo, ['guard', 'auth-api', '--token', second.json.token, '--path', 'src/auth/auth.mjs']).status, 0);
  } finally {
    removeDir(repo);
  }
});

test('an expired lease cannot submit, and reclaiming creates a fenced next generation', () => {
  const repo = createFixture();
  try {
    cliJson(repo, ['init']);
    const first = cliJson(repo, ['claim', 'auth-api', '--member', 'alice', '--ttl', '0.5']);
    assert.equal(first.status, 0, first.stderr);
    const oldWorktreeFile = path.join(first.json.worktree, 'src', 'auth', 'auth.mjs');
    writeFileSync(oldWorktreeFile, AUTH_GOOD, 'utf8');
    sleepSync(800);

    let status = cliJson(repo, ['status']);
    assert.equal(status.json.packages[0].state, 'expired');
    assert.equal(status.json.packages[0].lease.expired, true);
    assert.equal(cliJson(repo, ['renew', 'auth-api', '--token', first.json.token]).json.error.code, 'LEASE_EXPIRED');
    assert.equal(cliJson(repo, ['guard', 'auth-api', '--token', first.json.token, '--path', 'src/auth/auth.mjs']).json.error.code, 'LEASE_EXPIRED');
    assert.equal(cliJson(repo, ['submit', 'auth-api', '--token', first.json.token]).json.error.code, 'LEASE_EXPIRED');

    // The stale worktree is preserved for recovery, but its token is fenced off once a new lease is issued.
    assert.equal(read(first.json.worktree, 'src/auth/auth.mjs'), AUTH_GOOD);
    const second = cliJson(repo, ['claim', 'auth-api', '--member', 'alice', '--ttl', '60']);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.json.generation, 2);
    assert.equal(read(second.json.worktree, 'src/auth/auth.mjs'), read(repo, 'src/auth/auth.mjs'), 'a fresh generation gets a clean checkout');
    assert.equal(read(first.json.worktree, 'src/auth/auth.mjs'), AUTH_GOOD, 'the expired worktree is not deleted');
    assert.equal(cliJson(repo, ['guard', 'auth-api', '--token', first.json.token, '--path', 'src/auth/auth.mjs']).json.error.code, 'INVALID_TOKEN');
    assert.equal(cliJson(repo, ['submit', 'auth-api', '--token', second.json.token]).json.error.code, 'NOTHING_TO_SUBMIT');
    status = cliJson(repo, ['status']);
    assert.equal(status.json.packages[0].state, 'claimed');
    assert.equal(status.json.packages[0].lease.generation, 2);
  } finally {
    removeDir(repo);
  }
});
