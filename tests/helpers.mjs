import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnCapture } from '../src/spawn-capture.mjs';

export const TOOLKIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CLI = path.join(TOOLKIT_ROOT, 'bin', 'agentlink.mjs');

export const AUTH_INITIAL = `export function normalizeEmail(email) {
  return email.trim().toLowerCase();
}

export function register(email, role = 'member') {
  if (typeof email !== 'string' || !email.includes('@')) throw new Error('invalid email');
  return { email: normalizeEmail(email), role };
}
`;

export const AUTH_GOOD = `const ROLES = new Set(['member', 'admin']);

export function normalizeEmail(email) {
  return email.trim().toLowerCase();
}

export function register(email, role = 'member') {
  if (typeof email !== 'string' || !email.includes('@')) throw new Error('invalid email');
  if (!ROLES.has(role)) throw new Error('invalid role');
  return { email: normalizeEmail(email), role };
}
`;

export const BILLING_INITIAL = `export function invoiceTotal(items) {
  return items.reduce((sum, item) => sum + item.price * item.qty, 0);
}
`;

export const BILLING_GOOD = `export function roundMoney(value) {
  return Math.round(value * 100) / 100;
}

export function invoiceTotal(items) {
  return roundMoney(items.reduce((sum, item) => sum + item.price * item.qty, 0));
}
`;

export const AUTH_TEST = `import assert from 'node:assert/strict';
import { normalizeEmail, register } from '../src/auth/auth.mjs';

assert.equal(normalizeEmail('  Alice@Example.COM '), 'alice@example.com', 'normalizeEmail must trim and lowercase');
assert.deepEqual(register('Alice@Example.com'), { email: 'alice@example.com', role: 'member' });
assert.throws(() => register('not-an-email'), /invalid email/);
console.log('auth tests passed');
`;

export const BILLING_TEST = `import assert from 'node:assert/strict';
import { invoiceTotal } from '../src/billing/billing.mjs';

assert.equal(invoiceTotal([{ price: 10, qty: 2 }, { price: 2.5, qty: 4 }]), 30, 'invoiceTotal should sum price times quantity');
console.log('billing tests passed');
`;

export function baseManifest() {
  return {
    version: 1,
    project: 'agentlink-test-project',
    description: 'Fixture project for local coordination tests.',
    defaultTtlSeconds: 1800,
    checkTimeoutSeconds: 30,
    members: { alice: { displayName: 'Alice' }, bob: { displayName: 'Bob' } },
    packages: [
      {
        id: 'auth-api',
        title: 'Auth API',
        description: 'Registration with email normalisation and roles.',
        owner: 'alice',
        write: ['src/auth/', 'tests/auth.test.mjs'],
        read: ['src/shared/'],
        acceptance: ['node tests/auth.test.mjs'],
      },
      {
        id: 'billing-api',
        title: 'Billing API',
        owner: 'bob',
        write: ['src/billing/', 'tests/billing.test.mjs'],
        read: ['src/shared/'],
        acceptance: ['node tests/billing.test.mjs'],
      },
    ],
  };
}

export function fixtureFiles(manifest) {
  return {
    'package.json': JSON.stringify({ name: 'agentlink-test-project', private: true, type: 'module' }, null, 2) + '\n',
    'agentlink.json': JSON.stringify(manifest, null, 2) + '\n',
    'README.md': '# Fixture\n',
    'src/auth/auth.mjs': AUTH_INITIAL,
    'src/auth/helpers.mjs': 'export const authVersion = 1;\n',
    'src/billing/billing.mjs': BILLING_INITIAL,
    'src/shared/constants.mjs': "export const CURRENCY = 'CNY';\n",
    'tests/auth.test.mjs': AUTH_TEST,
    'tests/billing.test.mjs': BILLING_TEST,
  };
}

export function writeFiles(root, files) {
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, ...relative.split('/'));
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }
}

export function git(cwd, args, options = {}) {
  const result = spawnCapture('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
    ...options,
  });
  if (result.status !== 0 && !options.allowFailure) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

export function createFixture({ manifest = baseManifest(), extraFiles = {}, filesOverride = {} } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'agentlink-test-'));
  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.name', 'AgentLink Test']);
  git(root, ['config', 'user.email', 'agentlink-test@example.invalid']);
  git(root, ['config', 'core.autocrlf', 'false']);
  writeFiles(root, { ...fixtureFiles(manifest), ...extraFiles, ...filesOverride });
  git(root, ['add', '-A']);
  git(root, ['commit', '-m', 'Initial fixture commit']);
  return root;
}

export function read(root, relative) {
  return readFileSync(path.join(root, ...relative.split('/')), 'utf8');
}

export function exists(root, relative) {
  return existsSync(path.join(root, ...relative.split('/')));
}

export function runCli(cwd, args, options = {}) {
  const result = spawnCapture(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: options.timeoutMs ?? 60_000,
    env: { ...process.env, ...(options.env ?? {}) },
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error,
  };
}

export function cliJson(cwd, args, options = {}) {
  const result = runCli(cwd, [...args, '--json'], options);
  let json;
  try {
    json = JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(`CLI did not return JSON (status ${result.status}):\nstdout: ${result.stdout}\nstderr: ${result.stderr}\n${error.message}`);
  }
  return { ...result, json };
}

export function must(cwd, args, options = {}) {
  const result = runCli(cwd, args, options);
  if (result.status !== 0) {
    throw new Error(`CLI ${args.join(' ')} failed (${result.status}):\n${result.stderr}\n${result.stdout}`);
  }
  return result;
}

export function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function removeDir(root) {
  rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
}
