import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HARNESS_IDS, HARNESS_DEFINITIONS, getHarnessStatus, listHarnessStatuses, connectHarnessAgent } from '../studio/agent/harnesses.mjs';
import { CodexExecAgent } from '../studio/agent/codex-exec-agent.mjs';

function withEnv(patch, fn) {
  const previous = {};
  for (const [key, value] of Object.entries(patch)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  return Promise.resolve().then(fn).finally(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
}

test('harness registry: 6 harnesses, env override detection and unknown ids', async () => {
  assert.deepEqual(HARNESS_IDS, ['dsh', 'antigravity', 'gemini', 'qwen', 'kimi', 'codex']);
  assert.equal(HARNESS_DEFINITIONS.antigravity.kind, 'acp');
  assert.equal(HARNESS_DEFINITIONS.gemini.kind, 'acp');
  assert.equal(HARNESS_DEFINITIONS.qwen.kind, 'acp');
  assert.equal(HARNESS_DEFINITIONS.kimi.kind, 'acp');
  assert.equal(HARNESS_DEFINITIONS.codex.kind, 'exec');
  assert.equal(HARNESS_DEFINITIONS.dsh.runtimeAgent, 'DSH Agent Bridge (ACP)');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-harness-test-'));
  try {
    const dummy = path.join(root, 'dummy-cli.mjs');
    fs.writeFileSync(dummy, '// not executed by this registry test\n');
    await withEnv(
      {
        AGENTLINK_HARNESS_ANTIGRAVITY_CLI: dummy,
        AGENTLINK_HARNESS_GEMINI_CLI: dummy,
        AGENTLINK_HARNESS_QWEN_CLI: dummy,
        AGENTLINK_HARNESS_KIMI_CLI: dummy,
      },
      () => {
        for (const id of ['antigravity', 'gemini', 'qwen', 'kimi']) {
          const status = getHarnessStatus(id);
          assert.equal(status.available, true, `${id} should be detected through env override`);
          assert.equal(status.executable, dummy);
          assert.equal(status.kind, 'acp');
        }
        assert.equal(listHarnessStatuses().length, 6);
      },
    );
    const missingDsh = getHarnessStatus('dsh', { bridgeHome: path.join(root, 'no-bridge-here') });
    assert.equal(missingDsh.available, false);
    assert.equal(getHarnessStatus('not-a-harness').available, false);
    await assert.rejects(() => connectHarnessAgent('not-a-harness'), (error) => error.code === 'HARNESS_UNKNOWN');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('CodexExecAgent translates codex exec --json events into Studio updates', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-codex-test-'));
  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(workspace);
  const script = path.join(root, 'fake-codex.cjs');
  fs.writeFileSync(script, `
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'login' && args[1] === 'status') {
  if (process.env.FAKE_CODEX_LOGGED_OUT) { console.log('Not logged in'); process.exit(1); }
  console.log('Logged in'); process.exit(0);
}
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { prompt += chunk; });
process.stdin.on('end', () => {
  fs.writeFileSync(process.env.FAKE_CODEX_PROMPT_FILE, prompt);
  const emit = (x) => console.log(JSON.stringify(x));
  emit({ type: 'thread.started', thread_id: 'fake-thread-1' });
  emit({ type: 'turn.started' });
  emit({ type: 'item.started', item: { id: 'cmd1', type: 'command_execution', command: 'node check.mjs', status: 'in_progress' } });
  emit({ type: 'item.completed', item: { id: 'cmd1', type: 'command_execution', command: 'node check.mjs', status: 'completed', exit_code: 0 } });
  emit({ type: 'item.completed', item: { id: 'file1', type: 'file_change', changes: [{ path: 'work.txt', kind: 'update' }] } });
  emit({ type: 'item.completed', item: { id: 'msg1', type: 'agent_message', text: '实现了改动' } });
  emit({ type: 'turn.completed', usage: { input_tokens: 10 } });
});
`);
  const promptFile = path.join(root, 'prompt.txt');
  const previousPromptFile = process.env.FAKE_CODEX_PROMPT_FILE;
  process.env.FAKE_CODEX_PROMPT_FILE = promptFile;
  const agent = new CodexExecAgent({ executable: process.execPath, baseArgs: [script] });
  try {
    const updates = [];
    agent.on('update', (update) => updates.push(update));
    const session = await agent.newSession(workspace);
    assert.match(session.sessionId, /^codex-/);
    assert.ok(Array.isArray(session.configOptions) && session.configOptions.some((o) => o.id === 'permission'));
    const result = await agent.prompt('请修改 work.txt');
    assert.equal(result.stopReason, 'end_turn');
    assert.equal(agent.sessionId, 'fake-thread-1', 'thread.started should update the session id when Codex reports it');
    assert.match(fs.readFileSync(promptFile, 'utf8'), /请修改 work\.txt/);
    const agentUpdate = updates.find((u) => u.sessionUpdate === 'agent_message_chunk');
    assert.equal(agentUpdate.content.text, '实现了改动');
    assert.ok(updates.some((u) => u.sessionUpdate === 'tool_call' && u.toolCallId === 'cmd1' && u.status === 'in_progress' && u.title.includes('node check.mjs')));
    assert.ok(updates.some((u) => u.sessionUpdate === 'tool_call_update' && u.toolCallId === 'cmd1' && u.status === 'completed'));
    assert.ok(updates.some((u) => u.toolCallId === 'file1' && u.title.includes('work.txt')));
  } finally {
    await agent.dispose();
    if (previousPromptFile === undefined) delete process.env.FAKE_CODEX_PROMPT_FILE; else process.env.FAKE_CODEX_PROMPT_FILE = previousPromptFile;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('CodexExecAgent reports an actionable auth error instead of waiting when Codex is not logged in', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-codex-auth-test-'));
  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(workspace);
  const script = path.join(root, 'fake-codex.cjs');
  fs.writeFileSync(script, "if (process.argv[2] === 'login') { console.log('Not logged in'); process.exit(1); } process.exit(2);\n");
  try {
    await withEnv({ FAKE_CODEX_LOGGED_OUT: '1' }, async () => {
      const agent = new CodexExecAgent({ executable: process.execPath, baseArgs: [script] });
      try {
        await assert.rejects(() => agent.newSession(workspace), (error) => error.code === 'HARNESS_AUTH_REQUIRED' && /codex login/.test(error.message));
      } finally { await agent.dispose(); }
    });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
