#!/usr/bin/env node
// Rebuild a fresh, clean local Git project for the Studio desktop demo.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGit } from '../src/git.mjs';
import { spawnCapture } from '../src/spawn-capture.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.join(root, 'examples', 'studio-demo-project');
fs.rmSync(repo, { recursive: true, force: true });
fs.mkdirSync(repo, { recursive: true });
function write(relative, content) {
  const file = path.join(repo, ...relative.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}
write('package.json', JSON.stringify({ name: 'taskflow-studio-demo', private: true, type: 'module' }, null, 2) + '\n');
write('.gitignore', 'node_modules/\n');
write('README.md', `# TaskFlow Studio Demo

A tiny, dependency-free Node project used to demonstrate the AgentLink Studio desktop workflow.

## Demo task

Registration currently accepts any role string. The shared role contract is in \`src/shared/contracts.mjs\`.

The local verification script \`verify/auth.mjs\` expects this behavior:

- existing e-mail normalization and invalid e-mail errors stay unchanged;
- \`register(email, role)\` accepts only roles listed in \`ALLOWED_ROLES\`;
- an unknown role throws \`new Error('invalid role')\`;
- \`register('Alice@Example.com', 'admin')\` returns \`{ email: 'alice@example.com', role: 'admin' }\`.

The Agent should change only \`src/auth/\` as assigned in its work package. The verification script is read-only.
`);
write('src/shared/contracts.mjs', `export const ALLOWED_ROLES = ['member', 'admin'];
export const DEFAULT_ROLE = 'member';
export const CURRENCY = 'CNY';
`);
write('src/auth/auth.mjs', `export function normalizeEmail(email) {
  return email.trim().toLowerCase();
}

export function register(email, role = 'member') {
  if (typeof email !== 'string' || !email.includes('@')) throw new Error('invalid email');
  return { email: normalizeEmail(email), role };
}
`);
write('src/billing/billing.mjs', `import { CURRENCY } from '../shared/contracts.mjs';
export { CURRENCY };

export function invoiceTotal(items) {
  return items.reduce((sum, item) => sum + item.price * item.qty, 0);
}
`);
write('verify/auth.mjs', `import assert from 'node:assert/strict';
import { normalizeEmail, register } from '../src/auth/auth.mjs';

assert.equal(normalizeEmail('  Alice@Example.com '), 'alice@example.com');
assert.deepEqual(register('Alice@Example.com'), { email: 'alice@example.com', role: 'member' });
assert.throws(() => register('not-an-email'), /invalid email/);
assert.throws(() => register('alice@example.com', 'superuser'), /invalid role/);
assert.deepEqual(register('Alice@Example.com', 'admin'), { email: 'alice@example.com', role: 'admin' });
console.log('auth acceptance passed');
`);
write('verify/billing.mjs', `import assert from 'node:assert/strict';
import { invoiceTotal } from '../src/billing/billing.mjs';
assert.equal(invoiceTotal([{ price: 10, qty: 2 }, { price: 2.5, qty: 4 }]), 30);
console.log('billing acceptance passed');
`);
write('tests/auth.test.mjs', `import assert from 'node:assert/strict';
import { normalizeEmail, register } from '../src/auth/auth.mjs';
assert.equal(normalizeEmail('  Alice@Example.com '), 'alice@example.com');
assert.deepEqual(register('Alice@Example.com'), { email: 'alice@example.com', role: 'member' });
assert.throws(() => register('not-an-email'), /invalid email/);
console.log('auth unit tests passed');
`);

runGit(repo, ['init', '-b', 'main']);
runGit(repo, ['config', 'user.name', 'TaskFlow Demo']);
runGit(repo, ['config', 'user.email', 'demo@taskflow.local']);
runGit(repo, ['config', 'core.autocrlf', 'false']);
runGit(repo, ['add', '-A']);
runGit(repo, ['commit', '-m', 'Initial TaskFlow demo project (before role validation)']);
console.log(`Created fresh Studio demo project at ${repo}`);
console.log('Baseline verification (expected to fail before the Agent does its work):');
const base = spawnCapture(process.execPath, [path.join(repo, 'verify', 'auth.mjs')], { encoding: 'utf8', windowsHide: true });
console.log(`exit ${base.status}: ${(base.stderr || base.stdout).split(/\r?\n/).slice(0, 4).join(' | ').slice(0, 260)}`);
