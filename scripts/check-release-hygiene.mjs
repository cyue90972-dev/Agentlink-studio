#!/usr/bin/env node
/**
 * Release hygiene checker for AgentLink Studio.
 * Works both before and after `git init` (parses .gitignore directly when .git is absent).
 *
 * Usage:
 *   node scripts/check-release-hygiene.mjs [--production] [--json] [--root <dir>]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnCapture } from '../src/spawn-capture.mjs';

const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024;
const TEST_UPDATER_PUBKEY_FINGERPRINT = '1105132F3A2E3C6A';

function isKnownTestUpdaterPubkey(pubkeyBase64) {
  if (typeof pubkeyBase64 !== 'string' || !pubkeyBase64.trim()) return false;
  try {
    return Buffer.from(pubkeyBase64.trim(), 'base64').toString('utf8').includes(TEST_UPDATER_PUBKEY_FINGERPRINT);
  } catch {
    return false;
  }
}
const TEXT_EXTENSIONS = new Set([
  '.md', '.txt', '.json', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.html', '.htm', '.css', '.svg', '.yml', '.yaml', '.toml', '.rs',
  '.sh', '.cmd', '.bat', '.ps1', '.vbs', '.nsh', '.example', '.gitignore',
]);

const FORBIDDEN_FILENAMES = new Set([
  'studio.json',
  'state.json',
  'state.json.bak',
  'audit.log',
  '.env',
]);

function globToRegex(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]');
  return new RegExp(`^${escaped}$`);
}

function parseGitignore(rootDir) {
  const ignoreFile = path.join(rootDir, '.gitignore');
  if (!fs.existsSync(ignoreFile)) return [];
  const rules = [];
  for (const rawLine of fs.readFileSync(ignoreFile, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const dirOnly = line.endsWith('/');
    const clean = (dirOnly ? line.slice(0, -1) : line).replace(/^\/+/, '');
    if (!clean) continue;
    const hasSlash = clean.includes('/');
    rules.push({ dirOnly, hasSlash, clean, regex: globToRegex(clean) });
  }
  return rules;
}

function isIgnored(relPosix, isDir, rules) {
  if (relPosix === '.git' || relPosix.startsWith('.git/')) return true;
  const parts = relPosix.split('/');
  const base = parts[parts.length - 1];
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) {
      // A directory-only rule also ignores files inside matching ancestor dirs
      for (let i = 0; i < parts.length - 1; i += 1) {
        const prefix = parts.slice(0, i + 1).join('/');
        if (rule.hasSlash ? rule.regex.test(prefix) : rule.regex.test(parts[i])) return true;
      }
      continue;
    }
    if (rule.hasSlash) {
      if (rule.regex.test(relPosix)) return true;
    } else if (rule.regex.test(base)) {
      return true;
    }
  }
  return false;
}

function listCandidateFiles(rootDir) {
  const nestedGitRepos = [];
  const gitDir = path.join(rootDir, '.git');
  if (fs.existsSync(gitDir)) {
    const res = spawnCapture('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
      cwd: rootDir,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (res.status === 0 && typeof res.stdout === 'string') {
      const files = res.stdout.split('\0').filter(Boolean).map((p) => p.replace(/\\/g, '/'));
      return { files, nestedGitRepos };
    }
  }

  const rules = parseGitignore(rootDir);
  const out = [];
  function walk(absDir, relPrefix) {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.name === '.git') {
        if (relPrefix) nestedGitRepos.push(relPosix);
        continue;
      }
      const isDir = entry.isDirectory();
      if (isIgnored(relPosix, isDir, rules)) continue;
      const absPath = path.join(absDir, entry.name);
      if (isDir) walk(absPath, relPosix);
      else if (entry.isFile()) out.push(relPosix);
    }
  }
  walk(rootDir, '');
  return { files: out.sort(), nestedGitRepos: nestedGitRepos.sort() };
}

function isTextFile(relPosix) {
  const base = path.posix.basename(relPosix).toLowerCase();
  if (base === 'license' || base === '.gitignore' || base === 'caddyfile') return true;
  const ext = path.posix.extname(base);
  return TEXT_EXTENSIONS.has(ext);
}

export function scanWorkspaceHygiene(rootDir, options = {}) {
  const absRoot = path.resolve(rootDir);
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const production = Boolean(options.production);
  const errors = [];
  const { files, nestedGitRepos } = listCandidateFiles(absRoot);
  for (const nested of nestedGitRepos) {
    errors.push({
      code: 'NESTED_GIT_REPO',
      file: nested,
      message: `Embedded .git directory/file found inside tracked candidate path (${nested}). Add its parent folder to .gitignore so git add does not commit broken gitlinks.`,
    });
  }

  const secretPatterns = [
    { label: 'Minisign secret key header', regex: /untrusted comment:\s*minisign secret/i },
    { label: 'PEM private key block', regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
    { label: 'AgentLink access/refresh/recovery token literal', regex: /\b(?:alt|alr|alrc)_[A-Za-z0-9_-]{16,}\b/ },
  ];
  const piiPatterns = [
    { label: 'Personal Windows user home path', regex: /[A-Za-z]:\\Users\\\d{4,}\\[^\s"'`<>]*/ },
    { label: 'Hardcoded private 192.168.1.101 LAN IP', regex: /\b192\.168\.1\.101\b/ },
  ];

  for (const relPosix of files) {
    const absPath = path.join(absRoot, ...relPosix.split('/'));
    if (!fs.existsSync(absPath)) continue;
    const stat = fs.statSync(absPath);
    const base = path.posix.basename(relPosix).toLowerCase();

    if (stat.size > maxFileBytes) {
      errors.push({
        code: 'FILE_TOO_LARGE',
        file: relPosix,
        message: `File size ${(stat.size / (1024 * 1024)).toFixed(2)} MB exceeds ${(maxFileBytes / (1024 * 1024)).toFixed(2)} MB limit.`,
      });
    }

    if (FORBIDDEN_FILENAMES.has(base) || base.endsWith('.key') || base.endsWith('.pem') || base.startsWith('.env.')) {
      errors.push({
        code: 'FORBIDDEN_FILENAME',
        file: relPosix,
        message: `Sensitive or local runtime file must not be committed: ${relPosix}`,
      });
    }

    if (!isTextFile(relPosix) || stat.size > 2 * 1024 * 1024) continue;
    const content = fs.readFileSync(absPath, 'utf8');

    // Skip scanning our own checker regex definitions for literal token/key patterns
    const isSelfChecker = relPosix === 'scripts/check-release-hygiene.mjs';
    if (!isSelfChecker) {
      for (const pat of secretPatterns) {
        if (pat.regex.test(content)) {
          errors.push({ code: 'SECRET_PATTERN', file: relPosix, message: `Matched ${pat.label}.` });
        }
      }
      for (const pat of piiPatterns) {
        if (pat.regex.test(content)) {
          errors.push({ code: 'PII_PATTERN', file: relPosix, message: `Matched ${pat.label}.` });
        }
      }
    }

    if (relPosix === 'src-tauri/tauri.conf.json') {
      try {
        const parsed = JSON.parse(content);
        const updater = parsed?.plugins?.updater;
        const endpoints = Array.isArray(updater?.endpoints) ? updater.endpoints : [];
        if (updater?.dangerousInsecureTransportProtocol === true) {
          errors.push({ code: 'INSECURE_TAURI_UPDATER', file: relPosix, message: 'dangerousInsecureTransportProtocol must not be true in tauri.conf.json.' });
        }
        if (production && isKnownTestUpdaterPubkey(updater?.pubkey)) {
          errors.push({
            code: 'TEST_TAURI_PUBKEY',
            file: relPosix,
            message: 'Still uses the local test Minisign public key (1105132F3A2E3C6A). Generate a production key and pass --updater-pubkey to scripts/configure-release.mjs.',
          });
        }
        for (const ep of endpoints) {
          if (typeof ep !== 'string' || !ep.startsWith('https://') || ep.includes('127.0.0.1') || ep.includes('localhost')) {
            errors.push({ code: 'INSECURE_TAURI_UPDATER', file: relPosix, message: `Updater endpoint must be a public https:// URL (got ${ep}).` });
          }
          if (production && /example\.com/i.test(ep)) {
            errors.push({ code: 'PRODUCTION_PLACEHOLDER', file: relPosix, message: `Replace example.com updater endpoint before production release (${ep}).` });
          }
        }
      } catch (err) {
        errors.push({ code: 'INVALID_JSON', file: relPosix, message: `Invalid JSON: ${err.message}` });
      }
    }

    if (production && (relPosix === 'website/site-config.js' || relPosix === 'README.md')) {
      if (/example\.com|your-org/i.test(content)) {
        errors.push({
          code: 'PRODUCTION_PLACEHOLDER',
          file: relPosix,
          message: 'Contains example.com or your-org placeholder; run scripts/configure-release.mjs before production publishing.',
        });
      }
    }
  }

  return { ok: errors.length === 0, checkedFiles: files.length, production, errors };
}

function isMain() {
  try { return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
  catch { return false; }
}

if (isMain()) {
  const argv = process.argv.slice(2);
  const option = (name, fallback = null) => {
    const idx = argv.indexOf(`--${name}`);
    return idx >= 0 && argv[idx + 1] ? argv[idx + 1] : fallback;
  };
  const production = argv.includes('--production');
  const json = argv.includes('--json');
  const rootDir = path.resolve(option('root', path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')));
  const result = scanWorkspaceHygiene(rootDir, { production });

  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    console.log(`RELEASE HYGIENE PASSED (${result.checkedFiles} candidate files checked${production ? ', production mode' : ''})`);
  } else {
    console.error(`RELEASE HYGIENE FAILED (${result.errors.length} issue(s) across ${result.checkedFiles} files):`);
    for (const err of result.errors) {
      console.error(`  - [${err.code}] ${err.file}: ${err.message}`);
    }
  }
  process.exitCode = result.ok ? 0 : 1;
}
