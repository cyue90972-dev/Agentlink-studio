/**
 * Small owner-protected lock file for data directories that must have one live writer.
 * Stale locks from a dead process are reclaimed; a live owner is never overwritten.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}

export function acquireDataDirLock(dataDir, name = 'studio') {
  const dir = path.resolve(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.lock`);
  const token = randomBytes(12).toString('hex');
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, token, acquiredAt: new Date().toISOString() }) + '\n', { encoding: 'utf8', flag: 'wx' });
      return {
        file,
        release() {
          try {
            const current = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (current?.token === token && current?.pid === process.pid) fs.unlinkSync(file);
          } catch { /* already removed or not ours */ }
        },
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let owner = null;
      try { owner = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* corrupt lock is stale */ }
      if (owner && processAlive(Number(owner.pid))) {
        const failed = new Error(`AgentLink Studio is already using this data directory (PID ${owner.pid}). Close the other Studio window before opening another one.`);
        failed.code = 'DATA_DIR_IN_USE';
        failed.ownerPid = Number(owner.pid);
        throw failed;
      }
      try { fs.unlinkSync(file); } catch (unlinkError) { if (unlinkError.code !== 'ENOENT') throw unlinkError; }
    }
  }
  const failed = new Error('Could not acquire the AgentLink Studio data directory lock. Close other Studio processes and retry.');
  failed.code = 'DATA_DIR_LOCK_FAILED';
  throw failed;
}
