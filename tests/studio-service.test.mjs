import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createHubServer } from '../hub/server.mjs';
import { StudioService } from '../studio/lib/studio-service.mjs';
import { spawnCaptureAsync } from '../src/spawn-capture-async.mjs';
import { PROTOCOL_HEADER, PROTOCOL_VERSION } from '../src/protocol.mjs';

async function git(cwd, args) {
  const result = await spawnCaptureAsync('git', ['-C', cwd, ...args], { timeoutMs: 60_000 });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

/** A fast fake ACP client that performs the requested change and streams a few events. */
class FakeDshClient extends EventEmitter {
  constructor() { super(); this.cwd = null; this.disposed = false; this.permission = null; }
  async newSession(cwd) {
    this.cwd = cwd;
    return {
      sessionId: 'fake-session-1',
      configOptions: [
        { id: 'model', type: 'select', currentValue: JSON.stringify(['deepseek-account', 'deepseek-flash']) },
        { id: 'reasoning_effort', type: 'select', currentValue: 'max' },
        { id: 'permission', type: 'select', currentValue: 'auto-approve', options: [{ value: 'workspace-write', name: 'workspace-write' }] },
      ],
    };
  }
  async setConfigOption(_sessionId, configId, value) { if (configId === 'permission') this.permission = value; return { configOptions: [] }; }
  async prompt(prompt) {
    assert.match(prompt, /src\/a\.txt/);
    assert.match(prompt, /不要调用任何 agentlink/);
    this.emit('update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '我先检查文件，' } });
    this.emit('update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '然后把 A 改成 OK。' } });
    this.emit('update', { sessionUpdate: 'tool_call', toolCallId: 't1', title: '读取 src/a.txt', kind: 'read', status: 'in_progress' });
    this.emit('update', { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' });
    fs.writeFileSync(path.join(this.cwd, 'src', 'a.txt'), 'OK\n');
    this.emit('update', { sessionUpdate: 'tool_call', toolCallId: 't2', title: '编辑 src/a.txt', kind: 'edit', status: 'in_progress' });
    this.emit('update', { sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'completed' });
    this.emit('update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '完成：已把 src/a.txt 改为 OK，并通过 node check.mjs。' } });
    return { stopReason: 'end_turn' };
  }
  async closeSession() { return {}; }
  async dispose() { this.disposed = true; }
}

test('StudioService: upload -> scope -> local DSH agent dispatch -> submit -> integrate -> origin sync', async () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-studio-test-')));
  const repo = path.join(root, 'local-repo');
  const studioData = path.join(root, 'studio-data');
  const hubData = path.join(root, 'hub-data');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'src', 'a.txt'), 'start\n');
  fs.writeFileSync(path.join(repo, 'check.mjs'), "import fs from 'node:fs';\nif (!fs.readFileSync('src/a.txt','utf8').includes('OK')) { console.error('src/a.txt must say OK'); process.exit(1); }\n");
  fs.writeFileSync(path.join(repo, 'README.md'), '# Studio test\n');
  await git(repo, ['init', '-b', 'main']);
  await git(repo, ['config', 'user.name', 'Studio Tester']);
  await git(repo, ['config', 'user.email', 'studio-test@example.invalid']);
  await git(repo, ['config', 'core.autocrlf', 'false']);
  await git(repo, ['add', '-A']);
  await git(repo, ['commit', '-m', 'Initial Studio test project']);
  const baseSha = await git(repo, ['rev-parse', 'HEAD']);

  process.env.AGENTLINK_STUDIO_NAME = 'Studio Alice';
  const server = await createHubServer({ dataDir: hubData, host: '127.0.0.1', port: 0, quiet: true });
  let service;
  try {
    service = new StudioService({ dataDir: studioData, agentFactory: async () => new FakeDshClient() });
    service.store.setHubUrl(server.url);

    let boot = await service.call('bootstrap');
    assert.equal(boot.hub.connected, true);
    assert.equal(boot.projects.length, 0);
    assert.equal(boot.profile.name, 'Studio Alice');

    const preview = await service.call('previewFolder', { folder: repo });
    assert.equal(preview.isGit, true);
    assert.equal(preview.clean, true);
    assert.equal(preview.branch, 'main');
    assert.equal(preview.fileCount, 3);

    const created = await service.call('createProject', { folder: repo, name: 'Studio Flow', description: 'End-to-end Studio fixture' });
    let project = created.project;
    const projectId = project.id;
    assert.equal(project.state, 'ready');
    assert.equal(project.viewerRole, 'owner');
    assert.equal(project.localOrigin.path, repo);
    assert.equal(project.localOrigin.branch, 'main');
    assert.ok(project.localOrigin.upToDate);
    assert.ok(project.gitPath && project.pushPath);

    const tree = await service.call('getTree', { projectId });
    assert.deepEqual([...tree.files].sort(), ['README.md', 'check.mjs', 'src/a.txt']);

    const made = await service.call('createPackage', {
      projectId,
      payload: {
        title: 'Make A say OK',
        description: 'Change only src/a.txt so check.mjs passes.',
        owner: project.viewerMemberId,
        write: ['src/a.txt'], read: ['check.mjs'], acceptance: ['node check.mjs'],
      },
    });
    project = made.project;
    assert.equal(project.packages.length, 1);
    const pkg = project.packages[0];
    assert.equal(pkg.state, 'idle');

    let overlapStatus = null;
    try { await service.call('createPackage', { projectId, payload: { title: 'Overlap', write: ['src/'], owner: project.viewerMemberId } }); }
    catch (error) { overlapStatus = error.code; }
    assert.equal(overlapStatus, 'INVALID_MANIFEST', 'the scope editor API must reject overlapping ranges');

    const events = [];
    service.on('event', (event) => { if (event.type === 'run') events.push(event.run); });
    const started = await service.call('startTask', { projectId, packageId: pkg.id });
    assert.ok(['starting', 'running'].includes(started.run.status));
    assert.equal(started.run.generation, 1);
    assert.match(started.run.workspace, /workspaces/);

    const runKey = `${projectId}:${pkg.id}`;
    const terminal = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('fake DSH agent did not settle in time')), 20_000);
      const finish = (run) => { clearTimeout(timer); service.off('event', listener); resolve(run); };
      const listener = (event) => {
        if (event.type === 'run' && event.run.key === runKey && ['success', 'failed'].includes(event.run.status)) finish(event.run);
      };
      service.on('event', listener);
      const current = service.runs.get(runKey);
      if (current && ['success', 'failed'].includes(current.status)) finish(service.call('getRun', { projectId, packageId: pkg.id }).then((r) => r.run));
    });
    assert.equal(terminal.status, 'success', terminal.error?.message || '');
    assert.equal(terminal.commit.length, 40);
    assert.deepEqual(terminal.changedFiles, ['src/a.txt']);
    assert.equal(terminal.model.model, 'deepseek-flash');
    assert.equal(terminal.permission, 'workspace-write');
    assert.ok(terminal.logs.some((entry) => entry.kind === 'agent' && entry.text.includes('完成')));
    assert.ok(terminal.logs.some((entry) => entry.kind === 'tool' && entry.status === 'completed'));
    assert.equal(terminal.logs.some((entry) => entry.kind === 'thought' || entry.text.includes('reasoning')), false);

    const afterSubmit = await service.call('getProject', { projectId });
    const submittedPkg = afterSubmit.project.packages.find((p) => p.id === pkg.id);
    assert.equal(submittedPkg.state, 'submitted');
    assert.equal(submittedPkg.submission.runtime.agent, 'DSH Agent Bridge (ACP)');
    assert.equal(submittedPkg.submission.runtime.model.model, 'deepseek-flash');
    assert.equal(submittedPkg.submission.checks[0].ok, true);
    assert.equal(fs.readFileSync(path.join(repo, 'src/a.txt'), 'utf8'), 'start\n', 'original uploader checkout stays unchanged until integration/sync');

    const integrated = await service.call('integratePackage', { projectId, packageId: pkg.id });
    assert.equal(integrated.project.packages.find((p) => p.id === pkg.id).state, 'integrated');
    assert.equal(integrated.sync.ok, true, integrated.sync.message || '');
    assert.equal(integrated.sync.updated, true);
    assert.equal(fs.readFileSync(path.join(repo, 'src/a.txt'), 'utf8'), 'OK\n', 'integrated result fast-forwarded into uploader local folder');
    assert.equal(await git(repo, ['rev-parse', 'HEAD']), integrated.project.integrationHead);
    assert.equal(await git(repo, ['status', '--porcelain']), '');

    const syncedAgain = await service.call('syncOrigin', { projectId });
    assert.equal(syncedAgain.sync.ok, true);
    assert.equal(syncedAgain.sync.updated, false);

    const afterIntegrate = await service.call('getProject', { projectId });
    assert.equal(afterIntegrate.project.localOrigin.upToDate, true);
    assert.equal(afterIntegrate.project.packages[0].submission.runtime.model.label, 'deepseek-account / deepseek-flash');
    const finalRun = await service.call('getRun', { projectId, packageId: pkg.id });
    assert.equal(finalRun.run.workspaceCleaned, true);
    assert.equal(fs.existsSync(terminal.workspace), false, 'the integrated task workspace should be cleaned up');
    assert.ok(finalRun.run.logs.some((entry) => entry.kind === 'info' && entry.text.includes('工作副本已清理')));

    assert.equal(baseSha.length, 40);
    assert.ok(events.length > 1, 'run updates should stream through service events');
  } finally {
    if (service) await service.dispose();
    await server.close();
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* temp */ }
  }
});

/** An agent whose prompt never resolves: it models the service killed mid-run. */
class BlockingDshClient extends EventEmitter {
  async newSession() {
    return { sessionId: 'blocking-session', configOptions: [] };
  }
  async setConfigOption() { return { configOptions: [] }; }
  prompt() { return new Promise(() => {}); }
  async closeSession() { return {}; }
  async dispose() { this.disposed = true; }
}

/** A controllable agent: cancel/dispose rejects the in-flight prompt. */
class CancellableDshClient extends EventEmitter {
  constructor() { super(); this._reject = null; }
  async newSession() { return { sessionId: 'cancel-session', configOptions: [] }; }
  async setConfigOption() { return { configOptions: [] }; }
  prompt() {
    return new Promise((_resolve, reject) => { this._reject = reject; });
  }
  async cancel() { this.cancelCalled = true; }
  async closeSession() { return {}; }
  async dispose() {
    this.disposed = true;
    const reject = this._reject;
    this._reject = null;
    if (reject) reject(Object.assign(new Error('Client disposed.'), { code: 'BRIDGE_CLOSED' }));
  }
}

/** An agent that violates its write scope; Studio should reject the submission and retain the lease. */
class OutOfScopeDshClient extends EventEmitter {
  async newSession(cwd) {
    this.cwd = cwd;
    return { sessionId: 'out-of-scope-session', configOptions: [] };
  }
  async setConfigOption() { return { configOptions: [] }; }
  async prompt() {
    fs.writeFileSync(path.join(this.cwd, 'work.txt'), 'done\n');
    fs.writeFileSync(path.join(this.cwd, 'outside.txt'), 'this path is not in the write scope\n');
    return { stopReason: 'end_turn' };
  }
  async closeSession() { return {}; }
  async dispose() { this.disposed = true; }
}

/** A clean retry that only changes the assigned file. */
class SuccessDshClient extends EventEmitter {
  async newSession(cwd) {
    this.cwd = cwd;
    return { sessionId: 'success-session', configOptions: [] };
  }
  async setConfigOption() { return { configOptions: [] }; }
  async prompt() {
    fs.writeFileSync(path.join(this.cwd, 'work.txt'), 'done\n');
    return { stopReason: 'end_turn' };
  }
  async closeSession() { return {}; }
  async dispose() { this.disposed = true; }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(25);
  }
  throw new Error('waitFor timed out');
}

function waitForTerminal(service, runKey, timeoutMs = 20_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { service.off('event', listener); reject(new Error('agent run did not settle in time')); }, timeoutMs);
    const finish = (run) => { clearTimeout(timer); service.off('event', listener); resolve(run); };
    const listener = (event) => {
      if (event.type === 'run' && event.run.key === runKey && ['success', 'failed'].includes(event.run.status)) finish(event.run);
    };
    service.on('event', listener);
    const current = service.runs.get(runKey);
    if (current && ['success', 'failed'].includes(current.status)) finish(service.call('getRun', { projectId: current.projectId, packageId: current.packageId }).then((result) => result.run));
  });
}

/** Small Studio world: local git repo with one package whose work changes work.txt. */
async function setupReliabilityWorld(prefix, getAgent) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `agentlink-${prefix}-`));
  const repo = path.join(root, 'local-repo');
  const dataDir = path.join(root, 'studio-data');
  const hubData = path.join(root, 'hub-data');
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, 'work.txt'), 'base\n');
  fs.writeFileSync(path.join(repo, 'check.mjs'), "import fs from 'node:fs';\nif (!fs.readFileSync('work.txt','utf8').includes('done')) { console.error('work.txt must say done'); process.exit(1); }\n");
  await git(repo, ['init', '-b', 'main']);
  await git(repo, ['config', 'user.name', 'Studio Reliability']);
  await git(repo, ['config', 'user.email', 'reliability@example.invalid']);
  await git(repo, ['config', 'core.autocrlf', 'false']);
  await git(repo, ['add', '-A']);
  await git(repo, ['commit', '-m', 'Initial reliability test project']);

  process.env.AGENTLINK_STUDIO_NAME = 'Studio Reliability';
  const server = await createHubServer({ dataDir: hubData, host: '127.0.0.1', port: 0, quiet: true });
  const service = new StudioService({ dataDir, agentFactory: async () => getAgent() });
  try {
    service.store.setHubUrl(server.url);
    await service.call('bootstrap');
    const created = await service.call('createProject', { folder: repo, name: `Reliability ${prefix}`, description: 'Reliability and recovery fixture' });
    const projectId = created.project.id;
    const made = await service.call('createPackage', {
      projectId,
      payload: {
        title: 'Change work.txt to done',
        description: 'Change only work.txt to done and pass check.mjs.',
        owner: created.project.viewerMemberId,
        write: ['work.txt'],
        acceptance: ['node check.mjs'],
      },
    });
    const packageId = made.project.packages[0].id;
    return { root, repo, dataDir, server, service, projectId, packageId, key: `${projectId}:${packageId}` };
  } catch (error) {
    try { await service.dispose(); } catch { /* ignore */ }
    await server.close().catch(() => {});
    throw error;
  }
}

async function disposeWorld(world, extraServices = []) {
  for (const service of [...extraServices, world.service]) {
    try { await service.dispose(); } catch { /* ignore */ }
  }
  await world.server.close().catch(() => {});
  try { fs.rmSync(world.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* temp */ }
}

test('StudioService: service restart recovers an interrupted run, its logs and its lease token', async () => {
  const world = await setupReliabilityWorld('recover', () => new BlockingDshClient());
  let second;
  try {
    await world.service.call('startTask', { projectId: world.projectId, packageId: world.packageId });
    await waitFor(() => world.service.runs.get(world.key)?.sessionId === 'blocking-session');
    await sleep(250); // let the debounced log write settle before simulating a crash
    const original = world.service.runs.get(world.key);
    const workspace = original.workspace;
    assert.equal(original.status, 'running');
    assert.ok(fs.existsSync(workspace));

    const runsDir = path.join(world.dataDir, 'runs');
    const saved = fs.readdirSync(runsDir).filter((name) => name.endsWith('.json'));
    assert.equal(saved.length, 1);
    const persisted = JSON.parse(fs.readFileSync(path.join(runsDir, saved[0]), 'utf8'));
    assert.equal(persisted.status, 'running');
    assert.equal(persisted.lease.token, original.lease.token, 'the lease token must survive a local-service restart');
    assert.ok(persisted.logs.some((entry) => entry.text.includes('Agent 开始工作')));

    // A new service over the same data dir stands in for restarting the app.
    second = new StudioService({ dataDir: world.dataDir, agentFactory: async () => new BlockingDshClient() });
    const recovered = (await second.call('getRun', { projectId: world.projectId, packageId: world.packageId })).run;
    assert.equal(recovered.status, 'failed');
    assert.equal(recovered.error.code, 'RUN_INTERRUPTED');
    assert.equal(recovered.workspace, workspace);
    assert.ok(recovered.logs.some((entry) => entry.kind === 'error' && entry.text.includes('服务重启')));
    assert.ok(recovered.logs.some((entry) => entry.kind === 'info' && entry.text.includes('Agent 开始工作')));

    const before = await second.call('getProject', { projectId: world.projectId });
    assert.equal(before.project.packages[0].state, 'claimed', 'the Hub lease is still held until explicitly released');
    const released = await second.call('releaseTask', { projectId: world.projectId, packageId: world.packageId });
    assert.equal(released.project.packages[0].state, 'idle');
    assert.equal(fs.existsSync(workspace), false, 'releasing a recovered interrupted run should clean its workspace');
    const after = (await second.call('getRun', { projectId: world.projectId, packageId: world.packageId })).run;
    assert.equal(after.status, 'released');
    assert.equal(after.workspaceCleaned, true);
    assert.ok(after.logs.some((entry) => entry.text.includes('已释放认领')));

    await assert.rejects(
      () => second.localGit.removeWorkspace(path.join(world.root, 'not-a-workspace')),
      (error) => error.code === 'INVALID_WORKSPACE',
      'workspace cleanup must refuse paths outside the workspace root',
    );
  } finally {
    await disposeWorld(world, second ? [second] : []);
  }
});

test('StudioService: out-of-scope failure keeps the lease, release cleans up, and retry creates generation 2', async () => {
  let nextAgent = () => new OutOfScopeDshClient();
  const world = await setupReliabilityWorld('retry', () => nextAgent());
  try {
    const firstTerminal = waitForTerminal(world.service, world.key);
    await world.service.call('startTask', { projectId: world.projectId, packageId: world.packageId });
    const failed = await firstTerminal;
    assert.equal(failed.status, 'failed');
    assert.match(failed.error.message, /可写范围以外的文件/);
    assert.equal(failed.generation, 1);
    assert.ok(fs.existsSync(failed.workspace), 'a failed run keeps the workspace for inspection');
    const failedProject = await world.service.call('getProject', { projectId: world.projectId });
    assert.equal(failedProject.project.packages[0].state, 'claimed', 'a rejected submission does not drop the lease');

    // User clicks “释放并重试”: release returns the package to idle and cleans the rejected workspace.
    const released = await world.service.call('releaseTask', { projectId: world.projectId, packageId: world.packageId });
    assert.equal(released.project.packages[0].state, 'idle');
    assert.equal(fs.existsSync(failed.workspace), false);

    nextAgent = () => new SuccessDshClient();
    const retryTerminal = waitForTerminal(world.service, world.key);
    await world.service.call('startTask', { projectId: world.projectId, packageId: world.packageId });
    const succeeded = await retryTerminal;
    assert.equal(succeeded.status, 'success', succeeded.error?.message || '');
    assert.equal(succeeded.generation, 2);
    assert.deepEqual(succeeded.changedFiles, ['work.txt']);
    assert.ok(fs.existsSync(succeeded.workspace));

    const integrated = await world.service.call('integratePackage', { projectId: world.projectId, packageId: world.packageId });
    assert.equal(integrated.project.packages[0].state, 'integrated');
    assert.equal(integrated.sync.ok, true);
    assert.equal(fs.readFileSync(path.join(world.repo, 'work.txt'), 'utf8'), 'done\n');
    assert.equal(fs.existsSync(succeeded.workspace), false, 'integration should clean the successful task workspace');
    const finalRun = (await world.service.call('getRun', { projectId: world.projectId, packageId: world.packageId })).run;
    assert.equal(finalRun.workspaceCleaned, true);
  } finally {
    await disposeWorld(world);
  }
});

test('StudioService: choosing another harness records it on the run and submission runtime', async () => {
  const world = await setupReliabilityWorld('harness', () => new SuccessDshClient());
  try {
    const boot = await world.service.call('updateProfile', { harness: 'gemini' });
    assert.equal(boot.harness, 'gemini');
    assert.equal(boot.profile.harness, 'gemini');
    assert.ok(Array.isArray(boot.harnesses));
    assert.ok(boot.harnesses.some((h) => h.id === 'codex'));
    await assert.rejects(() => world.service.call('updateProfile', { harness: 'not-a-harness' }), (error) => error.code === 'HARNESS_UNKNOWN');

    const terminal = waitForTerminal(world.service, world.key);
    await world.service.call('startTask', { projectId: world.projectId, packageId: world.packageId });
    const succeeded = await terminal;
    assert.equal(succeeded.status, 'success', succeeded.error?.message || '');
    assert.equal(succeeded.harnessId, 'gemini');
    assert.equal(succeeded.harnessName, 'Gemini CLI');
    assert.ok(succeeded.logs.some((entry) => entry.kind === 'info' && entry.text.includes('已连接 Gemini CLI')));
    const project = await world.service.call('getProject', { projectId: world.projectId });
    const runtime = project.project.packages[0].submission.runtime;
    assert.equal(runtime.agent, 'Gemini CLI (ACP)');
    assert.equal(runtime.harnessId, 'gemini');
    assert.equal(runtime.model.label, 'Gemini CLI 默认模型');
  } finally {
    await disposeWorld(world);
  }
});

test('StudioService: cancelTask stops the in-flight agent, releases the Hub lease and cleans the workspace', async () => {
  const world = await setupReliabilityWorld('cancel', () => new CancellableDshClient());
  try {
    await world.service.call('startTask', { projectId: world.projectId, packageId: world.packageId });
    await waitFor(() => world.service.runs.get(world.key)?.sessionId === 'cancel-session');
    const active = world.service.runs.get(world.key);
    const workspace = active.workspace;
    assert.equal(active.status, 'running');
    assert.ok(fs.existsSync(workspace));

    const result = await world.service.call('cancelTask', { projectId: world.projectId, packageId: world.packageId });
    assert.equal(result.run.status, 'cancelled');
    assert.equal(result.run.error.code, 'RUN_CANCELLED');
    assert.equal(result.project.packages[0].state, 'idle');
    assert.equal(result.run.workspaceCleaned, true);
    assert.equal(fs.existsSync(workspace), false);
    assert.ok(result.run.logs.some((entry) => entry.text.includes('取消')));
    assert.ok(result.run.logs.some((entry) => entry.text.includes('已释放 Hub 认领')));
    await assert.rejects(
      () => world.service.call('cancelTask', { projectId: world.projectId, packageId: world.packageId }),
      (error) => error.code === 'NOT_CANCELLABLE',
      'cancelling an already-terminal run should be refused',
    );
  } finally {
    await disposeWorld(world);
  }
});

test('StudioService: a run exceeding its timeout is stopped, the lease is released and the workspace cleaned', async () => {
  const world = await setupReliabilityWorld('timeout', () => new CancellableDshClient());
  try {
    world.service.store.profile.runTimeoutSeconds = 1;
    await world.service.call('startTask', { projectId: world.projectId, packageId: world.packageId });
    await waitFor(() => world.service.runs.get(world.key)?.status === 'timed_out', 12_000);
    await waitFor(() => world.service.runs.get(world.key)?.workspaceCleaned === true, 12_000);
    const run = (await world.service.call('getRun', { projectId: world.projectId, packageId: world.packageId })).run;
    assert.equal(run.status, 'timed_out');
    assert.equal(run.error.code, 'RUN_TIMEOUT');
    assert.match(run.error.message, /任务超过 1 秒/);
    assert.equal(run.workspaceCleaned, true);
    const project = await world.service.call('getProject', { projectId: world.projectId });
    assert.equal(project.project.packages[0].state, 'idle');
  } finally {
    await disposeWorld(world);
  }
});

test('StudioService: per-package harness wins over the profile default and records the real runtime', async () => {
  const world = await setupReliabilityWorld('package-harness', () => new SuccessDshClient());
  try {
    const boot = await world.service.call('updateProfile', { harness: 'codex' });
    assert.equal(boot.profile.harness, 'codex');
    const updated = await world.service.call('updatePackage', {
      projectId: world.projectId, packageId: world.packageId, payload: { harness: 'gemini' },
    });
    assert.equal(updated.project.packages[0].harness, 'gemini');

    const terminal = waitForTerminal(world.service, world.key);
    await world.service.call('startTask', { projectId: world.projectId, packageId: world.packageId });
    const succeeded = await terminal;
    assert.equal(succeeded.status, 'success', succeeded.error?.message || '');
    assert.equal(succeeded.harnessId, 'gemini', 'the package harness must override the profile default (codex)');
    assert.equal(succeeded.harnessName, 'Gemini CLI');
    const project = await world.service.call('getProject', { projectId: world.projectId });
    assert.equal(project.project.packages[0].submission.runtime.harnessId, 'gemini');
    assert.match(project.project.packages[0].submission.runtime.agent, /Gemini CLI/);
  } finally {
    await disposeWorld(world);
  }
});

test('StudioService: unmet dependencies are rejected before claim and leave the package idle', async () => {
  const world = await setupReliabilityWorld('dependency', () => new SuccessDshClient());
  try {
    const project = await world.service.call('getProject', { projectId: world.projectId });
    const made = await world.service.call('createPackage', {
      projectId: world.projectId,
      payload: {
        title: 'Dependent package', write: ['other.txt'], owner: project.project.viewerMemberId,
        dependsOn: [world.packageId], harness: 'gemini',
      },
    });
    const dependent = made.project.packages.find((p) => p.title === 'Dependent package');
    assert.deepEqual(dependent.dependsOn, [world.packageId]);
    assert.deepEqual(dependent.unmetDependencies, [world.packageId]);
    await assert.rejects(
      () => world.service.call('startTask', { projectId: world.projectId, packageId: dependent.id }),
      (error) => error.code === 'DEPENDENCIES_NOT_MET' && error.message.includes(world.packageId),
    );
    const after = await world.service.call('getProject', { projectId: world.projectId });
    assert.equal(after.project.packages.find((p) => p.id === dependent.id).state, 'idle', 'a blocked task must not claim the package');
    assert.equal(world.service.runs.size, 0, 'a blocked task must not create a local run or workspace');
  } finally {
    await disposeWorld(world);
  }
});

test('StudioService: the local concurrency cap rejects a second run cleanly, then allows it after cancel', async () => {
  const world = await setupReliabilityWorld('concurrency', () => new CancellableDshClient());
  try {
    const boot = await world.service.call('updateProfile', { maxConcurrentRuns: 1 });
    assert.equal(boot.profile.maxConcurrentRuns, 1);
    const project = await world.service.call('getProject', { projectId: world.projectId });
    const made = await world.service.call('createPackage', {
      projectId: world.projectId,
      payload: { title: 'Other work', write: ['other.txt'], owner: project.project.viewerMemberId },
    });
    const otherId = made.project.packages.find((p) => p.title === 'Other work').id;

    await assert.rejects(() => world.service.call('updateProfile', { maxConcurrentRuns: 9 }), (error) => error.code === 'INVALID_CONCURRENCY');
    await world.service.call('startTask', { projectId: world.projectId, packageId: world.packageId });
    await waitFor(() => world.service.runs.get(world.key)?.status === 'running');

    await assert.rejects(
      () => world.service.call('startTask', { projectId: world.projectId, packageId: otherId }),
      (error) => error.code === 'RUN_CONCURRENCY_LIMIT' && /1/.test(error.message),
    );
    const blocked = await world.service.call('getProject', { projectId: world.projectId });
    assert.equal(blocked.project.packages.find((p) => p.id === otherId).state, 'idle', 'the rejected run must not hold a lease');
    assert.equal(world.service.runs.has(`${world.projectId}:${otherId}`), false, 'the rejected run must not create a local run');

    await world.service.call('cancelTask', { projectId: world.projectId, packageId: world.packageId });
    await world.service.call('startTask', { projectId: world.projectId, packageId: otherId });
    await waitFor(() => world.service.runs.get(`${world.projectId}:${otherId}`)?.status === 'running');
    await world.service.call('cancelTask', { projectId: world.projectId, packageId: otherId });
    const idle = await world.service.call('getProject', { projectId: world.projectId });
    assert.equal(idle.project.packages.find((p) => p.id === otherId).state, 'idle');
  } finally {
    await disposeWorld(world);
  }
});

test('StudioService: a 401 refreshes the session without changing identity; dead refresh fails without silent re-registration', async () => {
  const world = await setupReliabilityWorld('session-refresh', () => new SuccessDshClient());
  try {
    const hubUrl = world.server.url;
    const before = world.service.store.sessionFor(hubUrl);
    assert.ok(before.refreshToken);
    assert.ok(before.refreshExpiresAt);
    assert.ok(before.expiresAt);
    const user = world.server.hub.state.users[before.userId];
    assert.ok(user, 'the local session must map to a Hub user');
    user.tokenExpiresAt = new Date(Date.now() - 1000).toISOString();
    world.server.hub.save();

    const project = await world.service.call('getProject', { projectId: world.projectId });
    assert.equal(project.project.id, world.projectId, 'the refreshed session must keep project access');
    const after = world.service.store.sessionFor(hubUrl);
    assert.equal(after.userId, before.userId);
    assert.notEqual(after.token, before.token);
    assert.notEqual(after.refreshToken, before.refreshToken);
    assert.ok(Date.parse(after.expiresAt) > Date.now());
    const oldMe = await fetch(`${hubUrl}/api/me`, { headers: { [PROTOCOL_HEADER]: String(PROTOCOL_VERSION), authorization: `Bearer ${before.token}` } });
    assert.equal(oldMe.status, 401, 'the rotated access token must be invalid');

    // Audit regression: two concurrent 401s must share one refresh rotation.
    // Without single-flight, the loser would clear the winner's fresh session.
    world.server.hub.state.users[after.userId].tokenExpiresAt = new Date(Date.now() - 1000).toISOString();
    world.server.hub.save();
    const concurrent = await Promise.all([
      world.service.call('getProject', { projectId: world.projectId }),
      world.service.call('getProject', { projectId: world.projectId }),
    ]);
    assert.ok(concurrent.every((result) => result.project.id === world.projectId));
    const afterConcurrent = world.service.store.sessionFor(hubUrl);
    assert.equal(afterConcurrent.userId, before.userId);
    assert.notEqual(afterConcurrent.token, after.token, 'the concurrent callers share one successful rotation');
    assert.notEqual(afterConcurrent.refreshToken, after.refreshToken);

    const usersBefore = Object.keys(world.server.hub.state.users).length;
    const userAfter = world.server.hub.state.users[afterConcurrent.userId];
    userAfter.tokenExpiresAt = new Date(Date.now() - 1000).toISOString();
    userAfter.refreshExpiresAt = new Date(Date.now() - 1000).toISOString();
    world.server.hub.save();
    await assert.rejects(
      () => world.service.call('getProject', { projectId: world.projectId }),
      (error) => error.code === 'SESSION_EXPIRED',
    );
    assert.ok(world.service.store.sessionFor(hubUrl), 'an expired session marker must remain to block silent re-registration');
    await assert.rejects(
      () => world.service.call('getProject', { projectId: world.projectId }),
      (error) => error.code === 'SESSION_EXPIRED',
      'the next call after SESSION_EXPIRED must not fall through to auto-registration',
    );
    assert.equal(Object.keys(world.server.hub.state.users).length, usersBefore, 'expired sessions must not silently register a new user');
  } finally {
    await disposeWorld(world);
  }
});

test('StudioService: invite-only Hub join registers with the invite code and keeps project membership', async () => {
  const world = await setupReliabilityWorld('invite-join', () => new SuccessDshClient());
  let newcomer;
  try {
    const invited = await world.service.call('inviteMember', { projectId: world.projectId, name: 'Invitee' });
    assert.match(invited.invite.inviteCode, /^ainv_/);
    newcomer = new StudioService({ dataDir: path.join(world.root, 'newcomer-studio'), agentFactory: async () => new SuccessDshClient() });
    const joined = await newcomer.call('joinProject', { hubUrl: world.server.url, code: invited.invite.inviteCode });
    assert.equal(joined.project.id, world.projectId);
    const session = newcomer.store.sessionFor(world.server.url);
    assert.ok(session?.token);
    assert.ok(session?.refreshToken);
    const boot = await newcomer.call('bootstrap');
    assert.equal(boot.hub.connected, true);
    assert.equal(boot.projects.length, 1);
    assert.equal(boot.account.hasPassword, false);
    assert.equal(Object.keys(world.server.hub.state.users).length, 2);
    assert.equal(serverHasUser(world.server.hub, 'Invitee'), true);
  } finally {
    if (newcomer) await newcomer.dispose();
    await disposeWorld(world);
  }
});

function serverHasUser(hub, memberName) {
  for (const project of Object.values(hub.state.projects)) {
    for (const member of project.members) {
      if (member.name === memberName && member.userId && hub.state.users[member.userId]) return true;
    }
  }
  return false;
}

test('StudioService: cancel during verifying aborts before Hub submission and cleans the workspace', async () => {
  const world = await setupReliabilityWorld('verify-cancel', () => new SuccessDshClient());
  try {
    const originalFinalize = world.service.localGit.finalizeWork.bind(world.service.localGit);
    let releaseGate;
    let enteredResolve;
    const entered = new Promise((resolve) => { enteredResolve = resolve; });
    world.service.localGit.finalizeWork = async (...args) => {
      enteredResolve();
      await new Promise((resolve) => { releaseGate = resolve; });
      return originalFinalize(...args);
    };
    await world.service.call('startTask', { projectId: world.projectId, packageId: world.packageId });
    await Promise.race([entered, sleep(5000).then(() => { throw new Error('run did not reach verifying'); })]);
    const run = world.service.runs.get(world.key);
    assert.equal(run.status, 'verifying');
    assert.equal(run.submitStartedAt, undefined);
    const cancelPromise = world.service.call('cancelTask', { projectId: world.projectId, packageId: world.packageId });
    await sleep(50);
    releaseGate();
    const cancelResult = await cancelPromise;
    assert.equal(cancelResult.run.status, 'cancelled');
    assert.equal(cancelResult.run.error.code, 'RUN_CANCELLED');
    assert.equal(cancelResult.run.submitting, false);
    assert.equal(run.submitStartedAt, undefined, 'cancelled verifying must not start Hub submission');
    await waitFor(() => world.service.runs.get(world.key)?.workspaceCleaned === true);
    assert.equal(fs.existsSync(run.workspace), false);
    const project = await world.service.call('getProject', { projectId: world.projectId });
    assert.equal(project.project.packages[0].state, 'idle');
  } finally {
    await disposeWorld(world);
  }
});

test('StudioService: the overall run timeout stays armed through verifying until submission begins', async () => {
  const world = await setupReliabilityWorld('verify-timeout', () => new SuccessDshClient());
  try {
    world.service.store.profile.runTimeoutSeconds = 1;
    const originalFinalize = world.service.localGit.finalizeWork.bind(world.service.localGit);
    world.service.localGit.finalizeWork = async (...args) => { await sleep(1400); return originalFinalize(...args); };
    await world.service.call('startTask', { projectId: world.projectId, packageId: world.packageId });
    await waitFor(() => ['success', 'failed', 'timed_out'].includes(world.service.runs.get(world.key)?.status), 12_000);
    const run = world.service.runs.get(world.key);
    assert.equal(run.status, 'timed_out', run.error?.message || '');
    assert.equal(run.error.code, 'RUN_TIMEOUT');
    assert.equal(run.submitStartedAt, undefined, 'timed-out verifying must not start Hub submission');
    await waitFor(() => world.service.runs.get(world.key)?.workspaceCleaned === true, 10_000);
    assert.equal(run.workspaceCleaned, true);
    assert.equal(fs.existsSync(run.workspace), false);
    const project = await world.service.call('getProject', { projectId: world.projectId });
    assert.equal(project.project.packages[0].state, 'idle');
  } finally {
    await disposeWorld(world);
  }
});

test('StudioService: enforces 1..5 small-studio local concurrency bounds and syncs project online presence', async () => {
  const world = await setupReliabilityWorld('small-studio-5', () => new SuccessDshClient());
  try {
    for (const invalid of [0, -1, 6, 8, 1.5]) {
      await assert.rejects(
        () => world.service.call('updateProfile', { maxConcurrentRuns: invalid }),
        (error) => error.code === 'INVALID_CONCURRENCY',
        `maxConcurrentRuns=${invalid} must be rejected`,
      );
    }
    const updated = await world.service.call('updateProfile', { maxConcurrentRuns: 5 });
    assert.equal(updated.profile.maxConcurrentRuns, 5);

    const view = await world.service.call('getProject', { projectId: world.projectId });
    assert.equal(view.project.maxOnlineWorkers, 5);
    assert.equal(view.project.onlineWorkers.count, 1, 'opening the project should register online presence for this member');

    await world.service.dispose();
    const hubProj = world.server.hub.state.projects[world.projectId];
    const activeAfterDispose = world.server.hub.activeWorkerMemberIds(hubProj, Date.now());
    assert.equal(activeAfterDispose.size, 0, 'disposing StudioService should release idle online presence');

    // Legacy studio.json clamping check (0 -> 1, 8 -> 5)
    const clampDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-store-clamp-'));
    try {
      fs.writeFileSync(path.join(clampDir, 'studio.json'), JSON.stringify({
        version: 1,
        profile: { name: 'Legacy', hubUrl: 'http://127.0.0.1:8787', harness: 'dsh', runTimeoutSeconds: 1800, maxConcurrentRuns: 0 },
        sessions: {}, projects: {},
      }));
      const sZero = new StudioService({ dataDir: clampDir });
      assert.equal(sZero.store.profile.maxConcurrentRuns, 1);
      await sZero.dispose();

      fs.writeFileSync(path.join(clampDir, 'studio.json'), JSON.stringify({
        version: 1,
        profile: { name: 'Legacy', hubUrl: 'http://127.0.0.1:8787', harness: 'dsh', runTimeoutSeconds: 1800, maxConcurrentRuns: 8 },
        sessions: {}, projects: {},
      }));
      const sEight = new StudioService({ dataDir: clampDir });
      assert.equal(sEight.store.profile.maxConcurrentRuns, 5);
      await sEight.dispose();
    } finally {
      try { fs.rmSync(clampDir, { recursive: true, force: true }); } catch { /* temp */ }
    }
  } finally {
    await disposeWorld(world);
  }
});
