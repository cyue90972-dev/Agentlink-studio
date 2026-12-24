/** Asynchronous sibling of spawnCapture: file-backed stdio, no OS pipes. */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

export function spawnCaptureAsync(command, args, options) {
  if (!Array.isArray(args)) {
    options = args ?? {};
    args = [];
  }
  options = options ?? {};
  const { input, raw, tempDir, timeoutMs, ...spawnOptions } = options;
  return new Promise((resolve) => {
    const base = path.join(tempDir ?? os.tmpdir(), `agentlink-async-${process.pid}-${randomBytes(8).toString('hex')}`);
    const inFile = `${base}.in`;
    const outFile = `${base}.out`;
    const errFile = `${base}.err`;
    let inFd;
    let outFd;
    let errFd;
    let settled = false;
    let timer = null;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      for (const fd of [inFd, outFd, errFd]) {
        if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
      }
      for (const file of [inFile, outFile, errFile]) {
        try { fs.rmSync(file, { force: true, maxRetries: 3, retryDelay: 20 }); } catch { /* ignore */ }
      }
    };
    const finish = (status, signal, error) => {
      if (settled) return;
      settled = true;
      let stdout = raw ? Buffer.alloc(0) : '';
      let stderr = raw ? Buffer.alloc(0) : '';
      try { stdout = fs.readFileSync(outFile, raw ? undefined : 'utf8'); } catch { /* ignore */ }
      try { stderr = fs.readFileSync(errFile, raw ? undefined : 'utf8'); } catch { /* ignore */ }
      cleanup();
      resolve({ status, signal, error, stdout, stderr });
    };
    let child;
    try {
      if (input !== undefined) fs.writeFileSync(inFile, input);
      outFd = fs.openSync(outFile, 'w');
      errFd = fs.openSync(errFile, 'w');
      if (input !== undefined) inFd = fs.openSync(inFile, 'r');
      child = spawn(command, args, {
        ...spawnOptions,
        stdio: [inFd ?? 'ignore', outFd, errFd],
      });
    } catch (error) {
      finish(null, null, error);
      return;
    }
    child.once('error', (error) => finish(null, null, error));
    child.once('close', (code, signal) => finish(code, signal, null));
    if (timeoutMs && timeoutMs > 0) {
      timer = setTimeout(() => {
        try { child.kill(); } catch { /* ignore */ }
      }, timeoutMs);
    }
  });
}
