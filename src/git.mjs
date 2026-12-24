/** Thin Git adapter. All state-changing calls pass through here for auditability. */
import fs from 'node:fs';
import path from 'node:path';
import { AgentLinkError } from './errors.mjs';
import { spawnCapture } from './spawn-capture.mjs';

function cleanEnv(extra) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', ...extra };
  // A parent Git hook or tool may set these; they would silently retarget -C.
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_COMMON_DIR;
  return env;
}

/**
 * @param {string} cwd
 * @param {string[]} args
 * @param {{allowFailure?: boolean, timeoutMs?: number, env?: Record<string, string>}} [options]
 */
export function runGit(cwd, args, options = {}) {
  const result = spawnCapture('git', ['-C', cwd, '-c', 'core.quotepath=false', ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: options.timeoutMs ?? 120_000,
    maxBuffer: 64 * 1024 * 1024,
    env: cleanEnv(options.env),
  });
  if (result.error && !options.allowFailure) {
    throw new AgentLinkError('GIT_UNAVAILABLE', `Could not run git: ${result.error.message}`);
  }
  const output = {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error,
  };
  if (!options.allowFailure && result.status !== 0) {
    const detail = (result.stderr || result.stdout || result.error?.message || '').trim();
    throw new AgentLinkError(
      'GIT_ERROR',
      `git ${args.join(' ')} failed${result.status === null ? '' : ` (exit ${result.status})`}: ${detail}`,
      { args, status: result.status, stderr: result.stderr?.trim(), stdout: result.stdout?.trim() },
    );
  }
  return output;
}

export function gitOut(cwd, args, options = {}) {
  return runGit(cwd, args, options).stdout.trim();
}

export function isGitRepository(root) {
  const result = runGit(root, ['rev-parse', '--is-inside-work-tree'], { allowFailure: true });
  return result.status === 0 && result.stdout.trim() === 'true';
}

export function currentBranch(root) {
  const result = runGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { allowFailure: true });
  if (result.status !== 0) return null;
  return result.stdout.trim() || null;
}

export function revParse(root, ref) {
  return gitOut(root, ['rev-parse', '--verify', `${ref}^{commit}`]);
}

export function branchExists(root, branch) {
  return runGit(root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { allowFailure: true }).status === 0;
}

export function getWorktrees(root) {
  const output = gitOut(root, ['worktree', 'list', '--porcelain']);
  const entries = [];
  let current = null;
  for (const line of output.split(/\r?\n/)) {
    if (line === '') {
      if (current) entries.push(current);
      current = null;
      continue;
    }
    if (!current) current = { path: undefined, head: undefined, branch: null };
    if (line.startsWith('worktree ')) current.path = line.slice('worktree '.length);
    else if (line.startsWith('HEAD ')) current.head = line.slice('HEAD '.length);
    else if (line.startsWith('branch ')) current.branch = line.slice('branch refs/heads/'.length);
    else if (line === 'detached') current.branch = null;
  }
  if (current) entries.push(current);
  return entries.map((entry) => ({
    ...entry,
    path: path.resolve(entry.path),
  }));
}

export function findWorktreeForBranch(root, branch) {
  return getWorktrees(root).find((entry) => entry.branch === branch) ?? null;
}

/** Resolve the absolute git dir for a checkout (works for linked worktrees too). */
export function gitDir(root) {
  const result = gitOut(root, ['rev-parse', '--git-dir']);
  return path.isAbsolute(result) ? result : path.resolve(root, result);
}

/** Ensure local-only excludes so .agentlink never shows up in git status or a commit. */
export function ensureInfoExclude(root, patterns) {
  const file = path.join(gitDir(root), 'info', 'exclude');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const present = new Set(before.split(/\r?\n/).map((line) => line.trim()));
  const missing = patterns.filter((pattern) => !present.has(pattern));
  if (missing.length === 0) return;
  const separator = before.length > 0 && !before.endsWith('\n') ? '\n' : '';
  fs.appendFileSync(file, `${separator}${missing.join('\n')}\n`, 'utf8');
}

export function dirtyFiles(root) {
  const result = runGit(root, ['status', '--porcelain', '--untracked-files=normal']);
  return result.stdout.split(/\r?\n/).filter(Boolean);
}

export function countAheadBehind(root, baseRef, headRef) {
  const output = gitOut(root, ['rev-list', '--left-right', '--count', `${baseRef}...${headRef}`]);
  const [behindText, aheadText] = output.trim().split(/\s+/);
  return { behind: Number(behindText), ahead: Number(aheadText) };
}
