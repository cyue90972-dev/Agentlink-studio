/**
 * Live end-to-end check through the real local DSH Agent Bridge (uses the
 * user's logged-in DSH model & current session default). This is intentionally
 * a standalone script because it needs full local process access.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHubServer } from '../hub/server.mjs';
import { StudioService } from '../studio/lib/studio-service.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runId = Date.now().toString(36);
const workRoot = path.join(root, '.live-e2e');
fs.rmSync(workRoot, { recursive: true, force: true });
fs.mkdirSync(workRoot, { recursive: true });
const repo = path.join(workRoot, 'project');
fs.cpSync(path.join(root, 'examples', 'studio-demo-project'), repo, { recursive: true });
const dataDir = path.join(workRoot, 'studio-data');
const hubData = path.join(workRoot, 'hub-data');

process.env.AGENTLINK_STUDIO_NAME = 'Live E2E Owner';
const hubServer = await createHubServer({ dataDir: hubData, host: '127.0.0.1', port: 0, quiet: true });
let service = null;
let exitCode = 0;
try {
  process.env.AGENTLINK_STUDIO_HUB_URL = hubServer.url;
  service = new StudioService({ dataDir });
  service.store.setHubUrl(hubServer.url);
  const boot = await service.call('bootstrap');
  console.log('bootstrap hub connected:', boot.hub.connected, 'agent:', boot.agent);
  if (!boot.agent.available) console.log('warning: agent status not available; will still try to dispatch.');

  const created = await service.call('createProject', { folder: repo, name: 'TaskFlow 角色校验', description: 'Studio live DSH Agent end-to-end verification' });
  const projectId = created.project.id;
  console.log('project created:', projectId, 'ready:', created.project.state, 'origin:', created.project.localOrigin.path);

  const createdPkg = await service.call('createPackage', {
    projectId,
    payload: {
      title: '为注册接口补上角色校验',
      description: '在 src/auth/auth.mjs 的 register(email, role) 中，用 src/shared/contracts.mjs 的 ALLOWED_ROLES 校验 role。保留现有的邮箱格式校验与 normalizeEmail 行为；未知角色抛 new Error(\'invalid role\')。不要修改共享契约或 verify/ 目录。完成后运行 node verify/auth.mjs 确认通过。',
      owner: created.project.viewerMemberId,
      write: ['src/auth/'],
      read: ['src/shared/', 'verify/', 'README.md'],
      acceptance: ['node verify/auth.mjs'],
      guidance: '只改 src/auth/。验收脚本 verify/auth.mjs 是只读的。不要使用 agentlink 协同工具/CLI，不要执行 git commit 或 push；Studio 会负责提交。',
    },
  });
  const pkg = createdPkg.project.packages[0];
  console.log('package created:', pkg.id, 'write:', pkg.write, 'acceptance:', pkg.acceptance);

  const events = [];
  service.on('event', (event) => { if (event.type === 'run') events.push(event.run); });
  const started = await service.call('startTask', { projectId, packageId: pkg.id });
  console.log('dispatched run:', started.run.status, 'workspace:', started.run.workspace);
  const deadline = Date.now() + 5 * 60 * 1000;
  let terminal = null;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const live = service.runs.get(`${projectId}:${pkg.id}`);
    if (live && ['success', 'failed'].includes(live.status)) {
      const got = await service.call('getRun', { projectId, packageId: pkg.id });
      terminal = got.run;
      break;
    }
    const last = events[events.length - 1];
    if (last && Math.random() < 0.15) console.log('…', last.status, last.logs[last.logs.length - 1]?.kind, String(last.logs[last.logs.length - 1]?.text || '').slice(0, 100));
  }
  if (!terminal) throw new Error('Timed out waiting for the live DSH Agent.');
  console.log('\n=== RUN RESULT ===');
  console.log('status:', terminal.status);
  console.log('model:', JSON.stringify(terminal.model));
  console.log('permission:', terminal.permission);
  console.log('session:', terminal.sessionId);
  console.log('commit:', terminal.commit, 'files:', terminal.changedFiles);
  console.log('checks:', JSON.stringify(terminal.checks));
  if (terminal.error) console.log('error:', JSON.stringify(terminal.error));
  console.log('\n=== AGENT LOG SUMMARY ===');
  for (const log of terminal.logs) {
    if (log.kind === 'agent') console.log('[agent]', log.text.slice(0, 700).replace(/\n/g, ' '));
    else if (log.kind === 'tool') console.log('[tool]', log.status, log.title);
    else if (log.kind === 'error' || log.kind === 'success') console.log(`[${log.kind}]`, log.text.slice(0, 1000).replace(/\n/g, ' '));
    else console.log('[info]', log.text.slice(0, 300).replace(/\n/g, ' '));
  }
  if (terminal.status !== 'success') throw new Error('Live DSH Agent run failed.');
  const integrated = await service.call('integratePackage', { projectId, packageId: pkg.id });
  console.log('\nintegrated:', integrated.project.packages[0].state, 'sync:', JSON.stringify(integrated.sync));
  console.log('local auth now has ALLOWED_ROLES:', fs.readFileSync(path.join(repo, 'src/auth/auth.mjs'), 'utf8').includes('ALLOWED_ROLES'));
  console.log('local origin up to date:', integrated.project.localOrigin?.upToDate);
  console.log('LIVE E2E PASSED');
} catch (error) {
  console.error('LIVE E2E FAILED:', error.stack || error);
  exitCode = 1;
} finally {
  if (service) await service.dispose().catch(() => {});
  await hubServer.close().catch(() => {});
  console.log('workRoot:', workRoot);
  process.exitCode = exitCode;
}
