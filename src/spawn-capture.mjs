/**
 * Synchronous subprocess capture through temporary files instead of stdio pipes.
 *
 * DSH's Windows file sandbox does not let confined programs create the named
 * pipes that child_process.spawn(..., {stdio: 'pipe'}) needs. File-backed
 * stdio keeps the CLI, the Hub's Git backend and tests working in that
 * confined mode while preserving the {status, stdout, stderr, error} shape.
 * Set `raw: true` for binary output (e.g. git http-backend pack responses).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

export function spawnCapture(command, args, options) {
  if (!Array.isArray(args)) {
    options = args ?? {};
    args = [];
  }
  options = options ?? {};
  const { input, raw, tempDir, ...spawnOptions } = options;
  const base = path.join(tempDir ?? os.tmpdir(), `agentlink-spawn-${process.pid}-${randomBytes(8).toString('hex')}`);
  const inFile = `${base}.in`;
  const outFile = `${base}.out`;
  const errFile = `${base}.err`;
  let inFd;
  let outFd;
  let errFd;
  let result;
  try {
    if (input !== undefined) fs.writeFileSync(inFile, input);
    outFd = fs.openSync(outFile, 'w');
    errFd = fs.openSync(errFile, 'w');
    if (input !== undefined) inFd = fs.openSync(inFile, 'r');
    result = spawnSync(command, args, {
      ...spawnOptions,
      stdio: [inFd ?? 'ignore', outFd, errFd],
    });
    fs.closeSync(outFd);
    outFd = undefined;
    fs.closeSync(errFd);
    errFd = undefined;
    const stdout = fs.readFileSync(outFile, raw ? undefined : 'utf8');
    const stderr = fs.readFileSync(errFile, raw ? undefined : 'utf8');
    const stdoutBytes = Buffer.isBuffer(stdout) ? stdout.byteLength : Buffer.byteLength(stdout);
    const stderrBytes = Buffer.isBuffer(stderr) ? stderr.byteLength : Buffer.byteLength(stderr);
    if (spawnOptions.maxBuffer !== undefined && stdoutBytes + stderrBytes > spawnOptions.maxBuffer) {
      result.error = new Error(`spawnSync ${command} ENOBUFS`);
      result.error.code = 'ENOBUFS';
      result.status = null;
    }
    return { status: result.status, signal: result.signal, error: result.error, pid: result.pid, stdout, stderr };
  } finally {
    for (const fd of [inFd, outFd, errFd]) {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
    }
    for (const file of [inFile, outFile, errFile]) {
      try { fs.rmSync(file, { force: true, maxRetries: 3, retryDelay: 20 }); } catch { /* temp cleanup is best effort */ }
    }
  }
}
