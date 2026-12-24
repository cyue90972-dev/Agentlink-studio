/** Local-only coordination state (leases, submissions, history) with a simple cross-process lock. */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AgentLinkError } from './errors.mjs';

export const AGENTLINK_DIR = '.agentlink';
export const STATE_VERSION = 1;
export const WORKTREES_DIR = '.agentlink/worktrees';
export const INTEGRATION_WORKTREE = '.agentlink/integration';

export function agentlinkDir(root) {
  return path.join(root, AGENTLINK_DIR);
}
export function statePath(root) {
  return path.join(root, AGENTLINK_DIR, 'state.json');
}
export function lockPath(root) {
  return path.join(root, AGENTLINK_DIR, 'lock');
}
export function worktreePath(root, relative) {
  return path.join(root, ...relative.split('/'));
}

export function ensureStateDirs(root) {
  fs.mkdirSync(path.join(root, ...WORKTREES_DIR.split('/')), { recursive: true });
}

export function newPackageState() {
  return { generation: 0, status: 'idle', lease: null, submission: null, history: [] };
}

export function loadState(root) {
  const file = statePath(root);
  if (!fs.existsSync(file)) {
    throw new AgentLinkError(
      'NOT_INITIALIZED',
      `AgentLink is not initialized in ${root} (missing .agentlink/state.json). Run "agentlink init" from the project root.`,
    );
  }
  let state;
  try {
    state = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new AgentLinkError('STATE_CORRUPT', `Cannot parse .agentlink/state.json: ${error.message}`);
  }
  if (state?.version !== STATE_VERSION || typeof state.packages !== 'object' || state.packages === null
      || typeof state.integrationBranch !== 'string' || typeof state.baseBranch !== 'string') {
    throw new AgentLinkError('STATE_CORRUPT', 'Unsupported or damaged .agentlink/state.json. Delete it and re-run init to rebuild local coordination state.');
  }
  return state;
}

/** Add empty records for newly defined packages without discarding old history. */
export function ensurePackageRecords(state, manifest) {
  let changed = false;
  for (const pkg of manifest.packages) {
    if (!state.packages[pkg.id]) {
      state.packages[pkg.id] = newPackageState();
      changed = true;
    }
  }
  return changed;
}

export function saveState(root, state) {
  const file = statePath(root);
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  fs.renameSync(temp, file);
}

export function recordEvent(record, event) {
  record.history.push({ at: new Date().toISOString(), ...event });
  if (record.history.length > 200) record.history.splice(0, record.history.length - 200);
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function lockIsStale(lockDir) {
  let stat;
  try {
    stat = fs.statSync(lockDir);
  } catch {
    return false;
  }
  const ownerFile = path.join(lockDir, 'owner.json');
  let owner;
  try {
    owner = JSON.parse(fs.readFileSync(ownerFile, 'utf8'));
  } catch {
    return Date.now() - stat.mtimeMs > 2_000;
  }
  if (Number.isInteger(owner.pid) && !processAlive(owner.pid)) return true;
  return false;
}

/**
 * Run a synchronous state mutation under an exclusive per-project lock.
 * The lock is released even on throw; a crashed holder is detected by PID.
 */
export function withStateLock(root, fn, options = {}) {
  fs.mkdirSync(agentlinkDir(root), { recursive: true });
  const dir = lockPath(root);
  const token = randomUUID();
  const timeoutMs = options.timeoutMs ?? Number(process.env.AGENTLINK_LOCK_TIMEOUT_MS || 120_000);
  const deadline = Date.now() + timeoutMs;
  let held = false;

  while (!held) {
    try {
      fs.mkdirSync(dir);
      held = true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (lockIsStale(dir)) {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* another waiter won the race */ }
        continue;
      }
      if (Date.now() >= deadline) {
        throw new AgentLinkError(
          'LOCK_TIMEOUT',
          'Another AgentLink operation is still in progress for this project. Wait for it to finish, or check for a stuck .agentlink/lock.',
        );
      }
      sleepSync(40 + Math.floor(Math.random() * 40));
    }
  }

  try {
    fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify({ pid: process.pid, token, at: new Date().toISOString() }), 'utf8');
    return fn();
  } finally {
    try {
      const owner = JSON.parse(fs.readFileSync(path.join(dir, 'owner.json'), 'utf8'));
      if (owner.token === token) fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // The owner file is gone or was never written; never remove another holder's lock.
    }
  }
}

/** Public lease view for status output. Never expose the bearer token here. */
export function publicLease(lease, nowMs) {
  if (!lease) return null;
  const expiresMs = Date.parse(lease.expiresAt);
  return {
    member: lease.member,
    generation: lease.generation,
    claimedAt: lease.claimedAt,
    expiresAt: lease.expiresAt,
    ttlSeconds: lease.ttlSeconds,
    branch: lease.branch,
    worktree: lease.worktree,
    baseCommit: lease.baseCommit,
    expired: !(expiresMs > nowMs),
    remainingSeconds: Math.max(0, Math.ceil((expiresMs - nowMs) / 1000)),
  };
}
