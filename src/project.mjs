/** Project root discovery that also understands AgentLink-linked Git worktrees. */
import fs from 'node:fs';
import path from 'node:path';
import { AgentLinkError } from './errors.mjs';
import { MANIFEST_FILE } from './manifest.mjs';
import { getWorktrees } from './git.mjs';
import { normalizeRepoPath } from './scope.mjs';

function hasState(root) {
  return fs.existsSync(path.join(root, '.agentlink', 'state.json'));
}

/**
 * Walk up from a working directory to agentlink.json. If that manifest is in
 * a linked worktree (no local state), use the main worktree's state instead.
 */
export function findProjectRoot(start = process.cwd()) {
  let cur = path.resolve(start);
  try {
    if (fs.statSync(cur).isFile()) cur = path.dirname(cur);
  } catch { /* let the walk report a friendly error */ }

  while (true) {
    if (fs.existsSync(path.join(cur, MANIFEST_FILE))) {
      if (hasState(cur)) return cur;
      try {
        const [main] = getWorktrees(cur);
        if (main && main.path !== cur && hasState(main.path) && fs.existsSync(path.join(main.path, MANIFEST_FILE))) {
          return main.path;
        }
      } catch { /* not a git checkout, or git is unavailable */ }
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  throw new AgentLinkError(
    'NO_PROJECT',
    `No ${MANIFEST_FILE} found from ${path.resolve(start)} upward. Open an AgentLink project or pass --root <project>.`,
  );
}

export function relativePosix(root, absolute) {
  const relative = path.relative(root, absolute);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new AgentLinkError('OUT_OF_SCOPE', `Path "${absolute}" is outside the project at ${root}.`);
  }
  return relative.split(path.sep).join('/');
}

function inside(base, target) {
  const relative = path.relative(base, target);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * Normalise a path supplied to `guard`. Relative paths are repository-relative;
 * absolute paths are accepted only when they point inside the lease worktree
 * or the main project checkout.
 */
export function resolveGuardPath(input, root, worktreeAbs) {
  if (typeof input !== 'string' || input.length === 0) {
    throw new AgentLinkError('INVALID_USAGE', 'guard needs a non-empty path.');
  }
  if (path.isAbsolute(input) || /^[A-Za-z]:[\\/]/.test(input)) {
    const absolute = path.resolve(input);
    for (const base of [worktreeAbs, root]) {
      if (inside(base, absolute)) return relativePosix(base, absolute).split(path.sep).join('/');
    }
    throw new AgentLinkError('OUT_OF_SCOPE', `Path "${input}" is outside this project's worktree and main checkout.`);
  }
  return normalizeRepoPath(input);
}
