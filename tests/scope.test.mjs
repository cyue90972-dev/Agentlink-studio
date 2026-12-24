import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeScope, scopesOverlap, scopeCoversPath, normalizeRepoPath } from '../src/scope.mjs';
import { validateManifest } from '../src/manifest.mjs';
import { baseManifest } from './helpers.mjs';

test('scope grammar: exact file and directory subtree only', () => {
  assert.equal(normalizeScope('src/auth/'), 'src/auth/');
  assert.equal(normalizeScope('src\\auth\\'), 'src/auth/');
  assert.equal(normalizeScope('./README.md'), 'README.md');
  assert.equal(normalizeRepoPath('src\\auth\\\\login.js'), 'src/auth/login.js');

  assert.ok(scopesOverlap('src/auth/', 'src/auth/login.js'));
  assert.ok(scopesOverlap('src/auth/', 'src/auth/'));
  assert.ok(scopesOverlap('src/auth/', 'src/'));
  assert.ok(scopesOverlap('src/auth/Login.js', 'SRC/AUTH/login.js'));
  assert.ok(!scopesOverlap('src/auth/', 'src/authx/login.js'));
  assert.ok(!scopesOverlap('src/auth/login.js', 'src/auth/logout.js'));
  assert.ok(scopeCoversPath('src/auth/', 'src/auth/deep/file.js'));
  assert.ok(!scopeCoversPath('src/auth/', 'src/auth'));

  for (const bad of ['../outside', '/etc/passwd', 'C:\\secret.txt', '', 'agentlink.json', '.git/config', '.agentlink/state.json']) {
    assert.throws(() => normalizeScope(bad), (error) => error.code === 'INVALID_MANIFEST', bad);
  }
});

test('manifest validation rejects overlapping ownership and unknown owners', () => {
  const manifest = baseManifest();
  manifest.packages[1].write.push('src/auth/');
  assert.throws(() => validateManifest(manifest), /write scopes overlap/);

  const unknownOwner = baseManifest();
  unknownOwner.packages[0].owner = 'carol';
  assert.throws(() => validateManifest(unknownOwner), /not a member/);

  const missingWrite = baseManifest();
  delete missingWrite.packages[0].write;
  assert.throws(() => validateManifest(missingWrite), /expected a non-empty array/);

  const duplicate = baseManifest();
  duplicate.packages[1].id = 'auth-api';
  assert.throws(() => validateManifest(duplicate), /duplicate package id/);

  const normalized = validateManifest(baseManifest());
  assert.equal(normalized.packages.length, 2);
  assert.equal(normalized.defaultTtlSeconds, 1800);
  assert.equal(normalized.members.alice.displayName, 'Alice');
});
