#!/usr/bin/env node
/**
 * Repeatable public-deployment & security probe for AgentLink Studio + Hub.
 *
 * Usage:
 *   node scripts/verify-public-hub.mjs \
 *     --site https://agentlink.yourdomain.com \
 *     --hub https://hub.yourdomain.com \
 *     [--check-open-registration | --check-invite-only] \
 *     [--check-port-closed] \
 *     [--timeout-ms 10000] \
 *     [--json]
 *
 * Safety note: NEVER sends POST /api/users/register unless --check-invite-only is explicitly passed,
 * preventing accidental creation of a placeholder user on an uninitialized empty Hub.
 */
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROTOCOL_HEADER, PROTOCOL_VERSION } from '../src/protocol.mjs';

function trimSlash(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 10_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function checkTcpPortClosed(host, port, timeoutMs = 2500) {
  let targetAddress = host;
  if (!net.isIP(host)) {
    try {
      const looked = await dns.lookup(host);
      targetAddress = looked.address;
    } catch (err) {
      return {
        closed: false,
        detail: `DNS lookup failed for ${host} (${err.code || err.message}); cannot verify port ${port} is closed.`,
      };
    }
  }
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (closed, detail) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ closed, detail });
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(false, `TCP ${host}:${port} (${targetAddress}) accepted connection (port is publicly exposed!)`));
    socket.once('timeout', () => finish(true, `TCP ${host}:${port} (${targetAddress}) timed out (filtered by firewall)`));
    socket.once('error', (err) => {
      const code = err.code || '';
      if (code === 'ECONNREFUSED' || code === 'ETIMEDOUT' || code === 'EHOSTUNREACH') {
        finish(true, `TCP ${host}:${port} (${targetAddress}) closed/unreachable (${code})`);
      } else {
        finish(false, `TCP probe inconclusive for ${host}:${port} (${code || err.message})`);
      }
    });
    socket.connect(port, targetAddress);
  });
}

export async function verifyPublicHub({
  siteUrl,
  hubUrl,
  checkInviteOnly = false,
  checkOpenRegistration = false,
  checkPortClosed = false,
  timeoutMs = 10_000,
} = {}) {
  const cleanSite = trimSlash(siteUrl);
  const cleanHub = trimSlash(hubUrl);
  if (!cleanSite || !cleanHub) {
    throw new Error('verifyPublicHub requires both siteUrl and hubUrl.');
  }

  const checks = [];

  // 1. Official website homepage check
  try {
    const res = await fetchWithTimeout(`${cleanSite}/`, {}, timeoutMs);
    const text = await res.text();
    const ok = res.status === 200 && text.includes('AgentLink Studio');
    checks.push({
      name: 'site-home',
      ok,
      detail: ok ? `HTTP 200 (${text.length} bytes)` : `Expected HTTP 200 containing "AgentLink Studio", got HTTP ${res.status}`,
    });
  } catch (err) {
    checks.push({ name: 'site-home', ok: false, detail: `Request failed: ${err.message}` });
  }

  // 2. Updates manifest (/updates/latest.json) — optional before first public upload; validated strictly if present
  try {
    const res = await fetchWithTimeout(`${cleanSite}/updates/latest.json`, {}, timeoutMs);
    if (res.status === 404) {
      checks.push({
        name: 'updates-manifest',
        ok: true,
        skipped: true,
        detail: 'Not published yet (HTTP 404 — normal before uploading latest.json)',
      });
    } else if (res.status === 200) {
      const json = await res.json();
      const win = json?.platforms?.['windows-x86_64'];
      const valid = typeof json?.version === 'string' && json.version.length > 0
        && typeof win?.url === 'string' && win.url.startsWith('https://')
        && typeof win?.signature === 'string' && win.signature.length > 0;
      checks.push({
        name: 'updates-manifest',
        ok: valid,
        detail: valid ? `Valid latest.json (v${json.version})` : 'Malformed latest.json (missing version or https windows-x86_64 url/signature)',
      });
    } else {
      checks.push({ name: 'updates-manifest', ok: false, detail: `Unexpected HTTP ${res.status} on /updates/latest.json` });
    }
  } catch (err) {
    checks.push({ name: 'updates-manifest', ok: false, detail: `Failed to fetch/parse /updates/latest.json: ${err.message}` });
  }

  // 3. Hub /api/health + protocol version + security headers
  let healthBody = null;
  try {
    const res = await fetchWithTimeout(`${cleanHub}/api/health`, {}, timeoutMs);
    const body = await res.json().catch(() => null);
    healthBody = body;
    const protoHdr = res.headers.get(PROTOCOL_HEADER);
    const nosniff = res.headers.get('x-content-type-options');
    const frameDeny = res.headers.get('x-frame-options');
    const referrer = res.headers.get('referrer-policy');
    const ok = res.status === 200
      && body?.ok === true
      && body?.service === 'agentlink-hub'
      && body?.protocolVersion === PROTOCOL_VERSION
      && protoHdr === String(PROTOCOL_VERSION)
      && nosniff === 'nosniff'
      && frameDeny === 'DENY'
      && referrer === 'no-referrer';
    checks.push({
      name: 'hub-health',
      ok,
      detail: ok
        ? `HTTP 200, service=${body.service}, version=${body.version}, protocol=${body.protocolVersion}, mode=${body.registrationMode || 'unknown'}, tier=${body.tier || 'default'}, security headers intact`
        : `Health/header mismatch: status=${res.status}, proto=${protoHdr}, nosniff=${nosniff}, body=${JSON.stringify(body)}`,
    });
  } catch (err) {
    checks.push({ name: 'hub-health', ok: false, detail: `Request failed: ${err.message}` });
  }

  // 4. Protected API without protocol header MUST return 426
  try {
    const res = await fetchWithTimeout(`${cleanHub}/api/me`, {}, timeoutMs);
    const body = await res.json().catch(() => null);
    const ok = res.status === 426 && body?.error?.code === 'PROTOCOL_VERSION_MISMATCH';
    checks.push({
      name: 'hub-protocol-426',
      ok,
      detail: ok ? 'HTTP 426 PROTOCOL_VERSION_MISMATCH enforced' : `Expected 426 PROTOCOL_VERSION_MISMATCH, got HTTP ${res.status}`,
    });
  } catch (err) {
    checks.push({ name: 'hub-protocol-426', ok: false, detail: `Request failed: ${err.message}` });
  }

  // 5a. Open-registration + hardware auto-quota check (read-only via /api/health — zero junk users)
  if (checkOpenRegistration) {
    const openOk = healthBody?.registrationMode === 'open'
      && typeof healthBody?.tier === 'string'
      && Number(healthBody?.limits?.maxProjectsPerUser) >= 0
      && Number(healthBody?.limits?.maxTotalProjects) >= 0;
    checks.push({
      name: 'hub-open-registration',
      ok: openOk,
      detail: openOk
        ? `Open registration + auto-quotas active (tier=${healthBody.tier}, projects/user=${healthBody.limits.maxProjectsPerUser}, totalProjects=${healthBody.limits.maxTotalProjects})`
        : `Expected registrationMode=open with auto-quotas on /api/health, got mode=${healthBody?.registrationMode || 'unknown'}`,
    });
  }

  // 5b. Invite-only registration gate (explicit opt-in ONLY to avoid mutating an empty Hub)
  if (checkInviteOnly) {
    try {
      const res = await fetchWithTimeout(`${cleanHub}/api/users/register`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [PROTOCOL_HEADER]: String(PROTOCOL_VERSION),
        },
        body: JSON.stringify({ name: 'agentlink-probe-uninvited' }),
      }, timeoutMs);
      const body = await res.json().catch(() => null);
      const ok = res.status === 403 && body?.error?.code === 'REGISTRATION_REQUIRES_INVITE';
      checks.push({
        name: 'hub-invite-only-403',
        ok,
        detail: ok
          ? 'HTTP 403 REGISTRATION_REQUIRES_INVITE enforced (Hub is locked to invite-only)'
          : `Expected 403 REGISTRATION_REQUIRES_INVITE, got HTTP ${res.status} (${body?.error?.code || 'OPEN'}). If this ran against a fresh empty Hub, stop agentlink-hub, remove /var/lib/agentlink-hub/state.json, and run scripts/hub-init-owner.mjs first!`,
      });
    } catch (err) {
      checks.push({ name: 'hub-invite-only-403', ok: false, detail: `Request failed: ${err.message}` });
    }
  }

  // 6. Optional TCP 8787 direct exposure check
  if (checkPortClosed) {
    try {
      const hubHost = new URL(cleanHub).hostname;
      const probe = await checkTcpPortClosed(hubHost, 8787, Math.min(3000, timeoutMs));
      checks.push({
        name: 'hub-port-8787-closed',
        ok: probe.closed,
        detail: probe.detail,
      });
    } catch (err) {
      checks.push({ name: 'hub-port-8787-closed', ok: false, detail: `Port check error: ${err.message}` });
    }
  }

  return {
    ok: checks.every((c) => c.ok),
    siteUrl: cleanSite,
    hubUrl: cleanHub,
    checks,
  };
}

function isMain() {
  try { return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
  catch { return false; }
}

if (isMain()) {
  const argv = process.argv.slice(2);
  const option = (flag, fallback = null) => {
    const idx = argv.indexOf(`--${flag}`);
    return idx >= 0 && argv[idx + 1] !== undefined ? argv[idx + 1] : fallback;
  };
  const siteUrl = option('site');
  const hubUrl = option('hub');
  const checkInviteOnly = argv.includes('--check-invite-only');
  const checkOpenRegistration = argv.includes('--check-open-registration');
  const checkPortClosed = argv.includes('--check-port-closed');
  const timeoutMs = Number(option('timeout-ms', '10000')) || 10_000;
  const json = argv.includes('--json');

  if (!siteUrl || !hubUrl) {
    console.error('Usage: node scripts/verify-public-hub.mjs --site https://<domain> --hub https://hub.<domain> [--check-open-registration | --check-invite-only] [--check-port-closed] [--json]');
    process.exit(1);
  }

  const result = await verifyPublicHub({ siteUrl, hubUrl, checkInviteOnly, checkOpenRegistration, checkPortClosed, timeoutMs });
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const c of result.checks) {
      const icon = c.ok ? (c.skipped ? '○' : '✔') : '✖';
      console.log(`${icon} [${c.name}] ${c.detail}`);
    }
    console.log(result.ok ? '\nPUBLIC HUB VERIFICATION PASSED' : '\nPUBLIC HUB VERIFICATION FAILED');
  }
  process.exitCode = result.ok ? 0 : 1;
}
