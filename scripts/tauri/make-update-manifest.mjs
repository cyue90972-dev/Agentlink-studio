#!/usr/bin/env node
/** Build a Tauri static updater JSON manifest from a built NSIS installer + .sig. */
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const arg = (name, fallback = null) => { const index = argv.indexOf(`--${name}`); return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback; };
const version = arg('version');
const installer = arg('installer');
const signatureFile = arg('signature', installer ? `${installer}.sig` : null);
const url = arg('url');
const out = arg('out');
const notes = arg('notes', 'AgentLink Studio update (signed with Tauri updater key).');
if (!version || !installer || !signatureFile || !url || !out) {
  throw new Error('Usage: node make-update-manifest.mjs --version X --installer file --signature file --url URL --out latest.json');
}
const signature = fs.readFileSync(signatureFile, 'utf8').trim();
if (!signature) throw new Error('Empty updater signature');
const manifest = {
  version,
  notes,
  pub_date: new Date().toISOString(),
  platforms: { 'windows-x86_64': { signature, url } },
};
fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ out, version, url, signatureBytes: signature.length }, null, 2));
