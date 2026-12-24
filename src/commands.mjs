/** Core operations behind the CLI and (indirectly) the DSH adapter. */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { AgentLinkError } from './errors.mjs';
import { loadManifest, packageById, validateManifest } from './manifest.mjs';
import {
  branchExists, countAheadBehind, currentBranch, dirtyFiles, ensureInfoExclude,
  findWorktreeForBranch, getWorktrees, isGitRepository, revParse, runGit,
} from './git.mjs';
import {
  ensureStateDirs, ensurePackageRecords, loadState, newPackageState, publicLease,
  recordEvent, saveState, withStateLock, worktreePath, WORKTREES_DIR, INTEGRATION_WORKTREE,
} from './state.mjs';
import { ownerOfPath, scopeCoversPath, isUnsafeRepoPath } from './scope.mjs';
import { resolveGuardPath } from './project.mjs';
import { buildBrief } from './brief.mjs';
import { spawnCapture } from './spawn-capture.mjs';

export const INTEGRATION_BRANCH = 'agentlink/integration';
const MAX_MESSAGE_LENGTH = 5000;

function nowIso(nowMs) {
  return new Date(nowMs).toISOString();
}

function context(root) {
  const manifest = loadManifest(root);
  const state = loadState(root);
  ensurePackageRecords(state, manifest);
  return { manifest, state };
}

function readPackageRecord(manifest, state, packageId) {
  const pkg = packageById(manifest, packageId);
  if (!state.packages[packageId]) state.packages[packageId] = newPackageState();
  return { pkg, rec: state.packages[packageId] };
}

function checkTtl(value, label = 'ttl') {
  if (!Number.isFinite(value) || value <= 0) {
    throw new AgentLinkError('INVALID_USAGE', `${label} must be a positive number of seconds.`);
  }
  if (value > 30 * 24 * 3600) {
    throw new AgentLinkError('INVALID_USAGE', `${label} cannot exceed 30 days.`);
  }
  return value;
}

function requireLease(rec, token, nowMs, packageId) {
  if (typeof token !== 'string' || token.length === 0) {
    throw new AgentLinkError('INVALID_USAGE', 'This operation needs the lease token printed by "claim" (pass --token or set AGENTLINK_TOKEN).');
  }
  if (!rec.lease) {
    let suffix = 'No lease is active for this package.';
    if (rec.status === 'submitted') suffix = 'The package was already submitted and is waiting for integration.';
    if (rec.status === 'integrated') suffix = 'The package is already integrated.';
    throw new AgentLinkError('NO_ACTIVE_LEASE', `${suffix} Claim the package again to get a new lease.`);
  }
  if (rec.lease.token !== token) {
    throw new AgentLinkError('INVALID_TOKEN', 'The lease token does not match the active lease. Use the token printed by the latest claim; tokens from older generations are invalid.');
  }
  if (Date.parse(rec.lease.expiresAt) <= nowMs) {
    throw new AgentLinkError(
      'LEASE_EXPIRED',
      `The lease for "${packageId}" expired at ${rec.lease.expiresAt}. Re-claim the package to get generation ${rec.generation + 1} in a fresh worktree; changes in the expired worktree are kept but cannot be submitted.`,
      { expiresAt: rec.lease.expiresAt, worktree: rec.lease.worktree },
    );
  }
  return rec.lease;
}

function scopeDeniedError(manifest, pkg, paths, prefix = 'Only paths in the package write scope may change.') {
  const violations = paths.map((filePath) => {
    const owner = ownerOfPath(manifest, filePath);
    return { path: filePath, ...(owner ? { owner: owner.id } : {}) };
  });
  const lines = violations.map((item) => `  - ${item.path}${item.owner ? ` (owned by "${item.owner}")` : ' (not owned by any package)'}`);
  const message = `${prefix}\n${lines.join('\n')}\nPackage "${pkg.id}" write scope: ${pkg.write.join(', ')}. Revert these changes or ask the owner to take them through a separate package.`;
  return new AgentLinkError('OUT_OF_SCOPE', message, { packageId: pkg.id, write: pkg.write, violations });
}

function diffNames(cwd, args) {
  const result = runGit(cwd, ['diff', '--name-only', '-z', '--no-renames', ...args]);
  return result.stdout.split('\0').filter((name) => name.length > 0);
}

function assertSafeTreeDiff(cwd, args) {
  const result = runGit(cwd, ['diff', '--raw', '-z', '--no-renames', ...args]);
  const parts = result.stdout.split('\0').filter((name) => name.length > 0);
  const unsafe = [];
  for (let i = 0; i < parts.length; i += 2) {
    const meta = parts[i] || '';
    const filePath = parts[i + 1] || '';
    const match = /^:([0-7]{6})\s+([0-7]{6})\s+[0-9a-fA-F]+\s+[0-9a-fA-F]+\s+([A-Z])/.exec(meta);
    const newMode = match ? match[2] : '';
    const status = match ? match[3] : '';
    if (status !== 'D') {
      if (newMode === '120000') unsafe.push(`${filePath} (symlink 120000 not allowed)`);
      else if (newMode === '160000') unsafe.push(`${filePath} (submodule 160000 not allowed)`);
    }
    const pathIssue = isUnsafeRepoPath(filePath);
    if (pathIssue) unsafe.push(`${filePath} (${pathIssue})`);
  }
  if (unsafe.length > 0) {
    throw new AgentLinkError('UNSAFE_GIT_ENTRY', `Submission rejected: disallowed Git tree entries (${unsafe.join('; ')}).`, { unsafe });
  }
}

function summarizeChecks(checks) {
  if (!checks || checks.length === 0) return '';
  return `${checks.length}/${checks.length} acceptance checks passed`;
}

function short(sha) {
  return sha ? sha.slice(0, 12) : '';
}

export function initProject(root) {
  const manifest = loadManifest(root);
  if (!isGitRepository(root)) {
    throw new AgentLinkError('NOT_GIT_REPOSITORY', `${root} is not a Git repository. Run "git init" and make an initial commit first.`);
  }
  const head = revParse(root, 'HEAD');
  if (!head) throw new AgentLinkError('NO_COMMITS', 'The repository has no commits yet.');
  const baseBranch = currentBranch(root);
  if (!baseBranch) {
    throw new AgentLinkError('DETACHED_HEAD', 'Checkout a branch before initializing AgentLink (a detached HEAD has no landing branch).');
  }
  ensureStateDirs(root);
  ensureInfoExclude(root, ['.agentlink/']);

  return withStateLock(root, () => {
    const exists = fs.existsSync(path.join(root, '.agentlink', 'state.json'));
    if (exists) {
      const state = loadState(root);
      const changed = ensurePackageRecords(state, manifest);
      if (changed) saveState(root, state);
      return {
        project: manifest.project,
        root,
        alreadyInitialized: true,
        baseBranch: state.baseBranch,
        integrationBranch: state.integrationBranch,
        packages: manifest.packages.length,
        manifest,
      };
    }

    if (!branchExists(root, INTEGRATION_BRANCH)) {
      runGit(root, ['branch', INTEGRATION_BRANCH, head]);
    }
    const state = {
      version: 1,
      createdAt: nowIso(Date.now()),
      baseBranch,
      integrationBranch: INTEGRATION_BRANCH,
      packages: {},
    };
    for (const pkg of manifest.packages) state.packages[pkg.id] = newPackageState();
    saveState(root, state);
    return {
      project: manifest.project,
      root,
      alreadyInitialized: false,
      baseBranch,
      integrationBranch: INTEGRATION_BRANCH,
      packages: manifest.packages.length,
      manifest,
    };
  });
}

export function getStatus(root, { now = Date.now() } = {}) {
  const { manifest, state } = context(root);
  const packages = manifest.packages.map((pkg) => {
    const rec = state.packages[pkg.id] ?? newPackageState();
    const lease = publicLease(rec.lease, now);
    let displayState = rec.status;
    if (lease?.expired) displayState = 'expired';
    return {
      id: pkg.id,
      title: pkg.title,
      description: pkg.description,
      owner: pkg.owner,
      write: pkg.write,
      read: pkg.read,
      acceptance: pkg.acceptance,
      state: displayState,
      generation: rec.generation,
      lease,
      submission: rec.submission,
    };
  });
  let ahead = null;
  let behind = null;
  try {
    const counts = countAheadBehind(root, state.baseBranch, state.integrationBranch);
    ahead = counts.ahead;
    behind = counts.behind;
  } catch { /* status still works if refs were moved/deleted manually */ }
  return {
    project: manifest.project,
    description: manifest.description,
    root,
    baseBranch: state.baseBranch,
    integrationBranch: state.integrationBranch,
    integrationAhead: ahead,
    integrationBehind: behind,
    packages,
  };
}

function ensureIntegrationBase(root, state) {
  if (!branchExists(root, state.integrationBranch)) {
    throw new AgentLinkError(
      'STATE_CORRUPT',
      `Integration branch "${state.integrationBranch}" is missing. Restore it (or delete .agentlink/state.json and re-run init) before claiming.`,
    );
  }
  return revParse(root, state.integrationBranch);
}

export function claimPackage(root, { packageId, member, ttlSeconds, now = Date.now() }) {
  if (typeof member !== 'string' || member.length === 0) {
    throw new AgentLinkError('INVALID_USAGE', 'claim needs --member <member-id> (or set AGENTLINK_MEMBER).');
  }
  return withStateLock(root, () => {
    const { manifest, state } = context(root);
    const { pkg, rec } = readPackageRecord(manifest, state, packageId);
    if (!manifest.members[member]) {
      throw new AgentLinkError(
        'UNKNOWN_MEMBER',
        `Unknown member "${member}". Members in agentlink.json: ${Object.keys(manifest.members).join(', ')}.`,
      );
    }
    if (pkg.owner && pkg.owner !== member) {
      throw new AgentLinkError(
        'NOT_OWNER',
        `Package "${pkg.id}" is assigned to ${pkg.owner}, not ${member}. Ask the owner to take it, or agree on a manifest change outside active work.`,
        { owner: pkg.owner },
      );
    }
    if (rec.status === 'submitted') {
      throw new AgentLinkError('ALREADY_SUBMITTED', `Package "${pkg.id}" is already submitted and waiting for integration.`);
    }
    if (rec.status === 'integrated') {
      throw new AgentLinkError('ALREADY_INTEGRATED', `Package "${pkg.id}" is already integrated. Create a new package for follow-up work.`);
    }
    if (rec.lease && Date.parse(rec.lease.expiresAt) > now) {
      throw new AgentLinkError(
        'ALREADY_CLAIMED',
        `Package "${pkg.id}" is already claimed by ${rec.lease.member} (generation ${rec.lease.generation}) until ${rec.lease.expiresAt}.`,
        { member: rec.lease.member, generation: rec.lease.generation, expiresAt: rec.lease.expiresAt },
      );
    }
    if (rec.lease) {
      recordEvent(rec, { event: 'lease_expired', member: rec.lease.member, generation: rec.lease.generation });
    }

    const ttl = checkTtl(ttlSeconds ?? manifest.defaultTtlSeconds);
    const baseCommit = ensureIntegrationBase(root, state);
    const generation = rec.generation + 1;
    const branch = `agentlink/${pkg.id}-g${generation}`;
    const worktreeRel = `${WORKTREES_DIR}/${pkg.id}-g${generation}`;
    const worktreeAbs = worktreePath(root, worktreeRel);
    if (branchExists(root, branch)) {
      throw new AgentLinkError('STATE_CORRUPT', `Branch "${branch}" already exists but state has no record of generation ${generation}. Inspect and clean up that branch before claiming.`);
    }
    if (fs.existsSync(worktreeAbs)) {
      throw new AgentLinkError('WORKTREE_EXISTS', `Worktree path already exists: ${worktreeAbs}. Move it away before claiming a new generation.`);
    }

    runGit(root, ['worktree', 'add', '-b', branch, worktreeAbs, baseCommit]);
    const lease = {
      token: randomBytes(24).toString('base64url'),
      member,
      generation,
      claimedAt: nowIso(now),
      expiresAt: nowIso(now + ttl * 1000),
      ttlSeconds: ttl,
      branch,
      worktree: worktreeRel,
      baseCommit,
    };
    rec.generation = generation;
    rec.status = 'claimed';
    rec.lease = lease;
    rec.submission = null;
    recordEvent(rec, { event: 'claimed', member, generation });
    try {
      saveState(root, state);
    } catch (error) {
      // Do not leave a worktree behind if local state could not be committed.
      try { runGit(root, ['worktree', 'remove', '--force', worktreeAbs]); } catch { /* best effort */ }
      try { runGit(root, ['branch', '-D', branch]); } catch { /* best effort */ }
      throw error;
    }

    const publicLeaseView = publicLease(lease, now);
    return {
      project: manifest.project,
      package: { id: pkg.id, title: pkg.title, description: pkg.description, owner: pkg.owner, write: pkg.write, read: pkg.read, acceptance: pkg.acceptance, guidance: pkg.guidance, dependsOn: pkg.dependsOn ?? [], harness: pkg.harness ?? null },
      root,
      worktree: worktreeAbs,
      branch,
      baseCommit,
      generation,
      token: lease.token,
      lease: publicLeaseView,
      brief: buildBrief({ root, manifest, pkg, lease, nowMs: now }),
    };
  });
}

export function getBrief(root, { packageId, token, now = Date.now() }) {
  return withStateLock(root, () => {
    const { manifest, state } = context(root);
    const { pkg, rec } = readPackageRecord(manifest, state, packageId);
    const lease = requireLease(rec, token, now, packageId);
    return {
      project: manifest.project,
      package: { id: pkg.id, title: pkg.title },
      worktree: worktreePath(root, lease.worktree),
      token: lease.token,
      lease: publicLease(lease, now),
      brief: buildBrief({ root, manifest, pkg, lease, nowMs: now }),
    };
  });
}

export function guardPaths(root, { packageId, token, paths, now = Date.now() }) {
  if (!Array.isArray(paths) || paths.length === 0) {
    throw new AgentLinkError('INVALID_USAGE', 'guard needs at least one --path <repo-relative-path>.');
  }
  return withStateLock(root, () => {
    const { manifest, state } = context(root);
    const { pkg, rec } = readPackageRecord(manifest, state, packageId);
    const lease = requireLease(rec, token, now, packageId);
    const worktreeAbs = worktreePath(root, lease.worktree);
    const allowed = [];
    const denied = [];
    for (const input of paths) {
      const relative = resolveGuardPath(input, root, worktreeAbs);
      if (pkg.write.some((scope) => scopeCoversPath(scope, relative))) allowed.push(relative);
      else {
        const owner = ownerOfPath(manifest, relative);
        denied.push({ path: relative, ...(owner ? { owner: owner.id } : {}) });
      }
    }
    if (denied.length > 0) {
      const lines = denied.map((item) => `  - ${item.path}${item.owner ? ` (owned by "${item.owner}")` : ''}`);
      const error = scopeDeniedError(manifest, pkg, []);
      error.message = `Edit blocked for package "${pkg.id}": these paths are outside its write scope.\n${lines.join('\n')}\nPackage "${pkg.id}" owns: ${pkg.write.join(', ')}.`;
      error.details = { packageId: pkg.id, write: pkg.write, allowed, denied };
      throw error;
    }
    return { packageId, allowed, denied: [], verdict: 'allowed' };
  });
}

export function renewLease(root, { packageId, token, ttlSeconds, now = Date.now() }) {
  return withStateLock(root, () => {
    const { manifest, state } = context(root);
    const { pkg, rec } = readPackageRecord(manifest, state, packageId);
    const lease = requireLease(rec, token, now, packageId);
    const ttl = checkTtl(ttlSeconds ?? lease.ttlSeconds);
    lease.ttlSeconds = ttl;
    lease.expiresAt = nowIso(now + ttl * 1000);
    recordEvent(rec, { event: 'renewed', member: lease.member, generation: lease.generation, expiresAt: lease.expiresAt });
    saveState(root, state);
    return { packageId: pkg.id, lease: publicLease(lease, now) };
  });
}

export function releaseLease(root, { packageId, token, now = Date.now() }) {
  return withStateLock(root, () => {
    const { manifest, state } = context(root);
    const { pkg, rec } = readPackageRecord(manifest, state, packageId);
    if (typeof token !== 'string' || token.length === 0) {
      throw new AgentLinkError('INVALID_USAGE', 'release needs --token (or set AGENTLINK_TOKEN).');
    }
    if (!rec.lease) {
      throw new AgentLinkError('NO_ACTIVE_LEASE', `No active lease exists for "${packageId}".`);
    }
    if (rec.lease.token !== token) {
      throw new AgentLinkError('INVALID_TOKEN', 'The lease token does not match the active lease.');
    }
    const generation = rec.lease.generation;
    const member = rec.lease.member;
    rec.lease = null;
    rec.status = 'idle';
    recordEvent(rec, { event: 'released', member, generation });
    saveState(root, state);
    return { packageId: pkg.id, released: true, generation };
  });
}

function validationErrorMessage(message) {
  if (message.length > MAX_MESSAGE_LENGTH) {
    throw new AgentLinkError('INVALID_USAGE', `--message cannot exceed ${MAX_MESSAGE_LENGTH} characters.`);
  }
  if (message.includes('\0')) throw new AgentLinkError('INVALID_USAGE', '--message cannot contain NUL.');
  return message.trim();
}

export function submitPackage(root, { packageId, token, message = '', skipChecks = false, now = Date.now() }) {
  return withStateLock(root, () => {
    const { manifest, state } = context(root);
    const { pkg, rec } = readPackageRecord(manifest, state, packageId);
    const lease = requireLease(rec, token, now, packageId);
    const worktreeAbs = worktreePath(root, lease.worktree);
    if (!fs.existsSync(worktreeAbs)) {
      throw new AgentLinkError('WORKTREE_MISSING', `The lease worktree is missing: ${worktreeAbs}. Re-claim the package for a fresh worktree.`);
    }
    if (currentBranch(worktreeAbs) !== lease.branch) {
      throw new AgentLinkError('WORKTREE_MISMATCH', `The worktree is not on the leased branch "${lease.branch}". Checkout that branch or re-claim.`);
    }

    runGit(worktreeAbs, ['add', '-A']);
    let changed = diffNames(worktreeAbs, [lease.baseCommit]);
    if (changed.length === 0) {
      runGit(worktreeAbs, ['reset', '--quiet']);
      throw new AgentLinkError('NOTHING_TO_SUBMIT', `No changes found in ${worktreeAbs}. Edit files inside the worktree (and its write scope) before submitting.`);
    }
    const bad = changed.filter((file) => !pkg.write.some((scope) => scopeCoversPath(scope, file)));
    if (bad.length > 0) {
      runGit(worktreeAbs, ['reset', '--quiet']);
      throw scopeDeniedError(manifest, pkg, bad, 'Submission rejected: changes outside the package write scope were found.');
    }

    const checks = [];
    if (pkg.acceptance.length > 0 && !skipChecks) {
      const timeout = manifest.checkTimeoutSeconds * 1000;
      for (const command of pkg.acceptance) {
        const started = Date.now();
        const result = spawnCapture(command, [], {
          cwd: worktreeAbs,
          shell: true,
          encoding: 'utf8',
          windowsHide: true,
          timeout,
          maxBuffer: 16 * 1024 * 1024,
          env: {
            ...process.env,
            AGENTLINK_PACKAGE: pkg.id,
            AGENTLINK_MEMBER: lease.member,
            AGENTLINK_GENERATION: String(lease.generation),
            AGENTLINK_WORKTREE: worktreeAbs,
          },
        });
        const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
        const timedOut = Boolean(result.error && result.error.code === 'ETIMEDOUT');
        if (result.error || result.status !== 0) {
          runGit(worktreeAbs, ['reset', '--quiet']);
          const tail = output.length > 4000 ? output.slice(-4000) : output;
          const exitInfo = timedOut ? 'timed out' : `exit ${result.status}`;
          throw new AgentLinkError(
            'CHECKS_FAILED',
            `Acceptance check failed for "${pkg.id}" (${exitInfo}): ${command}\n${tail}\nFix the failure and submit again. The lease is still active.`,
            { packageId: pkg.id, command, exitCode: result.status, timedOut, output: tail },
          );
        }
        checks.push({ command, ok: true, durationMs: Date.now() - started });
      }

      // Checks can create files. Stage and re-validate so the committed tree is exactly what passed pre-commit checks and stays in scope.
      runGit(worktreeAbs, ['add', '-A']);
      changed = diffNames(worktreeAbs, [lease.baseCommit]);
      if (changed.length === 0) {
        runGit(worktreeAbs, ['reset', '--quiet']);
        throw new AgentLinkError('NOTHING_TO_SUBMIT', 'All changes disappeared during acceptance checks.');
      }
      const badAfterChecks = changed.filter((file) => !pkg.write.some((scope) => scopeCoversPath(scope, file)));
      if (badAfterChecks.length > 0) {
        runGit(worktreeAbs, ['reset', '--quiet']);
        throw scopeDeniedError(manifest, pkg, badAfterChecks, 'Submission rejected: acceptance checks left changes outside the package write scope (often generated files; add them to .gitignore or remove them).');
      }
    }

    const cleanMessage = validationErrorMessage(String(message ?? ''));
    const memberName = manifest.members[lease.member]?.displayName ?? lease.member;
    const subject = `agentlink: ${pkg.id} (generation ${lease.generation})`;
    const body = cleanMessage || pkg.title;
    const trailers = `AgentLink-Package: ${pkg.id}\nAgentLink-Generation: ${lease.generation}\nAgentLink-Member: ${lease.member}`;
    runGit(worktreeAbs, [
      '-c', `user.name=${memberName}`,
      '-c', `user.email=${lease.member}@agentlink.local`,
      '-c', 'commit.gpgsign=false',
      'commit', '-m', subject, '-m', body, '-m', trailers,
    ]);
    const commit = revParse(worktreeAbs, 'HEAD');
    const committed = diffNames(worktreeAbs, [lease.baseCommit, commit]);
    assertSafeTreeDiff(worktreeAbs, [lease.baseCommit, commit]);
    const badCommitted = committed.filter((file) => !pkg.write.some((scope) => scopeCoversPath(scope, file)));
    if (badCommitted.length > 0) {
      throw new AgentLinkError('OUT_OF_SCOPE', `Post-commit check failed for ${badCommitted.join(', ')}. Do not integrate this branch.`);
    }

    const submission = {
      commit,
      branch: lease.branch,
      generation: lease.generation,
      member: lease.member,
      changedFiles: committed,
      submittedAt: nowIso(now),
      message: cleanMessage,
      checks,
      worktree: lease.worktree,
    };
    rec.status = 'submitted';
    rec.lease = null;
    rec.submission = submission;
    recordEvent(rec, { event: 'submitted', member: lease.member, generation: lease.generation, commit, files: committed.length });
    saveState(root, state);

    return {
      project: manifest.project,
      packageId: pkg.id,
      generation: lease.generation,
      commit,
      branch: submission.branch,
      changedFiles: committed,
      checks,
      skippedChecks: Boolean(skipChecks && pkg.acceptance.length > 0),
      submission,
    };
  });
}

function tail(value, max = 4000) {
  const text = String(value ?? '').trim();
  return text.length > max ? text.slice(-max) : text;
}

export function integratePackage(root, { packageId, now = Date.now() }) {
  return withStateLock(root, () => {
    const { manifest, state } = context(root);
    const { pkg, rec } = readPackageRecord(manifest, state, packageId);
    if (rec.status !== 'submitted' || !rec.submission) {
      throw new AgentLinkError(
        'NOT_SUBMITTED',
        `Package "${pkg.id}" has no submitted commit to integrate (current state: ${rec.status}${rec.lease ? ', lease active' : ''}).`,
      );
    }
    const submission = rec.submission;
    try { revParse(root, submission.commit); } catch {
      throw new AgentLinkError('STATE_CORRUPT', `Submitted commit ${submission.commit} for "${pkg.id}" no longer exists.`);
    }
    ensureIntegrationBase(root, state);

    const alreadyMerged = runGit(root, ['merge-base', '--is-ancestor', submission.commit, state.integrationBranch], { allowFailure: true }).status === 0;
    if (alreadyMerged) {
      // Recover from a crash after merge but before state save.
      rec.status = 'integrated';
      rec.submission = { ...submission, integratedAt: submission.integratedAt ?? nowIso(now), integrationCommit: submission.integrationCommit ?? revParse(root, state.integrationBranch) };
      rec.lease = null;
      recordEvent(rec, { event: 'integrated', member: submission.member, generation: submission.generation, commit: submission.commit, recovered: true });
      saveState(root, state);
      return { packageId: pkg.id, commit: submission.commit, integrationBranch: state.integrationBranch, integrationHead: rec.submission.integrationCommit, baseBranch: state.baseBranch, changedFiles: submission.changedFiles, checks: submission.checks ?? [], alreadyMerged: true };
    }

    let integrationEntry = findWorktreeForBranch(root, state.integrationBranch);
    if (!integrationEntry) {
      const integrationPath = worktreePath(root, INTEGRATION_WORKTREE);
      if (fs.existsSync(integrationPath)) {
        throw new AgentLinkError('INTEGRATION_WORKTREE_EXISTS', `Path exists but is not a registered worktree: ${integrationPath}. Remove it before integrating.`);
      }
      runGit(root, ['worktree', 'add', integrationPath, state.integrationBranch]);
      integrationEntry = findWorktreeForBranch(root, state.integrationBranch);
    }
    if (!integrationEntry) throw new AgentLinkError('GIT_ERROR', `Could not locate the "${state.integrationBranch}" worktree.`);
    const integrationRoot = integrationEntry.path;
    const dirty = dirtyFiles(integrationRoot);
    if (dirty.length > 0) {
      throw new AgentLinkError(
        'INTEGRATION_DIRTY',
        `The integration worktree has uncommitted changes:\n${dirty.slice(0, 20).map((line) => `  ${line}`).join('\n')}\nCommit or remove them before integrating.`,
        { worktree: integrationRoot, dirty },
      );
    }

    const before = revParse(integrationRoot, 'HEAD');
    const merge = runGit(integrationRoot, [
      '-c', 'commit.gpgsign=false',
      'merge', '--no-ff', '--no-edit', '-m', `agentlink: integrate ${pkg.id} (generation ${submission.generation})`,
      submission.commit,
    ], { allowFailure: true });
    if (merge.status !== 0) {
      const conflicts = runGit(integrationRoot, ['diff', '--name-only', '--diff-filter=U'], { allowFailure: true }).stdout.split(/\r?\n/).filter(Boolean);
      runGit(integrationRoot, ['merge', '--abort'], { allowFailure: true });
      throw new AgentLinkError(
        'MERGE_CONFLICT',
        `Integrating "${pkg.id}" produced conflicts${conflicts.length ? ` in: ${conflicts.join(', ')}` : ''}. The merge was aborted and the package remains submitted. Resolve conflicts manually, or rework through a fresh package.`,
        { conflicts, gitMessage: tail(merge.stderr || merge.stdout) },
      );
    }
    const after = revParse(integrationRoot, 'HEAD');
    rec.status = 'integrated';
    rec.lease = null;
    rec.submission = { ...submission, integratedAt: nowIso(now), integrationCommit: after };
    recordEvent(rec, { event: 'integrated', member: submission.member, generation: submission.generation, commit: submission.commit, integrationHead: after });
    saveState(root, state);
    return {
      packageId: pkg.id,
      commit: submission.commit,
      changedFiles: submission.changedFiles,
      checks: submission.checks ?? [],
      integrationBranch: state.integrationBranch,
      integrationHead: after,
      previousIntegrationHead: before,
      baseBranch: state.baseBranch,
      alreadyMerged: false,
    };
  });
}

// Re-exported for small unit tests without touching the filesystem.
export const _internals = { validateManifest, short, summarizeChecks };
