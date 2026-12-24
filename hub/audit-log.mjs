/** Append-only JSONL audit trail for Hub API requests (never request bodies/tokens). */
import fs from 'node:fs';
import path from 'node:path';

export function createAuditLog(dataDir) {
  const file = path.join(path.resolve(dataDir), 'audit.log');
  return {
    file,
    record(entry) {
      try {
        fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { encoding: 'utf8', mode: 0o600 });
      } catch { /* audit must never make an API request fail */ }
    },
  };
}
