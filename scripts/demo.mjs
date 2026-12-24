#!/usr/bin/env node
// Rebuilds examples/demo-taskflow and walks through the whole local MVP:
// claim -> guard -> out-of-scope rejection -> failing check -> submit -> integrate -> land.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnCapture } from '../src/spawn-capture.mjs';

const toolkitRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(toolkitRoot, 'bin', 'agentlink.mjs');
const demoRoot = path.join(toolkitRoot, 'examples', 'demo-taskflow');
const output = [];
const tokens = [];

function log(text = '') {
  output.push(text);
  process.stdout.write(`${text}\n`);
}
function section(title) {
  log('');
  log('='.repeat(78));
  log(title);
  log('='.repeat(78));
}
function redact(text) {
  let result = String(text);
  for (const token of tokens) result = result.split(token).join('<LEASE_TOKEN>');
  return result;
}
function quoteArg(arg) {
  return /\s/.test(arg) ? JSON.stringify(arg) : arg;
}
function commandLine(args) {
  return `$ agentlink ${args.map(quoteArg).join(' ')}`;
}
function invoke(args, { json = false } = {}) {
  const finalArgs = json ? [...args, '--json'] : args;
  const result = spawnCapture(process.execPath, [cli, ...finalArgs], {
    cwd: demoRoot,
    env: { ...process.env, FORCE_COLOR: '0' },
    timeout: 120_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error && result.error.code !== 'ETIMEDOUT') throw result.error;
  let parsed;
  if (json) {
    try { parsed = JSON.parse(result.stdout); } catch (error) {
      throw new Error(`Expected JSON from CLI, got:\n${result.stdout}\n${result.stderr}\n${error.message}`);
    }
  }
  return { ...result, json: parsed };
}
function call(args, { json = false } = {}) {
  log(redact(commandLine(args)));
  const result = invoke(args, { json });
  if (result.status !== 0) {
    log(redact(result.stderr || result.stdout));
    throw new Error(`Demo step failed (${result.status}): agentlink ${args.join(' ')}`);
  }
  if (json) return result.json;
  log(redact(result.stdout.trimEnd()));
  return result.stdout;
}
function expectFailure(args, expectedCode) {
  log(redact(commandLine(args)));
  const result = invoke(args, { json: true });
  if (result.status === 0) throw new Error(`Expected failure ${expectedCode}, but command succeeded.`);
  if (result.json.error.code !== expectedCode) {
    throw new Error(`Expected ${expectedCode}, got ${result.json.error.code}: ${result.json.error.message}`);
  }
  log(redact(`Error [${result.json.error.code}]: ${result.json.error.message}`));
  return result.json.error;
}
function git(cwd, args) {
  const result = spawnCapture('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

const AUTH_INITIAL = `export function normalizeEmail(email) {
  return email.trim().toLowerCase();
}

export function register(email, role = 'member') {
  if (typeof email !== 'string' || !email.includes('@')) throw new Error('invalid email');
  return { email: normalizeEmail(email), role };
}
`;
const AUTH_GOOD = `import { ALLOWED_ROLES } from '../shared/contracts.mjs';

export function normalizeEmail(email) {
  return email.trim().toLowerCase();
}

export function register(email, role = 'member') {
  if (typeof email !== 'string' || !email.includes('@')) throw new Error('invalid email');
  if (!ALLOWED_ROLES.includes(role)) throw new Error('invalid role');
  return { email: normalizeEmail(email), role };
}
`;
const AUTH_TESTS = `import assert from 'node:assert/strict';
import { normalizeEmail, register } from '../src/auth/auth.mjs';

assert.equal(normalizeEmail('  Alice@Example.com '), 'alice@example.com');
assert.deepEqual(register('Alice@Example.com'), { email: 'alice@example.com', role: 'member' });
assert.throws(() => register('not-an-email'), /invalid email/);
console.log('auth tests passed');
`;
const AUTH_TESTS_UPDATED = `import assert from 'node:assert/strict';
import { normalizeEmail, register } from '../src/auth/auth.mjs';

assert.equal(normalizeEmail('  Alice@Example.com '), 'alice@example.com');
assert.deepEqual(register('Alice@Example.com'), { email: 'alice@example.com', role: 'member' });
assert.throws(() => register('not-an-email'), /invalid email/);
assert.throws(() => register('alice@example.com', 'superuser'), /invalid role/, 'only contract roles are accepted');
assert.deepEqual(register('Alice@Example.com', 'admin'), { email: 'alice@example.com', role: 'admin' });
console.log('auth tests passed (role rules included)');
`;
const BILLING_INITIAL = `import { CURRENCY } from '../shared/contracts.mjs';
export { CURRENCY };

export function invoiceTotal(items) {
  return items.reduce((sum, item) => sum + item.price * item.qty, 0);
}
`;
const BILLING_GOOD = `import { CURRENCY } from '../shared/contracts.mjs';
export { CURRENCY };

export function roundMoney(value) {
  return Math.round(value * 100) / 100;
}

export function invoiceTotal(items) {
  return roundMoney(items.reduce((sum, item) => sum + item.price * item.qty, 0));
}

export function formatAmount(value) {
  return \`\${CURRENCY} \${roundMoney(value).toFixed(2)}\`;
}
`;
const BILLING_TESTS = `import assert from 'node:assert/strict';
import { invoiceTotal } from '../src/billing/billing.mjs';

assert.equal(invoiceTotal([{ price: 10, qty: 2 }, { price: 2.5, qty: 4 }]), 30);
console.log('billing tests passed');
`;
const BILLING_TESTS_UPDATED = `import assert from 'node:assert/strict';
import { invoiceTotal, roundMoney, formatAmount } from '../src/billing/billing.mjs';

assert.equal(invoiceTotal([{ price: 10, qty: 2 }, { price: 2.5, qty: 4 }]), 30);
assert.equal(roundMoney(1.006), 1.01);
assert.equal(formatAmount(30), 'CNY 30.00');
console.log('billing tests passed (rounding included)');
`;

const manifest = {
  version: 1,
  project: 'taskflow-demo',
  description: 'Demo project: two owners add role validation and money rounding in parallel.',
  defaultTtlSeconds: 1800,
  checkTimeoutSeconds: 30,
  teamProfile: {
    runtime: 'DeepSeek Harness (DSH)',
    modelFamily: 'DeepSeek',
    note: 'Recorded for the work brief. Exact model snapshot pinning is not enforced by this MVP.',
  },
  members: { alice: { displayName: 'Alice (this PC)' }, bob: { displayName: 'Bob (other PC)' } },
  packages: [
    {
      id: 'auth-api',
      title: 'Role validation for registration',
      description: 'Add role validation to register(), using the shared contract as the single source of allowed roles.',
      owner: 'alice',
      write: ['src/auth/', 'tests/auth.test.mjs'],
      read: ['src/shared/', 'README.md'],
      acceptance: ['node tests/auth.test.mjs'],
      guidance: 'Read ALLOWED_ROLES from src/shared/contracts.mjs. Do not edit the shared contract yourself.',
    },
    {
      id: 'billing-api',
      title: 'Round invoice totals to cents',
      description: 'Round invoice total arithmetic to two decimal places and add a formatted amount helper.',
      owner: 'bob',
      write: ['src/billing/', 'tests/billing.test.mjs'],
      read: ['src/shared/', 'README.md'],
      acceptance: ['node tests/billing.test.mjs'],
      guidance: 'Use CURRENCY from src/shared/contracts.mjs. Billing has no dependency on auth files.',
    },
  ],
};

function writeFile(relative, content) {
  const target = path.join(demoRoot, ...relative.split('/'));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

function prepareDemo() {
  fs.rmSync(demoRoot, { recursive: true, force: true });
  fs.mkdirSync(demoRoot, { recursive: true });
  writeFile('package.json', JSON.stringify({ name: 'taskflow-demo', private: true, type: 'module' }, null, 2) + '\n');
  writeFile('agentlink.json', JSON.stringify(manifest, null, 2) + '\n');
  writeFile('README.md', '# TaskFlow demo\n\nA tiny two-module project used to demonstrate AgentLink.\n');
  writeFile('src/shared/contracts.mjs', "export const ALLOWED_ROLES = ['member', 'admin'];\nexport const CURRENCY = 'CNY';\n");
  writeFile('src/auth/auth.mjs', AUTH_INITIAL);
  writeFile('tests/auth.test.mjs', AUTH_TESTS);
  writeFile('src/billing/billing.mjs', BILLING_INITIAL);
  writeFile('tests/billing.test.mjs', BILLING_TESTS);
  git(demoRoot, ['init', '-b', 'main']);
  git(demoRoot, ['config', 'user.name', 'AgentLink Demo']);
  git(demoRoot, ['config', 'user.email', 'demo@agentlink.local']);
  git(demoRoot, ['config', 'core.autocrlf', 'false']);
  git(demoRoot, ['add', '-A']);
  git(demoRoot, ['commit', '-m', 'Initial TaskFlow demo project']);
}

try {
  log('AgentLink local MVP demo');
  log('This is a scripted tour: the edits below stand in for what two local agents would write.');
  prepareDemo();
  log(`Prepared ${path.relative(toolkitRoot, demoRoot)} (fresh Git repo, branch main).`);

  section('1. Initialize the project and inspect the empty board');
  call(['init']);
  call(['status']);

  section('2. Two owners claim disjoint packages — each gets its own worktree and lease token');
  log(commandLine(['claim', 'auth-api', '--member', 'alice', '--json']));
  const alice = invoke(['claim', 'auth-api', '--member', 'alice'], { json: true }).json;
  if (!alice.ok) throw new Error('Alice could not claim auth-api');
  tokens.push(alice.token);
  log(`→ generation ${alice.generation}; branch ${alice.branch}; worktree ${alice.worktree}`);
  log(redact(alice.brief));

  log('');
  log(commandLine(['claim', 'billing-api', '--member', 'bob', '--json']));
  const bob = invoke(['claim', 'billing-api', '--member', 'bob'], { json: true }).json;
  if (!bob.ok) throw new Error('Bob could not claim billing-api');
  tokens.push(bob.token);
  log(`→ generation ${bob.generation}; branch ${bob.branch}; worktree ${bob.worktree}`);
  log(`→ write scope: ${bob.package.write.join(', ')}; expires ${bob.lease.expiresAt}`);

  section('3. Before editing: ask the guard');
  call(['guard', 'auth-api', '--token', alice.token, '--path', 'src/auth/auth.mjs']);
  expectFailure(['guard', 'auth-api', '--token', alice.token, '--path', 'src/billing/billing.mjs'], 'OUT_OF_SCOPE');

  section('4. Simulate both agents editing in parallel');
  fs.writeFileSync(path.join(alice.worktree, 'tests', 'auth.test.mjs'), AUTH_TESTS_UPDATED, 'utf8');
  fs.writeFileSync(path.join(alice.worktree, 'src', 'auth', 'auth.mjs'), AUTH_INITIAL, 'utf8');
  fs.writeFileSync(path.join(bob.worktree, 'src', 'billing', 'billing.mjs'), BILLING_GOOD, 'utf8');
  fs.writeFileSync(path.join(bob.worktree, 'tests', 'billing.test.mjs'), BILLING_TESTS_UPDATED, 'utf8');
  log('Alice: added role tests to her worktree (implementation not fixed yet).');
  log('Bob:   added money rounding and formatting to his worktree.');
  log('Main checkout still has neither change: the work is isolated in .agentlink/worktrees/.');
  log(`main auth.mjs includes role validation? ${fs.readFileSync(path.join(demoRoot, 'src/auth/auth.mjs'), 'utf8').includes('ALLOWED_ROLES')}`);

  section('5. Out-of-scope edits are rejected even if an agent ignores the guard');
  fs.appendFileSync(path.join(alice.worktree, 'src', 'billing', 'billing.mjs'), '\n// accidental edit outside auth-api scope\n', 'utf8');
  expectFailure(['submit', 'auth-api', '--token', alice.token, '--message', 'add role validation'], 'OUT_OF_SCOPE');
  git(alice.worktree, ['checkout', '--', 'src/billing/billing.mjs']);
  log('Alice reverted her out-of-scope edit with git checkout in her worktree.');

  section('6. Acceptance checks are a hard gate');
  expectFailure(['submit', 'auth-api', '--token', alice.token, '--message', 'add role validation'], 'CHECKS_FAILED');
  fs.writeFileSync(path.join(alice.worktree, 'src', 'auth', 'auth.mjs'), AUTH_GOOD, 'utf8');
  log('Alice fixed register() to use ALLOWED_ROLES from the shared contract.');
  call(['submit', 'auth-api', '--token', alice.token, '--message', 'Add role validation using shared contract']);

  call(['submit', 'billing-api', '--token', bob.token, '--message', 'Round invoice totals and add formatAmount']);
  call(['status']);

  section('7. Integrate submitted work one commit at a time');
  call(['integrate', 'auth-api']);
  call(['integrate', 'billing-api']);
  call(['status']);

  log('');
  log('$ git log --oneline --decorate --graph --all -n 10');
  log(git(demoRoot, ['log', '--oneline', '--decorate', '--graph', '--all', '-n', '10']));
  log('');
  log('Main still points at the initial commit until the lead lands the integration branch.');

  section('8. Land the integration branch onto main and verify');
  log('$ git merge --ff-only agentlink/integration');
  git(demoRoot, ['merge', '--ff-only', 'agentlink/integration']);
  log(redact(git(demoRoot, ['log', '--oneline', '-n', '6'])));
  call(['status']);
  for (const testFile of ['tests/auth.test.mjs', 'tests/billing.test.mjs']) {
    const result = spawnCapture(process.execPath, [testFile], { cwd: demoRoot, encoding: 'utf8', timeout: 30_000 });
    log(`$ node ${testFile}  (on main after landing)\n${(result.stdout + result.stderr).trim()}`);
    if (result.status !== 0) throw new Error(`Post-landing check failed: ${testFile}`);
  }

  log('');
  log('DEMO COMPLETE — both changes landed, both acceptance scripts pass on main.');
  log(`Project to inspect: ${demoRoot}`);

  fs.mkdirSync(path.join(toolkitRoot, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(toolkitRoot, 'docs', 'demo-run.txt'), `${output.join('\n')}\n`, 'utf8');
} catch (error) {
  process.stderr.write(redact(`\nDemo failed: ${error.stack || error}\n`));
  process.exitCode = 1;
}
