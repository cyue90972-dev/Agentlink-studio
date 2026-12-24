/** Hub-side bare-repo primitives: Git smart-HTTP storage, verification and integration. */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { runGit } from '../src/git.mjs';
import { spawnCapture } from '../src/spawn-capture.mjs';
import { isUnsafeRepoPath } from '../src/scope.mjs';

function tail(value, max = 4000) {
  const text = String(value ?? '').trim();
  return text.length > max ? text.slice(-max) : text;
}

function splitNul(text) {
  return text.split('\0').filter((part) => part.length > 0);
}

// Acceptance commands are authored by the project owner and executed by the
// Hub. Keep a deliberately small environment allowlist so secrets from the
// Hub process (API keys, DSH/Agent credentials, etc.) never leak into a check.
const ACCEPTANCE_ENV_ALLOW = new Set([
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC',
  'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
  'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER',
  'OS', 'LANG', 'LC_ALL', 'LC_CTYPE', 'USER', 'LOGNAME', 'SHELL', 'TERM', 'TZ', 'PUBLIC',
]);

/** Environment for a Hub-side acceptance check. Exported for security tests. */
export function acceptanceEnvironment(base = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined && ACCEPTANCE_ENV_ALLOW.has(key.toUpperCase())) env[key] = value;
  }
  env.AGENTLINK_CHECK = 'hub';
  env.GIT_TERMINAL_PROMPT = '0';
  return env;
}

export class HubGitService {
  constructor({ dataDir }) {
    this.dataDir = path.resolve(dataDir);
    this.reposDir = path.join(this.dataDir, 'repos');
    this.pushReposDir = path.join(this.dataDir, 'push-repos');
    this.tmpDir = path.join(this.dataDir, 'tmp');
    fs.mkdirSync(this.reposDir, { recursive: true });
    fs.mkdirSync(this.pushReposDir, { recursive: true });
    fs.mkdirSync(this.tmpDir, { recursive: true });
  }

  repoDir(projectId) {
    return path.join(this.reposDir, `${projectId}.git`);
  }

  pushRepoDir(projectId) {
    return path.join(this.pushReposDir, `${projectId}.git`);
  }

  /** Create an empty bare repository. A project starts in uploading state. */
  initBare(projectId, baseBranch = 'main') {
    const dir = this.repoDir(projectId);
    runGit(this.reposDir, ['init', '--bare', dir]);
    runGit(dir, ['symbolic-ref', 'HEAD', `refs/heads/${baseBranch}`]);
    runGit(dir, ['config', 'http.receivepack', 'true']);
    // Inbox repo: users may push work branches here, but nothing in it is
    // authoritative. Its object store borrows history from the truth repo via
    // alternates so thin packs based on integration commits work.
    const pushDir = this.pushRepoDir(projectId);
    runGit(this.pushReposDir, ['init', '--bare', pushDir]);
    runGit(pushDir, ['config', 'http.receivepack', 'true']);
    const alternates = path.join(pushDir, 'objects', 'info', 'alternates');
    fs.mkdirSync(path.dirname(alternates), { recursive: true });
    const objectsDir = path.join(dir, 'objects').replaceAll('\\', '/');
    fs.writeFileSync(alternates, `${objectsDir}\n`, 'utf8');
  }

  /** After initial upload the truth repo becomes read-only over Git HTTP. */
  sealTruthRepo(projectId) {
    runGit(this.repoDir(projectId), ['config', 'http.receivepack', 'false']);
  }

  refExists(projectId, branch) {
    return runGit(this.repoDir(projectId), ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { allowFailure: true }).status === 0;
  }

  getBranchSha(projectId, branch) {
    const result = runGit(this.repoDir(projectId), ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], { allowFailure: true });
    return result.status === 0 ? result.stdout.trim() : null;
  }

  setBranchSha(projectId, branch, sha) {
    runGit(this.repoDir(projectId), ['update-ref', `refs/heads/${branch}`, sha]);
  }

  /** Ensure HEAD points at the project's base branch for humans cloning the bare repo. */
  setDefaultBranch(projectId, baseBranch) {
    try { runGit(this.repoDir(projectId), ['symbolic-ref', 'HEAD', `refs/heads/${baseBranch}`]); } catch { /* not essential */ }
  }

  commitExists(projectId, sha) {
    if (typeof sha !== 'string' || !/^[0-9a-fA-F]{40}$/.test(sha)) return false;
    return runGit(this.repoDir(projectId), ['cat-file', '-e', `${sha}^{commit}`], { allowFailure: true }).status === 0;
  }

  isAncestor(projectId, ancestor, descendant) {
    return runGit(this.repoDir(projectId), ['merge-base', '--is-ancestor', ancestor, descendant], { allowFailure: true }).status === 0;
  }

  diffNames(projectId, from, to) {
    const result = runGit(this.repoDir(projectId), ['diff', '--name-only', '-z', '--no-renames', from, to]);
    return splitNul(result.stdout);
  }

  /**
   * Inspect raw Git tree diff entries between two commits and report any unsafe
   * tree modes (symlinks 120000, gitlinks/submodules 160000) or unsafe paths.
   */
  inspectDiffEntries(projectId, from, to) {
    const result = runGit(this.repoDir(projectId), ['diff', '--raw', '-z', '--no-renames', from, to]);
    const parts = splitNul(result.stdout);
    const unsafe = [];
    for (let i = 0; i < parts.length; i += 2) {
      const meta = parts[i] || '';
      const filePath = parts[i + 1] || '';
      const match = /^:([0-7]{6})\s+([0-7]{6})\s+[0-9a-fA-F]+\s+[0-9a-fA-F]+\s+([A-Z])/.exec(meta);
      const newMode = match ? match[2] : '';
      const status = match ? match[3] : '';
      if (status !== 'D') {
        if (newMode === '120000') unsafe.push({ path: filePath, reason: 'symlink (mode 120000) is not allowed in work package submissions' });
        else if (newMode === '160000') unsafe.push({ path: filePath, reason: 'git submodule / gitlink (mode 160000) is not allowed in work package submissions' });
      }
      const pathIssue = isUnsafeRepoPath(filePath);
      if (pathIssue) unsafe.push({ path: filePath, reason: pathIssue });
    }
    return unsafe;
  }

  /**
   * Import a work branch from the untrusted inbox repo into the truth repo's
   * object store (under refs/agentlink/incoming/...), only for the exact commit
   * a verified lease submitted. Nothing becomes part of integration here.
   */
  importIncoming(projectId, branch, expectedCommit, memberId = null) {
    const pushDir = this.pushRepoDir(projectId);
    const safeMember = typeof memberId === 'string' && /^[A-Za-z0-9_-]+$/.test(memberId) ? memberId : null;
    let head = { status: 1, stdout: '' };
    if (safeMember) {
      head = runGit(pushDir, ['rev-parse', '--verify', '--quiet', `refs/namespaces/member_${safeMember}/refs/heads/${branch}^{commit}`], { allowFailure: true });
    }
    if (head.status !== 0) {
      head = runGit(pushDir, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], { allowFailure: true });
    }
    if (head.status !== 0) return { ok: false, reason: 'missing' };
    const incoming = head.stdout.trim();
    if (incoming !== expectedCommit) return { ok: false, reason: 'stale', incoming };
    // Copy the pushed objects into the truth repo's object database directly.
    // (A local `git fetch` would spawn Git's upload-pack through a shell, which
    // is unreliable under DSH's Windows file sandbox; copying loose/packed
    // objects is deterministic and needs only fs + a builtin update-ref.)
    const source = path.join(pushDir, 'objects');
    const target = path.join(this.repoDir(projectId), 'objects');
    for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name !== 'pack' && !/^[0-9a-fA-F]{2}$/.test(entry.name)) continue;
      const fromDir = path.join(source, entry.name);
      const toDir = path.join(target, entry.name);
      fs.mkdirSync(toDir, { recursive: true });
      for (const file of fs.readdirSync(fromDir, { withFileTypes: true })) {
        if (!file.isFile()) continue;
        const from = path.join(fromDir, file.name);
        const to = path.join(toDir, file.name);
        if (!fs.existsSync(to)) fs.copyFileSync(from, to);
      }
    }
    const updated = runGit(this.repoDir(projectId), ['update-ref', `refs/agentlink/incoming/${branch}`, incoming], { allowFailure: true });
    if (updated.status !== 0) return { ok: false, reason: 'fetch-failed', message: tail(updated.stderr || updated.stdout) };
    return { ok: true, sha: incoming };
  }

  listFilesAtCommit(projectId, commit) {
    const result = runGit(this.repoDir(projectId), ['ls-tree', '-r', '-z', '--name-only', commit]);
    return splitNul(result.stdout).sort((a, b) => a.localeCompare(b));
  }

  readFileAtCommit(projectId, commit, relative) {
    return runGit(this.repoDir(projectId), ['show', `${commit}:${relative}`]).stdout;
  }

  addWorktree(projectId, commit) {
    const dir = path.join(this.tmpDir, `wt-${process.pid}-${randomBytes(6).toString('hex')}`);
    runGit(this.repoDir(projectId), ['-c', 'core.symlinks=false', 'worktree', 'add', '--detach', dir, commit]);
    return dir;
  }

  removeWorktree(projectId, dir) {
    try { runGit(this.repoDir(projectId), ['worktree', 'remove', '--force', dir], { allowFailure: true }); } catch { /* best effort */ }
    try { if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* best effort */ }
    try { runGit(this.repoDir(projectId), ['worktree', 'prune'], { allowFailure: true }); } catch { /* best effort */ }
  }

  /**
   * Check out a commit into a disposable GitHub worktree, run the package
   * acceptance commands there, then always remove the worktree.
   * This is the Hub-side proof; local checks are only fast feedback.
   */
  runAcceptance(projectId, commit, commands, timeoutSeconds = 300) {
    if (!commands || commands.length === 0) return { ok: true, checks: [] };
    const worktree = this.addWorktree(projectId, commit);
    const checks = [];
    try {
      for (const command of commands) {
        const started = Date.now();
        const result = spawnCapture(command, [], {
          cwd: worktree,
          shell: true,
          encoding: 'utf8',
          windowsHide: true,
          timeout: Math.max(1, Math.round(timeoutSeconds * 1000)),
          maxBuffer: 32 * 1024 * 1024,
          env: acceptanceEnvironment(process.env),
        });
        const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
        const timedOut = Boolean(result.error && result.error.code === 'ETIMEDOUT');
        const ok = !result.error && result.status === 0;
        const check = {
          command,
          ok,
          exitCode: result.status,
          timedOut,
          durationMs: Date.now() - started,
          ...(ok ? {} : { output: tail(output) }),
        };
        checks.push(check);
        if (!ok) return { ok: false, checks, failed: check };
      }
      return { ok: true, checks };
    } finally {
      this.removeWorktree(projectId, worktree);
    }
  }

  /**
   * Three-way merge of a verified submission into the integration ref, in a
   * detached temporary worktree. Updates the protected ref only after success.
   */
  integrate(projectId, integrationBranch, expectedHead, commit, message) {
    const worktree = this.addWorktree(projectId, expectedHead);
    try {
      const merge = runGit(worktree, [
        '-c', 'user.name=AgentLink Hub',
        '-c', 'user.email=hub@agentlink.local',
        '-c', 'commit.gpgsign=false',
        'merge', '--no-ff', '--no-edit', '-m', message, commit,
      ], { allowFailure: true });
      if (merge.status !== 0) {
        const conflicts = runGit(worktree, ['diff', '--name-only', '--diff-filter=U'], { allowFailure: true }).stdout
          .split(/\r?\n/).filter(Boolean);
        runGit(worktree, ['merge', '--abort'], { allowFailure: true });
        return { ok: false, conflicts, message: tail(merge.stderr || merge.stdout) };
      }
      const newHead = runGit(worktree, ['rev-parse', 'HEAD']).stdout.trim();
      runGit(this.repoDir(projectId), ['update-ref', `refs/heads/${integrationBranch}`, newHead, expectedHead]);
      return { ok: true, integrationHead: newHead, files: this.diffNames(projectId, expectedHead, newHead) };
    } finally {
      this.removeWorktree(projectId, worktree);
    }
  }
}
