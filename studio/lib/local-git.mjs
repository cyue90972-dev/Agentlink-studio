/** Git operations on this computer used by the Studio desktop app. */
import fs from 'node:fs';
import path from 'node:path';
import { spawnCaptureAsync } from '../../src/spawn-capture-async.mjs';
import { isUnsafeRepoPath } from '../../src/scope.mjs';

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function isUnsafeWindowsNetworkOrDevicePath(raw) {
  const s = String(raw || '').trim();
  if (!s) return true;
  if (process.platform === 'win32') {
    if (/^(?:\\\\|\/\/)/.test(s)) return true; // UNC network shares (\\server\share) & Win32 device namespaces (\\.\, \\?\)
  }
  return /[\x00-\x1f]/.test(s);
}

export function isSafeBranchName(branch) {
  return typeof branch === 'string'
    && branch.length > 0 && branch.length <= 100
    && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch)
    && !branch.includes('..')
    && !branch.endsWith('/')
    && !branch.endsWith('.lock');
}

export class LocalGitError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'LocalGitError';
    this.code = code;
    this.details = details;
  }
}

function firstLine(text) {
  return String(text ?? '').trim().split(/\r?\n/)[0] || '';
}

function nulList(text) {
  return String(text ?? '').split('\0').filter(Boolean);
}

export class LocalGit {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    this.workspacesDir = path.join(this.dataDir, 'workspaces');
    fs.mkdirSync(this.workspacesDir, { recursive: true });
  }

  async run(cwd, args, { token = null, allowFailure = false, timeoutMs = 120_000, extraConfig = [] } = {}) {
    const env = {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '',
      GCM_INTERACTIVE: 'never',
    };
    // Pass the bearer header through Git's environment config instead of
    // argv so it does not show up in the process command line. Also reset the
    // credential helper list: Studio never wants a GUI credential prompt
    // (GCM_INTERACTIVE alone does not cover every credential helper).
    const gitConfig = [
      ['credential.helper', ''],
      ['core.quotepath', 'false'],
      ['core.symlinks', 'false'],
      ['protocol.file.allow', 'never'],
      ['submodule.recurse', 'false'],
      ...extraConfig,
    ];
    if (token) gitConfig.unshift(['http.extraHeader', `Authorization: Bearer ${token}`]);
    env.GIT_CONFIG_COUNT = String(gitConfig.length);
    gitConfig.forEach(([key, value], index) => {
      env[`GIT_CONFIG_KEY_${index}`] = key;
      env[`GIT_CONFIG_VALUE_${index}`] = value;
    });
    const result = await spawnCaptureAsync('git', ['-C', cwd, ...args], {
      timeoutMs,
      env,
    });
    if (result.error || result.status !== 0) {
      if (allowFailure) return result;
      const detail = String(result.stderr || result.stdout || result.error?.message || '').trim();
      throw new LocalGitError('GIT_ERROR', `git ${args.join(' ')} failed${result.status === null ? '' : ` (${result.status})`}:\n${detail.slice(-1500)}`, { args, status: result.status });
    }
    return result;
  }

  async out(cwd, args, options = {}) {
    return (await this.run(cwd, args, options)).stdout.trim();
  }

  async previewFolder(folder) {
    if (typeof folder !== 'string' || !folder) throw new LocalGitError('INVALID_FOLDER', '请选择一个项目文件夹。');
    if (isUnsafeWindowsNetworkOrDevicePath(folder)) {
      throw new LocalGitError('UNSAFE_FOLDER_PATH', '出于安全原因，不支持直接访问 UNC 网络共享路径或系统设备路径，请使用本机磁盘文件夹。');
    }
    let stat;
    try { stat = fs.statSync(folder); } catch { throw new LocalGitError('FOLDER_NOT_FOUND', '所选文件夹不存在。'); }
    if (!stat.isDirectory()) throw new LocalGitError('NOT_A_FOLDER', '请选择一个文件夹，而不是文件。');
    const absolute = path.resolve(folder);
    const inside = await this.run(absolute, ['rev-parse', '--is-inside-work-tree'], { allowFailure: true });
    if (inside.status !== 0 || inside.stdout.trim() !== 'true') {
      return { path: absolute, isGit: false, clean: false, branch: null, head: null, fileCount: 0, commitCount: 0, dirtyFiles: 0 };
    }
    const root = (await this.out(absolute, ['rev-parse', '--show-toplevel'])).replace(/\//g, path.sep);
    const branchRaw = await this.run(root, ['branch', '--show-current'], { allowFailure: true });
    const branch = branchRaw.status === 0 ? branchRaw.stdout.trim() || null : null;
    const status = await this.run(root, ['status', '--porcelain', '--untracked-files=normal'], { allowFailure: true });
    const dirty = status.status === 0 ? status.stdout.split(/\r?\n/).filter(Boolean) : [];
    const headLoad = await this.run(root, ['rev-parse', '--verify', 'HEAD'], { allowFailure: true });
    const head = headLoad.status === 0 ? headLoad.stdout.trim() : null;
    let fileCount = 0;
    if (head) {
      try { fileCount = (await this.out(root, ['ls-files'])).split(/\r?\n/).filter(Boolean).length; } catch { fileCount = 0; }
    }
    let commitCount = 0;
    let subject = '';
    if (head) {
      try { commitCount = Number(await this.out(root, ['rev-list', '--count', 'HEAD'])); } catch { commitCount = 0; }
      try { subject = firstLine(await this.out(root, ['log', '-1', '--pretty=%s'])); } catch { subject = ''; }
    }
    return {
      path: absolute, root, isGit: true, branch, head, commitCount, fileCount,
      dirtyFiles: dirty.length, clean: dirty.length === 0, subject,
      dirtyPreview: dirty.slice(0, 8),
    };
  }

  identityArgs(name) {
    const safeName = String(name || 'AgentLink User').replaceAll('\n', ' ').trim() || 'AgentLink User';
    const email = `${safeName.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '').slice(0, 32) || 'user'}@agentlink.local`;
    return ['-c', `user.name=${safeName}`, '-c', `user.email=${email}`, '-c', 'commit.gpgsign=false'];
  }

  async initRepo(folder, name) {
    const absolute = path.resolve(folder);
    const preview = await this.previewFolder(absolute);
    if (preview.isGit) return preview;
    await this.run(absolute, ['init', '-b', 'main']);
    await this.run(absolute, ['add', '-A']);
    const staged = await this.run(absolute, ['diff', '--cached', '--quiet'], { allowFailure: true });
    if (staged.status === 0) throw new LocalGitError('EMPTY_FOLDER', '这个文件夹里没有可以上传的文件。');
    if (staged.status !== 1) throw new LocalGitError('GIT_ERROR', String(staged.stderr || '').trim() || '无法暂存文件夹内容。');
    await this.run(absolute, [...this.identityArgs(name), 'commit', '-m', 'Initial commit (AgentLink Studio)']);
    return this.previewFolder(absolute);
  }

  async commitAll(folder, message, name) {
    const preview = await this.previewFolder(folder);
    if (!preview.isGit) throw new LocalGitError('NOT_GIT_REPO', '这个文件夹还不是 Git 仓库。');
    await this.run(preview.root, ['add', '-A']);
    const staged = await this.run(preview.root, ['diff', '--cached', '--quiet'], { allowFailure: true });
    if (staged.status === 0) throw new LocalGitError('NO_CHANGES', '没有需要提交的本地修改。');
    await this.run(preview.root, [...this.identityArgs(name), 'commit', '-m', message || 'Save local changes before upload']);
    return this.previewFolder(preview.root);
  }

  async runNetworkGit(cwd, args, { token = null, allowFailure = false, timeoutMs = 300_000, retries = 2, beforeRetry = null } = {}) {
    const netConfig = [
      ['http.version', 'HTTP/1.1'],
      ['http.lowSpeedLimit', '1000'],
      ['http.lowSpeedTime', '25'],
    ];
    const transientRe = /RPC failed|curl \d+|Failed to connect|timed out|Connection reset|Recv failure|OpenSSL|schannel|gnutls|SSL|TLS|HTTP\/2|Couldn't connect|Could not resolve|unexpected disconnect|early EOF/i;
    let lastError = null;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      if (attempt > 0) {
        if (typeof beforeRetry === 'function') await beforeRetry();
        await new Promise((r) => setTimeout(r, 400 * attempt * attempt));
      }
      const res = await this.run(cwd, args, { token, allowFailure: true, timeoutMs, extraConfig: netConfig });
      if (!res.error && res.status === 0) return res;
      const detail = String(res.stderr || res.stdout || res.error?.message || '').trim();
      const isAuthOrHttpClientErr = /\b(401|403|404|409|413|422)\b|Authentication failed|Repository not found/i.test(detail);
      if (attempt < retries && !isAuthOrHttpClientErr && (transientRe.test(detail) || res.status === null)) {
        lastError = res;
        continue;
      }
      if (allowFailure) return res;
      throw new LocalGitError('GIT_ERROR', `git ${args.join(' ')} failed${res.status === null ? '' : ` (${res.status})`}:\n${detail.slice(-1500)}`, { args, status: res.status });
    }
    return lastError;
  }

  async pushInitial(localRoot, branch, gitUrl, token) {
    await this.runNetworkGit(localRoot, [
      'push', '--porcelain', gitUrl,
      `HEAD:refs/heads/${branch}`,
      'HEAD:refs/heads/agentlink/integration',
    ], { token, timeoutMs: 300_000 });
  }

  resolveWorkspaceRoot(customRoot) {
    if (!customRoot || !String(customRoot).trim()) return path.resolve(this.workspacesDir);
    const raw = String(customRoot).trim();
    if (isUnsafeWindowsNetworkOrDevicePath(raw)) {
      throw new LocalGitError('INVALID_WORKSPACE_ROOT', '不支持使用网络共享路径或设备路径作为任务工作目录。');
    }
    const resolved = path.resolve(raw);
    if (path.parse(resolved).root === resolved) {
      throw new LocalGitError('INVALID_WORKSPACE_ROOT', '请不要直接选择磁盘根目录（如 C:\\ 或 /），请在其下新建或选择一个子文件夹。');
    }
    return resolved;
  }

  planTaskWorkspace({ projectId, packageId, generation, gitUrl, pushUrl, baseCommit, branch, memberName, memberId, workspaceRoot = null }) {
    if (typeof projectId !== 'string' || !SAFE_ID_RE.test(projectId)) {
      throw new LocalGitError('INVALID_PROJECT_ID', `Hub 返回了不安全的项目标识：${String(projectId)}`);
    }
    if (typeof packageId !== 'string' || !SAFE_ID_RE.test(packageId)) {
      throw new LocalGitError('INVALID_PACKAGE_ID', `Hub 返回了不安全的工作包标识：${String(packageId)}`);
    }
    if (!Number.isInteger(Number(generation)) || Number(generation) < 0) {
      throw new LocalGitError('INVALID_GENERATION', `Hub 返回了无效的租约代数：${String(generation)}`);
    }
    if (typeof baseCommit !== 'string' || !/^[0-9a-fA-F]{40}$/.test(baseCommit)) {
      throw new LocalGitError('INVALID_BASE_COMMIT', 'Hub 返回的基准 commit SHA 格式不合法。');
    }
    if (!isSafeBranchName(branch)) {
      throw new LocalGitError('INVALID_BRANCH', `Hub 返回的工作分支名不安全：${String(branch)}`);
    }
    const root = this.resolveWorkspaceRoot(workspaceRoot);
    const parent = path.resolve(root, projectId);
    const workspace = path.resolve(parent, `${packageId}-g${Number(generation)}-${Date.now().toString(36)}`);
    const rootPrefix = `${root}${path.sep}`.toLowerCase();
    if (!parent.toLowerCase().startsWith(rootPrefix) || !workspace.toLowerCase().startsWith(rootPrefix)) {
      throw new LocalGitError('INVALID_WORKSPACE', '拒绝在工作副本根目录之外创建任务目录。');
    }
    if (fs.existsSync(workspace)) throw new LocalGitError('WORKSPACE_EXISTS', `工作副本已存在：${workspace}`);
    return { workspace, workspaceRoot: root, parent, gitUrl, pushUrl, baseCommit, branch, memberName, memberId };
  }

  async cloneTaskWorkspace(plan, token) {
    fs.mkdirSync(plan.parent, { recursive: true });
    await this.runNetworkGit(plan.parent, [
      'clone', '--no-checkout', '--single-branch', '--branch', 'agentlink/integration', '--no-tags', plan.gitUrl, plan.workspace,
    ], {
      token,
      timeoutMs: 300_000,
      beforeRetry: async () => {
        if (fs.existsSync(plan.workspace)) {
          fs.rmSync(plan.workspace, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
        }
      },
    });
    await this.run(plan.workspace, ['switch', '-c', plan.branch, plan.baseCommit]);
    const email = `${String(plan.memberId).replace(/[^a-z0-9_-]/g, '') || 'member'}@agentlink.local`;
    await this.run(plan.workspace, ['config', 'user.name', plan.memberName]);
    await this.run(plan.workspace, ['config', 'user.email', email]);
    await this.run(plan.workspace, ['config', 'commit.gpgsign', 'false']);
    return { workspace: plan.workspace, workspaceRoot: plan.workspaceRoot, branch: plan.branch, baseCommit: plan.baseCommit, pushUrl: plan.pushUrl };
  }

  /**
   * Clone the read-only hub truth repo without checking out, then create the
   * exact work branch at the hub-issued base commit. One independent clone per
   * lease makes local worktree cleanup/recovery trivial.
   */
  async createTaskWorkspace({ projectId, packageId, generation, gitUrl, pushUrl, baseCommit, branch, memberName, memberId, token, workspaceRoot = null }) {
    const plan = this.planTaskWorkspace({ projectId, packageId, generation, gitUrl, pushUrl, baseCommit, branch, memberName, memberId, workspaceRoot });
    return this.cloneTaskWorkspace(plan, token);
  }

  /**
   * Remove a Studio-created task workspace after its work is integrated or its
   * lease is released. Only subdirectories inside the default or recorded task
   * workspaceRoot are eligible; the caller may never delete the root itself.
   */
  async removeWorkspace(workspace, allowedRoot = null) {
    const target = path.resolve(String(workspace || ''));
    const roots = [path.resolve(this.workspacesDir)];
    if (allowedRoot) {
      try { roots.push(this.resolveWorkspaceRoot(allowedRoot)); } catch { /* ignore invalid */ }
    }
    const inAllowedRoot = roots.some((root) => {
      const prefix = `${root}${path.sep}`.toLowerCase();
      return target.toLowerCase() !== root.toLowerCase() && target.toLowerCase().startsWith(prefix);
    });
    if (!inAllowedRoot) {
      throw new LocalGitError('INVALID_WORKSPACE', `拒绝清理工作区目录之外的路径：${target}`);
    }
    if (!fs.existsSync(target)) return { removed: false, workspace: target };
    try {
      fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
    } catch (error) {
      throw new LocalGitError('WORKSPACE_REMOVE_FAILED', `无法清理工作副本：${error.message}`, { workspace: target });
    }
    if (fs.existsSync(target)) {
      throw new LocalGitError('WORKSPACE_REMOVE_FAILED', `工作副本仍然存在，未能清理：${target}`, { workspace: target });
    }
    return { removed: true, workspace: target };
  }

  async changedFiles(workspace, baseCommit, candidate = 'HEAD') {
    const result = await this.run(workspace, ['diff', '--name-only', '-z', '--no-renames', baseCommit, candidate]);
    return nulList(result.stdout);
  }

  async inspectDiffEntries(cwd, from, to) {
    const result = await this.run(cwd, ['diff', '--raw', '-z', '--no-renames', from, to]);
    const parts = nulList(result.stdout);
    const unsafe = [];
    for (let i = 0; i < parts.length; i += 2) {
      const meta = parts[i] || '';
      const filePath = parts[i + 1] || '';
      const match = /^:([0-7]{6})\s+([0-7]{6})\s+[0-9a-fA-F]+\s+[0-9a-fA-F]+\s+([A-Z])/.exec(meta);
      const newMode = match ? match[2] : '';
      const status = match ? match[3] : '';
      if (status !== 'D') {
        if (newMode === '120000') unsafe.push({ path: filePath, reason: '不允许提交符号链接 (symlink 120000)' });
        else if (newMode === '160000') unsafe.push({ path: filePath, reason: '不允许提交 Git 子模块 (submodule 160000)' });
      }
      const pathIssue = isUnsafeRepoPath(filePath);
      if (pathIssue) unsafe.push({ path: filePath, reason: pathIssue });
    }
    return unsafe;
  }

  async head(workspace) {
    return this.out(workspace, ['rev-parse', 'HEAD']);
  }

  async status(workspace) {
    return this.out(workspace, ['status', '--porcelain', '--untracked-files=normal']);
  }

  /**
   * Commit the agent's final working tree (tolerating a self-committing agent),
   * then return the single candidate commit and its changed paths.
   */
  async finalizeWork(workspace, { baseCommit, title, memberName }) {
    await this.run(workspace, ['add', '-A']);
    const staged = await this.run(workspace, ['diff', '--cached', '--quiet'], { allowFailure: true });
    if (staged.status === 1) {
      await this.run(workspace, [...this.identityArgs(memberName), 'commit', '-m', `agentlink: ${title}`]);
    }
    const commit = await this.head(workspace);
    if (commit === baseCommit) throw new LocalGitError('NO_CHANGES', '本机 Agent 没有产生任何文件改动。');
    const unsafe = await this.inspectDiffEntries(workspace, baseCommit, commit);
    if (unsafe.length > 0) {
      throw new LocalGitError('UNSAFE_GIT_ENTRY', `检测到不安全的 Git 条目（已阻止推送）：\n${unsafe.map((u) => `- ${u.path}（${u.reason}）`).join('\n')}`, { unsafe });
    }
    const files = await this.changedFiles(workspace, baseCommit, commit);
    if (files.length === 0) throw new LocalGitError('NO_CHANGES', '本机 Agent 的提交没有任何文件改动。');
    return { commit, changedFiles: files };
  }

  async pushWorkBranch(workspace, pushUrl, branch, token) {
    await this.runNetworkGit(workspace, ['push', '--porcelain', pushUrl, `HEAD:refs/heads/${branch}`], { token, timeoutMs: 300_000 });
  }

  /**
   * Bring the Hub integration branch back into the uploader's original local
   * checkout, only as a clean fast-forward. Never discards local commits.
   */
  async syncOrigin({ projectId, origin, gitUrl, integrationBranch, token }) {
    const preview = await this.previewFolder(origin.path);
    if (!preview.isGit) return { ok: false, code: 'NOT_GIT_REPO', message: '原项目文件夹已不是 Git 仓库。' };
    if (!preview.clean) return { ok: false, code: 'LOCAL_DIRTY', message: '原项目文件夹有未提交的修改；请先提交或暂存，再同步集成结果。' };
    const branch = preview.branch;
    if (!branch) return { ok: false, code: 'DETACHED_HEAD', message: '原项目在 detached HEAD，无法自动回传。' };
    if (origin.branch && branch !== origin.branch) {
      return { ok: false, code: 'WRONG_BRANCH', message: `上传时的分支是 ${origin.branch}，当前本地在 ${branch}；请切回后再同步。` };
    }
    const trackingRef = `refs/agentlink-hub/${projectId}/${integrationBranch}`;
    const fetched = await this.runNetworkGit(preview.root, ['fetch', '--no-tags', '--force', gitUrl, `refs/heads/${integrationBranch}:${trackingRef}`], { token, allowFailure: true, timeoutMs: 300_000 });
    if (fetched.status !== 0) {
      return { ok: false, code: 'FETCH_FAILED', message: `拉取 Hub 集成分支失败：${String(fetched.stderr || fetched.stdout || '').trim().slice(-500)}` };
    }
    const target = await this.out(preview.root, ['rev-parse', trackingRef]);
    const localHead = preview.head;
    if (!localHead) return { ok: false, code: 'NO_LOCAL_HEAD', message: '本地分支没有提交。' };
    if (localHead === target) return { ok: true, updated: false, commit: target, branch, message: '本地上传目录已经与 Hub 集成分支一致。' };
    const localContainsTarget = (await this.run(preview.root, ['merge-base', '--is-ancestor', target, localHead], { allowFailure: true })).status === 0;
    if (localContainsTarget) return { ok: true, updated: false, commit: localHead, branch, message: '本地已包含集成结果（无需更新）。' };
    const targetContainsLocal = (await this.run(preview.root, ['merge-base', '--is-ancestor', localHead, target], { allowFailure: true })).status === 0;
    if (!targetContainsLocal) {
      return { ok: false, code: 'LOCAL_DIVERGED', message: '本地分支与 Hub 集成分支分叉（本地有额外提交）；为安全起见未自动合并，请手动合并后再同步。', localHead, target };
    }
    const unsafeIncoming = await this.inspectDiffEntries(preview.root, localHead, target);
    if (unsafeIncoming.length > 0) {
      return {
        ok: false,
        code: 'UNSAFE_SYNC_CONTENT',
        message: `Hub 集成分支包含不安全的 Git 条目（符号链接、子模块或受保护配置），已拒绝自动回传到本地目录：${unsafeIncoming.map((u) => `${u.path} (${u.reason})`).join('；')}`,
        unsafe: unsafeIncoming,
      };
    }
    const merged = await this.run(preview.root, ['merge', '--ff-only', target], { allowFailure: true });
    if (merged.status !== 0) return { ok: false, code: 'MERGE_FAILED', message: `快进合并失败：${String(merged.stderr || merged.stdout || '').trim().slice(-600)}` };
    const newHead = await this.head(preview.root);
    let files = [];
    try { files = (await this.out(preview.root, ['diff', '--name-only', localHead, newHead])).split(/\r?\n/).filter(Boolean); } catch { /* best effort */ }
    return { ok: true, updated: true, commit: newHead, branch, message: '集成结果已回到上传者的本地项目。', files };
  }
}
