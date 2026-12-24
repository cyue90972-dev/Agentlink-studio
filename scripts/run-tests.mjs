#!/usr/bin/env node
// Sequential runner that also works in DSH's confined Windows sandbox, where
// Node's built-in `node --test` cannot spawn its child workers over pipe stdio.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnCapture } from '../src/spawn-capture.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testsDir = path.join(root, 'tests');
const files = fs.readdirSync(testsDir).filter((name) => name.endsWith('.test.mjs')).sort();
let failed = 0;
for (const file of files) {
  process.stdout.write(`\n# ${file}\n`);
  const result = spawnCapture(process.execPath, [path.join(testsDir, file)], {
    cwd: root,
    env: { ...process.env, FORCE_COLOR: '0' },
    timeout: 300_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) failed += 1;
}
process.stdout.write(`\n${files.length - failed}/${files.length} test files passed\n`);
process.exitCode = failed > 0 ? 1 : 0;
