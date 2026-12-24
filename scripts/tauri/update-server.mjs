#!/usr/bin/env node
/** Tiny local static update server for testing Tauri's updater. */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (name, fallback) => { const index = process.argv.indexOf(`--${name}`); return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback; };
const host = arg('host', '127.0.0.1');
const port = Number(arg('port', '8791'));
const dir = path.resolve(arg('dir', path.join(root, 'dist', 'updates')));

const server = http.createServer((request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { allow: 'GET, HEAD' }); response.end(); return;
  }
  let pathname;
  try { pathname = decodeURIComponent(new URL(request.url, `http://${host}:${port}`).pathname); }
  catch { response.writeHead(400); response.end(); return; }
  const file = path.resolve(dir, `.${pathname}`);
  if (file !== dir && !file.startsWith(dir + path.sep)) { response.writeHead(403); response.end(); return; }
  fs.stat(file, (error, stat) => {
    if (error || !stat.isFile()) { response.writeHead(404); response.end(); return; }
    const headers = {
      'content-type': file.endsWith('.json') ? 'application/json; charset=utf-8' : 'application/octet-stream',
      'content-length': stat.size,
      'cache-control': 'no-store',
    };
    response.writeHead(200, headers);
    if (request.method === 'HEAD') { response.end(); return; }
    fs.createReadStream(file).on('error', () => response.destroy()).pipe(response);
  });
});

server.listen(port, host, () => {
  console.log(`[updater] serving ${dir}`);
  console.log(`[updater] endpoint: http://${host}:${port}/latest.json`);
});
