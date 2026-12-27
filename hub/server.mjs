/** AgentLink Hub HTTP API + built-in Git smart HTTP (git http-backend). */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hub, HubError, projectRolePermissions } from './hub.mjs';
import { AgentLinkError } from '../src/errors.mjs';
import { spawnCapture } from '../src/spawn-capture.mjs';
import { PROTOCOL_VERSION, PROTOCOL_HEADER } from '../src/protocol.mjs';
import { createAuditLog } from './audit-log.mjs';
import { consumeRateLimit, createLoginFailureGuard } from './rate-limit.mjs';
import { probeServerHardware, resolveAutoQuotas, checkFreeDiskSpace } from './quotas.mjs';

const MAX_JSON_BODY = 2 * 1024 * 1024;
const DEFAULT_MAX_GIT_BODY = 200 * 1024 * 1024;
const APP_VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || '0.2.16'; }
  catch { return '0.2.16'; }
})();

function securityHeaders() {
  return {
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    [PROTOCOL_HEADER]: String(PROTOCOL_VERSION),
  };
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...securityHeaders(),
  });
  res.end(body);
}

function sendText(res, status, text, extra = {}) {
  const body = String(text);
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'content-length': Buffer.byteLength(body), ...securityHeaders(), ...extra });
  res.end(body);
}

async function readBuffer(req, limit) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) {
    req.resume();
    throw new HubError(413, 'BODY_TOO_LARGE', `Request body exceeds the server limit (${Math.round(limit / (1024 * 1024))} MB).`);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      throw new HubError(413, 'BODY_TOO_LARGE', `Request body exceeds the server limit (${Math.round(limit / (1024 * 1024))} MB).`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const buffer = await readBuffer(req, MAX_JSON_BODY);
  if (buffer.length === 0) return {};
  try { return JSON.parse(buffer.toString('utf8')); }
  catch { throw new HubError(400, 'INVALID_JSON', 'Request body must be valid JSON.'); }
}

function bearerToken(req) {
  const header = req.headers.authorization || '';
  const bearer = /^Bearer\s+(.+)$/i.exec(header);
  if (bearer) return bearer[1].trim();
  const basic = /^Basic\s+(.+)$/i.exec(header);
  if (basic) {
    try {
      const decoded = Buffer.from(basic[1], 'base64').toString('utf8');
      const colon = decoded.indexOf(':');
      return colon >= 0 ? decoded.slice(colon + 1) : decoded;
    } catch { return null; }
  }
  return null;
}

function errorEnvelope(error) {
  if (error instanceof HubError) {
    return { status: error.status, body: { ok: false, error: { code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }) } } };
  }
  if (error instanceof AgentLinkError) {
    return { status: error.code === 'INVALID_MANIFEST' ? 422 : 400, body: { ok: false, error: error.toJSON() } };
  }
  return null;
}

/** Serve Git smart HTTP for /git/<projectId>.git/... with member-token auth, RBAC, and per-member push namespaces. */
async function handleGitHttp(req, res, url, hub, { rateBuckets, clientAddress, apiLimit, userLimit, maxGitBodyBytes = DEFAULT_MAX_GIT_BODY, checkDisk } = {}) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return sendText(res, 405, 'Method not allowed.', { allow: 'GET, POST' });
  }
  if (rateBuckets && clientAddress && apiLimit) {
    const rate = consumeRateLimit(rateBuckets, `git:${clientAddress(req)}`, apiLimit, 60_000);
    if (!rate.allowed) {
      return sendText(res, 429, `Too many Git requests. Retry after ${rate.retryAfterSeconds} seconds.`, { 'retry-after': String(rate.retryAfterSeconds) });
    }
  }
  const match = /^\/(git|push)\/([a-zA-Z0-9_-]+)\.git(\/.*)?$/.exec(url.pathname);
  if (!match) return sendText(res, 404, 'Git repository not found.');
  const mode = match[1];
  const projectId = match[2];
  const project = hub.state.projects[projectId];
  if (!project) return sendText(res, 404, 'Git repository not found.');
  const token = bearerToken(req);
  const user = hub.userFromToken(token);
  if (!user) {
    res.writeHead(401, {
      'content-type': 'text/plain; charset=utf-8',
      'www-authenticate': 'Basic realm="AgentLink Hub"',
      ...securityHeaders(),
    });
    return res.end('Authentication required.');
  }
  res.auditUserId = user.id;
  if (rateBuckets && userLimit) {
    const userRate = consumeRateLimit(rateBuckets, `git-user:${user.id}`, userLimit, 60_000);
    if (!userRate.allowed) {
      return sendText(res, 429, `Too many Git requests from this account. Retry after ${userRate.retryAfterSeconds} seconds.`, { 'retry-after': String(userRate.retryAfterSeconds) });
    }
  }
  const member = hub.memberForUser(project, user.id);
  if (!member) return sendText(res, 403, 'Not a member of this project.');
  const perms = projectRolePermissions(member.role);

  const isReceive = url.searchParams.get('service') === 'git-receive-pack' || url.pathname.endsWith('/git-receive-pack');
  if (mode === 'git' && isReceive) {
    if (project.state === 'ready') {
      return sendText(res, 403, 'AgentLink Hub: the truth repository is read-only. Push work branches to the project push remote (/push/<project>.git) and submit them through the Hub API.');
    }
    if (!perms.managePackages) {
      return sendText(res, 403, `AgentLink Hub: your project role (${member.role}) cannot upload the initial repository.`);
    }
  }
  if (mode === 'push' && isReceive && !perms.claim) {
    return sendText(res, 403, `AgentLink Hub: your project role (${member.role}) cannot push work branches.`);
  }

  let body = Buffer.alloc(0);
  if (req.method === 'POST') {
    if (isReceive && checkDisk) {
      const disk = checkDisk();
      if (!disk.ok) {
        return sendText(res, 507, `AgentLink Hub: server disk space is low (${disk.freeMb} MB free, minimum ${disk.minFreeDiskMb} MB required). Push rejected to protect the server.`);
      }
    }
    try {
      body = await readBuffer(req, maxGitBodyBytes);
    } catch (error) {
      if (error instanceof HubError) return sendText(res, error.status, error.message);
      throw error;
    }
  }
  const subpath = match[3] ?? '/';
  const env = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE']) delete env[key];
  const safeMemberNamespace = mode === 'push' && /^[A-Za-z0-9_-]+$/.test(member.id) ? `member_${member.id}` : undefined;
  Object.assign(env, {
    GIT_PROJECT_ROOT: mode === 'push' ? hub.git.pushReposDir : hub.git.reposDir,
    GIT_HTTP_EXPORT_ALL: '1',
    ...(safeMemberNamespace ? { GIT_NAMESPACE: safeMemberNamespace } : {}),
    PATH_INFO: `/${projectId}.git${subpath}`,
    REQUEST_METHOD: req.method,
    QUERY_STRING: url.search ? url.search.slice(1) : '',
    CONTENT_TYPE: req.headers['content-type'] || '',
    CONTENT_LENGTH: String(body.length),
    REMOTE_USER: user.id,
    REMOTE_ADDR: req.socket.remoteAddress || '127.0.0.1',
    SERVER_PROTOCOL: `HTTP/${req.httpVersion}`,
    SERVER_NAME: 'agentlink-hub',
    SERVER_PORT: String(req.socket.localPort ?? 0),
    HTTP_GIT_PROTOCOL: req.headers['git-protocol'] || '',
    GIT_PROTOCOL: req.headers['git-protocol'] || '',
    REMOTE_USER_ID: user.id,
    PROJECT_ID: projectId,
  });

  const result = spawnCapture('git', ['http-backend'], {
    env, input: body, raw: true, maxBuffer: 256 * 1024 * 1024, windowsHide: true,
  });
  if (process.env.AGENTLINK_HUB_DEBUG_GIT) {
    console.error('[hub-git]', mode, req.method, url.pathname, 'root=', env.GIT_PROJECT_ROOT, 'path=', env.PATH_INFO, 'status=', result.status, 'stderr=', String(result.stderr ?? '').slice(0, 500));
  }
  if (result.error) return sendText(res, 500, `git http-backend could not start: ${result.error.message}`);
  const output = result.stdout;
  if (!output || output.length === 0) {
    return sendText(res, 500, `git http-backend failed (${result.status}): ${String(result.stderr ?? '').slice(0, 1000)}`);
  }
  let headerEnd = output.indexOf(Buffer.from('\r\n\r\n'));
  let sepLength = 4;
  if (headerEnd < 0) { headerEnd = output.indexOf(Buffer.from('\n\n')); sepLength = 2; }
  if (headerEnd < 0) return sendText(res, 500, 'git http-backend returned malformed CGI output.');
  const headerText = output.subarray(0, headerEnd).toString('utf8');
  const responseBody = output.subarray(headerEnd + sepLength);
  let status = 200;
  const headers = {};
  for (const line of headerText.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (name.toLowerCase() === 'status') status = Number.parseInt(value, 10) || 200;
    else headers[name] = value;
  }
  res.writeHead(status, { ...securityHeaders(), ...headers });
  res.end(responseBody);
}

/**
 * @param {{dataDir: string, host?: string, port?: number, quiet?: boolean, registerLimitPerMinute?: number, apiLimitPerMinute?: number, userLimitPerMinute?: number, authAttemptLimitPerMinute?: number, trustProxy?: boolean, allowOpenRegistration?: boolean, loginFailureLimit?: number, loginLockSeconds?: number, loginWindowSeconds?: number}} options
 */
export async function createHubServer(options) {
  const {
    dataDir, host = '127.0.0.1', port = 8787, quiet = true,
    registerLimitPerMinute, registerLimitPerDay, projectCreateLimitPerHour,
    maxProjectsPerUser, maxTotalProjects, maxTotalUsers, maxGitBodyMb, minFreeDiskMb,
    apiLimitPerMinute, userLimitPerMinute, authAttemptLimitPerMinute,
    trustProxy = process.env.AGENTLINK_HUB_TRUST_PROXY === '1',
    allowOpenRegistration = process.env.AGENTLINK_HUB_ALLOW_OPEN_REGISTRATION === '1',
    loginFailureLimit, loginLockSeconds, loginWindowSeconds,
    statfsImpl,
  } = options;
  if (!dataDir) throw new Error('createHubServer needs dataDir.');
  const hardware = probeServerHardware(dataDir, { statfsImpl });
  const quotas = resolveAutoQuotas({
    ...hardware,
    env: process.env,
    overrides: {
      maxProjectsPerUser,
      maxTotalProjects,
      maxTotalUsers,
      maxGitBodyMb,
      minFreeDiskMb,
      registerLimitPerMinute,
      registerLimitPerDay,
      projectCreateLimitPerHour,
    },
  });
  const hub = new Hub({ dataDir, quotas });
  const auditLog = createAuditLog(dataDir);
  const registerLimit = quotas.registerLimitPerMinute;
  const registerDailyLimit = quotas.registerLimitPerDay;
  const projectCreateHourlyLimit = quotas.projectCreateLimitPerHour;
  const maxGitBodyBytes = quotas.maxGitBodyMb * 1024 * 1024;
  const checkDisk = () => checkFreeDiskSpace(dataDir, quotas.minFreeDiskMb, statfsImpl);
  const apiLimitNumber = Number(apiLimitPerMinute ?? process.env.AGENTLINK_HUB_API_RATE_LIMIT ?? 600);
  const apiLimit = Number.isFinite(apiLimitNumber) && apiLimitNumber > 0 ? Math.floor(apiLimitNumber) : 600;
  const authAttemptLimitNumber = Number(authAttemptLimitPerMinute ?? process.env.AGENTLINK_HUB_AUTH_RATE_LIMIT ?? 20);
  const authAttemptLimit = Number.isFinite(authAttemptLimitNumber) && authAttemptLimitNumber > 0 ? Math.floor(authAttemptLimitNumber) : 20;
  const userLimitNumber = Number(userLimitPerMinute ?? process.env.AGENTLINK_HUB_USER_RATE_LIMIT ?? 300);
  const userLimit = Number.isFinite(userLimitNumber) && userLimitNumber > 0 ? Math.floor(userLimitNumber) : 300;
  const failureLimitNumber = Number(loginFailureLimit ?? process.env.AGENTLINK_HUB_LOGIN_FAILURE_LIMIT ?? 5);
  const failureLimit = Number.isFinite(failureLimitNumber) && failureLimitNumber > 0 ? Math.floor(failureLimitNumber) : 5;
  const lockSecondsNumber = Number(loginLockSeconds ?? process.env.AGENTLINK_HUB_LOGIN_LOCK_SECONDS ?? 300);
  const lockMs = (Number.isFinite(lockSecondsNumber) && lockSecondsNumber > 0 ? Math.floor(lockSecondsNumber) : 300) * 1000;
  const windowSecondsNumber = Number(loginWindowSeconds ?? process.env.AGENTLINK_HUB_LOGIN_WINDOW_SECONDS ?? 900);
  const windowMs = (Number.isFinite(windowSecondsNumber) && windowSecondsNumber > 0 ? Math.floor(windowSecondsNumber) : 900) * 1000;
  const loginGuard = createLoginFailureGuard({ failureLimit, windowMs, lockMs });
  const rateBuckets = new Map();
  // Only trust X-Forwarded-For when a reverse proxy overwrites it. Never
  // enable this on a directly exposed listener (clients could spoof the key).
  function clientAddress(req) {
    if (trustProxy) {
      const raw = req.headers['x-forwarded-for'];
      const forwarded = Array.isArray(raw) ? raw[0] : raw;
      const first = String(forwarded || '').split(',')[0].trim();
      if (first) return first;
    }
    return req.socket.remoteAddress || 'unknown';
  }
  function limitAuthAttempt(req, res, purpose) {
    const rate = consumeRateLimit(rateBuckets, `${purpose}:${clientAddress(req)}`, authAttemptLimit, 60_000);
    if (rate.allowed) return true;
    res.setHeader('retry-after', String(rate.retryAfterSeconds));
    sendJson(res, 429, { ok: false, error: { code: 'RATE_LIMITED', message: `Too many ${purpose} attempts. Retry after ${rate.retryAfterSeconds} seconds.` } });
    return false;
  }

  const routes = [
    ['GET', /^\/api\/health$/, false, async () => ({
      ok: true,
      service: 'agentlink-hub',
      version: APP_VERSION,
      protocolVersion: PROTOCOL_VERSION,
      registrationMode: allowOpenRegistration ? 'open' : 'invite-only',
      tier: quotas.tier,
      limits: {
        maxProjectsPerUser: quotas.maxProjectsPerUser,
        maxTotalProjects: quotas.maxTotalProjects,
        maxTotalUsers: quotas.maxTotalUsers,
        maxGitBodyMb: quotas.maxGitBodyMb,
      },
      time: new Date().toISOString(),
    })],
    ['POST', /^\/api\/users\/register$/, false, async ({ req, res, body }) => {
      const addr = clientAddress(req);
      if (registerLimit > 0) {
        const rate = consumeRateLimit(rateBuckets, `register:${addr}`, registerLimit, 60_000);
        if (!rate.allowed) {
          res.setHeader('retry-after', String(rate.retryAfterSeconds));
          sendJson(res, 429, { ok: false, error: { code: 'RATE_LIMITED', message: 'Too many new registrations from this address. Retry later.' } });
          return undefined;
        }
      }
      if (registerDailyLimit > 0) {
        const daily = consumeRateLimit(rateBuckets, `register-day:${addr}`, registerDailyLimit, 24 * 3600_000);
        if (!daily.allowed) {
          res.setHeader('retry-after', String(daily.retryAfterSeconds));
          sendJson(res, 429, { ok: false, error: { code: 'RATE_LIMITED', message: 'Daily registration limit reached for this address. Retry tomorrow.' } });
          return undefined;
        }
      }
      const inviteCode = typeof body.inviteCode === 'string' ? body.inviteCode.trim() : '';
      if (!allowOpenRegistration && Object.keys(hub.state.users).length > 0) {
        if (!inviteCode) {
          return sendJson(res, 403, { ok: false, error: { code: 'REGISTRATION_REQUIRES_INVITE', message: 'This Hub is invite-only. Use a valid invite code to create an account.' } });
        }
        return { ok: true, ...hub.registerWithInvite(body.name, inviteCode) };
      }
      const created = hub.createUser(body.name);
      return { ok: true, ...created };
    }],
    ['POST', /^\/api\/auth\/refresh$/, false, async ({ req, res, body }) => {
      if (!limitAuthAttempt(req, res, 'refresh')) return undefined;
      return { ok: true, ...hub.refreshSession(body.refreshToken) };
    }],
    ['POST', /^\/api\/auth\/logout$/, true, async ({ user }) => ({ ok: true, ...hub.revokeSession(user.id) })],
    ['POST', /^\/api\/auth\/login$/, false, async ({ req, res, body }) => {
      if (!limitAuthAttempt(req, res, 'login')) return undefined;
      const accountKey = String(body.name ?? '').trim().toLowerCase();
      const gate = loginGuard.check(accountKey);
      if (gate.locked) {
        res.setHeader('retry-after', String(gate.retryAfterSeconds));
        return sendJson(res, 429, { ok: false, error: { code: 'ACCOUNT_TEMPORARILY_LOCKED', message: `Too many failed login attempts for this account. Retry after ${gate.retryAfterSeconds} seconds.`, details: { retryAfterSeconds: gate.retryAfterSeconds } } });
      }
      try {
        const result = hub.loginWithPassword(body.name, body.password);
        loginGuard.succeed(accountKey);
        return { ok: true, ...result };
      } catch (error) {
        if (error.code === 'INVALID_CREDENTIALS') loginGuard.fail(accountKey);
        throw error;
      }
    }],
    ['POST', /^\/api\/auth\/password$/, true, async ({ user, body }) => ({ ok: true, ...hub.setPassword(user.id, body.newPassword, body.currentPassword) })],
    ['POST', /^\/api\/auth\/recover$/, false, async ({ req, res, body }) => {
      if (!limitAuthAttempt(req, res, 'recovery')) return undefined;
      return { ok: true, ...hub.recoverWithPassword(body.name, body.recoveryCode, body.newPassword) };
    }],
    ['GET', /^\/api\/me$/, true, async ({ user }) => ({
      ok: true,
      user: hub.publicUser(user),
      quotas: {
        tier: quotas.tier,
        ownedProjects: hub.ownedProjectCount(user.id),
        maxProjectsPerUser: quotas.maxProjectsPerUser,
        totalProjects: Object.keys(hub.state.projects).length,
        maxTotalProjects: quotas.maxTotalProjects,
        maxGitBodyMb: quotas.maxGitBodyMb,
      },
    })],
    ['PATCH', /^\/api\/me$/, true, async ({ user, body }) => ({ ok: true, user: hub.renameUser(user.id, body.name) })],

    ['GET', /^\/api\/projects$/, true, async ({ user }) => ({ ok: true, projects: hub.listProjectsForUser(user.id) })],
    ['POST', /^\/api\/projects$/, true, async ({ res, user, body }) => {
      const disk = checkDisk();
      if (!disk.ok) {
        return sendJson(res, 507, {
          ok: false,
          error: {
            code: 'DISK_SPACE_LOW',
            message: `Server disk space is below the safety floor (${disk.freeMb} MB free, minimum ${disk.minFreeDiskMb} MB required).`,
            details: { freeMb: disk.freeMb, minFreeDiskMb: disk.minFreeDiskMb },
          },
        });
      }
      if (projectCreateHourlyLimit > 0) {
        const rate = consumeRateLimit(rateBuckets, `project-create-hour:${user.id}`, projectCreateHourlyLimit, 3600_000);
        if (!rate.allowed) {
          res.setHeader('retry-after', String(rate.retryAfterSeconds));
          return sendJson(res, 429, {
            ok: false,
            error: {
              code: 'RATE_LIMITED',
              message: `Too many projects created recently. Retry after ${rate.retryAfterSeconds} seconds.`,
              details: { retryAfterSeconds: rate.retryAfterSeconds, limitPerHour: projectCreateHourlyLimit },
            },
          });
        }
      }
      const view = hub.createProject(user.id, body);
      return { ok: true, ...view };
    }],
    ['POST', /^\/api\/invites\/accept$/, true, async ({ req, res, user, body }) => {
      if (!limitAuthAttempt(req, res, 'invite')) return undefined;
      const view = hub.acceptInvite(user.id, body.code);
      return { ok: true, ...view };
    }],

    ['GET', /^\/api\/projects\/([^/]+)$/, true, async ({ user, params }) => ({ ok: true, ...hub.getProjectView(params[0], user.id) })],
    ['DELETE', /^\/api\/projects\/([^/]+)$/, true, async ({ user, params }) => ({ ok: true, ...hub.deleteUploadingProject(user.id, params[0]) })],
    ['POST', /^\/api\/projects\/([^/]+)\/presence$/, true, async ({ user, params }) => ({ ok: true, ...hub.touchPresence(user.id, params[0]) })],
    ['DELETE', /^\/api\/projects\/([^/]+)\/presence$/, true, async ({ user, params }) => ({ ok: true, ...hub.leavePresence(user.id, params[0]) })],
    ['POST', /^\/api\/projects\/([^/]+)\/activate$/, true, async ({ user, params }) => ({ ok: true, ...hub.activateProject(user.id, params[0]) })],
    ['GET', /^\/api\/projects\/([^/]+)\/tree$/, true, async ({ user, params }) => ({ ok: true, ...hub.getTree(user.id, params[0]) })],
    ['POST', /^\/api\/projects\/([^/]+)\/members$/, true, async ({ user, params, body }) => {
      const result = hub.inviteMember(user.id, params[0], body);
      return { ok: true, project: result.view.project, invite: result.member };
    }],
    ['POST', /^\/api\/projects\/([^/]+)\/members\/([^/]+)\/invite\/revoke$/, true, async ({ user, params }) => ({ ok: true, ...hub.revokeInvite(user.id, params[0], params[1]) })],
    ['POST', /^\/api\/projects\/([^/]+)\/members\/([^/]+)\/invite\/renew$/, true, async ({ user, params, body }) => {
      const result = hub.renewInvite(user.id, params[0], params[1], body);
      return { ok: true, project: result.view.project, invite: result.member };
    }],
    ['PATCH', /^\/api\/projects\/([^/]+)\/members\/([^/]+)$/, true, async ({ user, params, body }) => ({ ok: true, ...hub.changeMemberRole(user.id, params[0], params[1], body.role) })],
    ['DELETE', /^\/api\/projects\/([^/]+)\/members\/([^/]+)$/, true, async ({ user, params }) => ({ ok: true, ...hub.removeMember(user.id, params[0], params[1]) })],
    ['POST', /^\/api\/projects\/([^/]+)\/transfer-owner$/, true, async ({ user, params, body }) => ({ ok: true, ...hub.transferOwnership(user.id, params[0], body.memberId) })],
    ['POST', /^\/api\/projects\/([^/]+)\/leave$/, true, async ({ user, params }) => ({ ok: true, ...hub.leaveProject(user.id, params[0]) })],

    ['POST', /^\/api\/projects\/([^/]+)\/packages$/, true, async ({ user, params, body }) => ({ ok: true, ...hub.createPackage(user.id, params[0], body) })],
    ['PATCH', /^\/api\/projects\/([^/]+)\/packages\/([^/]+)$/, true, async ({ user, params, body }) => ({ ok: true, ...hub.updatePackage(user.id, params[0], params[1], body) })],
    ['DELETE', /^\/api\/projects\/([^/]+)\/packages\/([^/]+)$/, true, async ({ user, params, url: reqUrl }) => {
      const rawRev = reqUrl.searchParams.get('expectedRevision');
      const expectedRevision = rawRev !== null && rawRev !== '' ? Number(rawRev) : undefined;
      return { ok: true, ...hub.deletePackage(user.id, params[0], params[1], { expectedRevision }) };
    }],

    ['POST', /^\/api\/projects\/([^/]+)\/packages\/([^/]+)\/claim$/, true, async ({ user, params, body }) => {
      const result = hub.claimPackage(user.id, params[0], params[1], { ttlSeconds: body.ttlSeconds });
      return { ok: true, ...result.view, lease: result.lease };
    }],
    ['POST', /^\/api\/projects\/([^/]+)\/packages\/([^/]+)\/renew$/, true, async ({ user, params, body }) => {
      const result = hub.renewLease(user.id, params[0], params[1], { token: body.token, ttlSeconds: body.ttlSeconds });
      return { ok: true, ...result.view, lease: result.lease };
    }],
    ['POST', /^\/api\/projects\/([^/]+)\/packages\/([^/]+)\/release$/, true, async ({ user, params, body }) => {
      const result = hub.releaseLease(user.id, params[0], params[1], { token: body.token });
      return { ok: true, ...result.view };
    }],
    ['POST', /^\/api\/projects\/([^/]+)\/packages\/([^/]+)\/submit$/, true, async ({ user, params, body }) => {
      const result = hub.submitPackage(user.id, params[0], params[1], body);
      return { ok: true, ...result.view };
    }],
    ['POST', /^\/api\/projects\/([^/]+)\/packages\/([^/]+)\/integrate$/, true, async ({ user, params }) => {
      const result = hub.integratePackage(user.id, params[0], params[1]);
      return { ok: true, ...result.view };
    }],
  ];

  const server = http.createServer(async (req, res) => {
    let url;
    try { url = new URL(req.url || '/', 'http://agentlink.local'); }
    catch { return sendText(res, 400, 'Bad URL.'); }
    const startedAt = Date.now();
    res.on('finish', () => {
      if (url.pathname === '/api/health') return;
      auditLog.record({
        ip: clientAddress(req), method: req.method, path: url.pathname,
        status: res.statusCode, userId: res.auditUserId || null,
        code: res.auditCode || null, durationMs: Date.now() - startedAt,
      });
    });
    try {
      if (url.pathname.startsWith('/git/') || url.pathname.startsWith('/push/')) {
        await handleGitHttp(req, res, url, hub, { rateBuckets, clientAddress, apiLimit, userLimit, maxGitBodyBytes, checkDisk });
        return;
      }
      if (!url.pathname.startsWith('/api/')) return sendText(res, 404, 'Not found.');
      if (url.pathname !== '/api/health') {
        const received = req.headers[PROTOCOL_HEADER];
        if (String(received ?? '') !== String(PROTOCOL_VERSION)) {
          return sendJson(res, 426, {
            ok: false,
            error: {
              code: 'PROTOCOL_VERSION_MISMATCH',
              message: `This Hub requires AgentLink protocol v${PROTOCOL_VERSION} (received ${received ?? 'none'}). Update Studio and Hub to matching releases.`,
              details: { required: PROTOCOL_VERSION, received: received ?? null },
            },
          });
        }
        const rate = consumeRateLimit(rateBuckets, `api:${clientAddress(req)}`, apiLimit, 60_000);
        if (!rate.allowed) {
          res.setHeader('retry-after', String(rate.retryAfterSeconds));
          return sendJson(res, 429, {
            ok: false,
            error: {
              code: 'RATE_LIMITED',
              message: `Too many API requests from this address. Retry after ${rate.retryAfterSeconds} seconds.`,
              details: { retryAfterSeconds: rate.retryAfterSeconds, limitPerMinute: apiLimit },
            },
          });
        }
      }
      let methodMatched = false;
      for (const [method, pattern, needsAuth, handler] of routes) {
        const match = pattern.exec(url.pathname);
        if (!match) continue;
        methodMatched = true;
        if (req.method !== method) continue;
        let user = null;
        if (needsAuth) {
          user = hub.userFromToken(bearerToken(req));
          if (!user) return sendJson(res, 401, { ok: false, error: { code: 'UNAUTHENTICATED', message: 'Register or sign in to this Hub first.' } });
          res.auditUserId = user.id;
          const userRate = consumeRateLimit(rateBuckets, `user:${user.id}`, userLimit, 60_000);
          if (!userRate.allowed) {
            res.setHeader('retry-after', String(userRate.retryAfterSeconds));
            return sendJson(res, 429, { ok: false, error: { code: 'RATE_LIMITED', message: `Too many API requests from this account. Retry after ${userRate.retryAfterSeconds} seconds.`, details: { retryAfterSeconds: userRate.retryAfterSeconds, limitPerMinute: userLimit } } });
          }
        }
        const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readJson(req) : {};
        const params = match.slice(1).map((value) => decodeURIComponent(value));
        const result = await handler({ req, res, user, body, params, url });
        if (!res.writableEnded) sendJson(res, 200, result);
        return;
      }
      if (methodMatched) return sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: `${req.method} is not supported for ${url.pathname}.` } });
      return sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: `No API route ${url.pathname}.` } });
    } catch (error) {
      const envelope = errorEnvelope(error);
      if (envelope) {
        res.auditCode = envelope.body.error?.code || null;
        if (!res.headersSent) sendJson(res, envelope.status, envelope.body);
        else try { res.end(); } catch { /* ignore */ }
        return;
      }
      if (!quiet) console.error('[hub] unhandled error:', error);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error. Check Hub logs.' } });
      else try { res.end(); } catch { /* ignore */ }
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => { server.off('error', reject); resolve(); });
  });
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const url = `http://${displayHost}:${actualPort}`;

  return {
    server, hub, port: actualPort, host, url, quotas,
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
      hub.save();
    },
  };
}

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family === 'IPv4' && !item.internal) out.push(item.address);
    }
  }
  return out;
}

function isMain() {
  try { return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
  catch { return false; }
}

if (isMain()) {
  const args = process.argv.slice(2);
  const option = (name, fallback) => {
    const index = args.indexOf(`--${name}`);
    return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
  };
  const dataDir = path.resolve(option('data', path.join(process.cwd(), '.agentlink-hub-data')));
  const host = option('host', '127.0.0.1');
  const port = Number(option('port', process.env.AGENTLINK_HUB_PORT || 8787));
  const quiet = args.includes('--quiet');
  const hubServer = await createHubServer({ dataDir, host, port, quiet });
  const q = hubServer.quotas;
  console.log(`AgentLink Hub listening: ${hubServer.url}`);
  console.log(`Data directory: ${dataDir}`);
  console.log(`Auto-quotas [${q.tier}] (${q.totalDiskGiB} GiB disk, ${q.totalMemoryGiB} GiB RAM): registration=${process.env.AGENTLINK_HUB_ALLOW_OPEN_REGISTRATION === '1' ? 'open' : 'invite-only'}, projects/user=${q.maxProjectsPerUser}, totalProjects=${q.maxTotalProjects}, totalUsers=${q.maxTotalUsers}, maxGitBody=${q.maxGitBodyMb}MB, minFreeDisk=${q.minFreeDiskMb}MB`);
  if (host === '0.0.0.0' || host === '::') {
    for (const address of lanAddresses()) console.log(`LAN: http://${address}:${hubServer.port}`);
  }
  const shutdown = async () => { try { await hubServer.close(); } catch { /* ignore */ } process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
