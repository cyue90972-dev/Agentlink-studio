#!/usr/bin/env node
/**
 * Local, dependency-free Hub backup/restore helper.
 *   node scripts/hub-backup.mjs backup --data <hub-data> --out <backup-root>
 *   node scripts/hub-backup.mjs restore --from <backup-dir> --data <empty-target> [--force]
 * Stop Hub (or use a filesystem snapshot) before a consistent backup/restore is used in production.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const args = process.argv.slice(2);
const mode = args[0];
const option = (name, fallback = null) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const hasFlag = (name) => args.includes(`--${name}`);
const hashFile = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function stats(dir) {
  let files = 0; let bytes = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { const nested = stats(full); files += nested.files; bytes += nested.bytes; }
    else if (entry.isFile()) { files += 1; bytes += fs.statSync(full).size; }
  }
  return { files, bytes };
}

try {
  if (mode === 'backup') {
    const data = path.resolve(option('data'));
    if (!fs.existsSync(path.join(data, 'state.json'))) throw new Error(`No state.json in ${data}`);
    const outRoot = path.resolve(option('out', path.join(process.cwd(), 'backups')));
    fs.mkdirSync(outRoot, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    let dest = path.join(outRoot, `agentlink-hub-${stamp}`);
    if (fs.existsSync(dest)) dest = `${dest}-${process.pid}`;
    fs.cpSync(data, dest, { recursive: true, errorOnExist: true, force: false });
    const stat = stats(dest);
    const manifest = {
      format: 1, createdAt: new Date().toISOString(), source: data,
      stateSha256: hashFile(path.join(dest, 'state.json')), files: stat.files, bytes: stat.bytes,
    };
    fs.writeFileSync(path.join(dest, 'backup-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(JSON.stringify({ ok: true, backup: dest, ...manifest }, null, 2));
  } else if (mode === 'restore') {
    const from = path.resolve(option('from'));
    const data = path.resolve(option('data'));
    if (!fs.existsSync(path.join(from, 'state.json'))) throw new Error(`No state.json in backup ${from}`);
    const manifest = JSON.parse(fs.readFileSync(path.join(from, 'backup-manifest.json'), 'utf8'));
    if (hashFile(path.join(from, 'state.json')) !== manifest.stateSha256) throw new Error('Backup state.json hash does not match backup-manifest.json');
    if (fs.existsSync(data) && fs.readdirSync(data).length > 0 && !hasFlag('force')) throw new Error(`Target ${data} is not empty; stop Hub and pass --force to replace its files.`);
    fs.mkdirSync(data, { recursive: true });
    for (const name of fs.readdirSync(from)) {
      if (name === 'backup-manifest.json') continue;
      fs.cpSync(path.join(from, name), path.join(data, name), { recursive: true, force: true });
    }
    console.log(JSON.stringify({ ok: true, restoredTo: data, from, stateSha256: manifest.stateSha256 }, null, 2));
  } else {
    console.error('Usage: node scripts/hub-backup.mjs backup --data <dir> --out <dir>\n   or: node scripts/hub-backup.mjs restore --from <backup-dir> --data <target-dir> [--force]');
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`Hub backup/restore failed: ${error.message}`);
  process.exitCode = 1;
}
