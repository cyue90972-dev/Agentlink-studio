// Development probe: connect to the local DSH Agent Bridge and print the
// configuration options offered for a new ACP session (no model call made).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connectLocalAgent } from '../studio/agent/acp-client.mjs';

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-acp-probe-'));
const client = await connectLocalAgent();
client.on('log', (event) => {
  if (event.level === 'stderr') console.error('[bridge stderr]', event.text.slice(0, 300));
});
try {
  const created = await client.newSession(cwd);
  console.log('sessionId:', created.sessionId);
  for (const option of created.configOptions || []) {
    const current = option.currentValue ?? option.currentOption ?? option.value ?? option.selected;
    console.log(`OPTION ${option.id} [${option.type}] category=${option.category ?? ''} current=${JSON.stringify(current)}`);
    if (option.id === 'permission' || option.id === 'model' || option.id === 'reasoning_effort' || option.id === 'agent_preset') {
      const opts = option.options;
      if (Array.isArray(opts)) {
        for (const o of opts) {
          if (o.options) for (const g of o.options) console.log(`   group ${o.name}: ${g.value} | ${g.name}`);
          else console.log(`   ${o.value} | ${o.name}`);
        }
      }
    }
  }
  if (client.sessionId) await client.closeSession();
} finally {
  await client.dispose();
  fs.rmSync(cwd, { recursive: true, force: true });
}
