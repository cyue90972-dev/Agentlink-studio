import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, _internals } from '../dsh/index.js';

const { validateArgs, buildCliArgs, PARAMETERS, OUTPUT_SCHEMA } = _internals;

test('DSH adapter exposes an agentlink tool and skill with a strict action schema', () => {
  let tool;
  let skill;
  const ctx = {
    tools: { register(definition) { tool = definition; return () => {}; } },
    skills: { register(definition) { skill = definition; return () => {}; } },
    workingDirectory: { async ensure() { return process.cwd(); } },
  };
  apply(ctx);
  assert.equal(tool.name, 'agentlink');
  assert.equal(typeof tool.execute, 'function');
  assert.equal(typeof tool.output.render, 'function');
  assert.deepEqual(tool.output.render({}, { ok: true, message: 'hello' }), [{ type: 'text', text: 'hello' }]);
  assert.equal(PARAMETERS.type, 'object');
  assert.equal(PARAMETERS.additionalProperties, false);
  assert.deepEqual(PARAMETERS.required, ['action']);
  assert.deepEqual(PARAMETERS.properties.action.enum, ['status', 'claim', 'brief', 'guard', 'renew', 'release', 'submit', 'integrate']);
  assert.equal(OUTPUT_SCHEMA.additionalProperties, false);
  assert.deepEqual(OUTPUT_SCHEMA.required, ['ok', 'message']);
  assert.equal(skill.name, 'agentlink');
  assert.match(skill.content, /action: "guard"/);
  assert.match(skill.content, /不要修改主 checkout/);
});

test('DSH adapter validates and maps tool arguments to CLI flags', () => {
  const claimed = validateArgs({ action: 'claim', package: 'auth-api', member: 'alice', ttlSeconds: 60, project: 'examples/demo-taskflow' });
  assert.deepEqual(buildCliArgs(claimed), ['claim', 'auth-api', '--member', 'alice', '--ttl', '60']);
  assert.equal(claimed.project, 'examples/demo-taskflow');

  const guarded = validateArgs({ action: 'guard', package: 'auth-api', token: 'abc', paths: ['src/auth/a.mjs', 'src/auth/b.mjs'] });
  assert.deepEqual(buildCliArgs(guarded), ['guard', 'auth-api', '--token', 'abc', '--path', 'src/auth/a.mjs', '--path', 'src/auth/b.mjs']);

  const submitted = validateArgs({ action: 'submit', package: 'auth-api', token: 'abc', message: 'done' });
  assert.deepEqual(buildCliArgs(submitted), ['submit', 'auth-api', '--token', 'abc', '--message', 'done']);
  assert.deepEqual(buildCliArgs(validateArgs({ action: 'status' })), ['status']);
  assert.deepEqual(buildCliArgs(validateArgs({ action: 'integrate', package: 'auth-api' })), ['integrate', 'auth-api']);

  assert.throws(() => validateArgs({ action: 'status', extra: 1 }), /unknown argument/);
  assert.throws(() => validateArgs({ action: 'claim', package: 'auth-api' }), /needs "member"/);
  assert.throws(() => validateArgs({ action: 'guard', package: 'auth-api', token: 'abc' }), /needs "paths"/);
  assert.throws(() => validateArgs({ action: 'guard', package: 'auth-api', token: 'abc', paths: [] }), /non-empty array/);
  assert.throws(() => validateArgs({ action: 'claim', package: 'auth-api', member: 'alice', ttlSeconds: -1 }), /positive number/);
  assert.throws(() => validateArgs({ action: 'drop-everything' }), /must be one of/);
});
