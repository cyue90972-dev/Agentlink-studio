/**
 * AgentLink Hub — authoritative multi-member coordination state.
 *
 * The store is a single JSON document (small-team MVP) protected by the Node
 * event loop; Git bare repositories hold the actual source. Every mutation is
 * persisted synchronously before the API returns.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, createHash, scryptSync, timingSafeEqual } from 'node:crypto';
import { AgentLinkError } from '../src/errors.mjs';
import { validateManifest } from '../src/manifest.mjs';
import { scopeCoversPath } from '../src/scope.mjs';
import { HubGitService } from './git-service.mjs';

export class HubError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'HubError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const MAX_MESSAGE = 2000;
const DEFAULT_INVITE_TTL_SECONDS = 7 * 24 * 3600;
const MAX_INVITE_TTL_SECONDS = 30 * 24 * 3600;
const ACCESS_TOKEN_TTL_SECONDS = 24 * 3600;
const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 3600;
export const MAX_ONLINE_WORKERS = 5;
export const ONLINE_PRESENCE_TTL_SECONDS = 75;
export const PROJECT_ROLES = Object.freeze(['owner', 'admin', 'reviewer', 'member', 'viewer']);

export function projectRolePermissions(role) {
  const owner = role === 'owner';
  const admin = role === 'admin';
  return Object.freeze({
    managePackages: owner || admin,
    createPackage: owner || admin || role === 'member',
    manageMembers: owner || admin,
    integrate: owner || admin || role === 'reviewer',
    claim: owner || admin || role === 'member',
    transferOwnership: owner,
  });
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function randomId(prefix, bytes = 6) {
  return `${prefix}_${randomBytes(bytes).toString('hex')}`;
}

function nowIso(now = Date.now()) {
  return new Date(now).toISOString();
}

function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$16384$8$1$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const [algo, n, r, p, saltHex, hashHex] = stored.split('$');
  if (algo !== 'scrypt' || !saltHex || !hashHex) return false;
  try {
    const expected = Buffer.from(hashHex, 'hex');
    const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length, { N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch { return false; }
}

function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 256) {
    throw new HubError(400, 'WEAK_PASSWORD', 'Password must contain 8 to 256 characters.');
  }
}

function cleanName(value, label = 'name', max = 60) {
  if (typeof value !== 'string') throw new HubError(400, 'INVALID_NAME', `${label} must be a string.`);
  const text = value.trim();
  if (!text) throw new HubError(400, 'INVALID_NAME', `${label} cannot be empty.`);
  if (text.length > max) throw new HubError(400, 'INVALID_NAME', `${label} cannot exceed ${max} characters.`);
  return text;
}

function slugBase(text, fallback = 'member') {
  const base = String(text).normalize('NFKD').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return base || fallback;
}

function uniqueId(base, used) {
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    const tail = `-${suffix}`;
    candidate = `${base.slice(0, 40 - tail.length)}${tail}`;
    suffix += 1;
  }
  return candidate;
}

function tail(value, max = 4000) {
  const text = String(value ?? '').trim();
  return text.length > max ? text.slice(-max) : text;
}

function cleanMessage(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new HubError(400, 'INVALID_MESSAGE', 'message must be a string.');
  const text = value.trim();
  if (text.length > MAX_MESSAGE) throw new HubError(400, 'INVALID_MESSAGE', `message cannot exceed ${MAX_MESSAGE} characters.`);
  return text;
}

function cleanRuntime(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  try {
    const text = JSON.stringify(value);
    if (text.length > 8000) return null;
    return JSON.parse(text);
  } catch { return null; }
}

function validBranch(branch) {
  return typeof branch === 'string'
    && branch.length > 0 && branch.length <= 100
    && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch)
    && !branch.includes('..')
    && !branch.endsWith('/')
    && !branch.endsWith('.lock');
}

function newPackageState() {
  return { generation: 0, state: 'idle', lease: null, submission: null };
}

export class Hub {
  constructor({ dataDir, quotas = {} }) {
    this.dataDir = path.resolve(dataDir);
    this.quotas = {
      maxProjectsPerUser: Number(quotas.maxProjectsPerUser ?? 0) || 0,
      maxTotalProjects: Number(quotas.maxTotalProjects ?? 0) || 0,
      maxTotalUsers: Number(quotas.maxTotalUsers ?? 0) || 0,
    };
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.stateFile = path.join(this.dataDir, 'state.json');
    const tryLoad = (file) => {
      if (!fs.existsSync(file)) return null;
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        return parsed?.version === 1 && parsed.users && parsed.projects ? parsed : null;
      } catch { return null; }
    };
    const primary = tryLoad(this.stateFile);
    if (primary) this.state = primary;
    else {
      const backup = tryLoad(`${this.stateFile}.bak`);
      if (backup) {
        this.state = backup;
        this._skipBackupOnce = true;
        this.save(); // restore the last known-good state to state.json
      } else if (fs.existsSync(this.stateFile)) {
        throw new Error('Unsupported or damaged Hub state file. Restore state.json from a backup.');
      } else {
      this.state = { version: 1, createdAt: nowIso(), users: {}, projects: {} };
      this.save();
      }
    }
    this.git = new HubGitService({ dataDir: this.dataDir });
  }

  save() {
    const temp = `${this.stateFile}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(this.state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    if (fs.existsSync(this.stateFile) && !this._skipBackupOnce) {
      try { fs.copyFileSync(this.stateFile, `${this.stateFile}.bak`); } catch { /* best effort */ }
    }
    this._skipBackupOnce = false;
    fs.renameSync(temp, this.stateFile);
  }

  // ---------- users and auth ----------

  createUser(rawName) {
    const name = cleanName(rawName, 'name');
    const userCount = Object.keys(this.state.users).length;
    if (this.quotas.maxTotalUsers > 0 && userCount >= this.quotas.maxTotalUsers) {
      throw new HubError(403, 'HUB_USER_LIMIT_REACHED', `This Hub has reached its maximum account capacity (${this.quotas.maxTotalUsers} accounts).`, {
        limit: this.quotas.maxTotalUsers,
        count: userCount,
      });
    }
    const userId = randomId('u', 5);
    const user = { id: userId, name, createdAt: nowIso() };
    const session = this._issueSession(user);
    this.state.users[userId] = user;
    this.save();
    return { user: this.publicUser(user), ...session };
  }

  _issueSession(user, now = Date.now()) {
    const token = `alt_${randomBytes(24).toString('base64url')}`;
    const refreshToken = `alr_${randomBytes(32).toString('base64url')}`;
    user.tokenHash = sha256(token);
    user.tokenExpiresAt = nowIso(now + ACCESS_TOKEN_TTL_SECONDS * 1000);
    user.refreshHash = sha256(refreshToken);
    user.refreshExpiresAt = nowIso(now + REFRESH_TOKEN_TTL_SECONDS * 1000);
    return { token, expiresAt: user.tokenExpiresAt, refreshToken, refreshExpiresAt: user.refreshExpiresAt };
  }

  publicUser(user) {
    return { id: user.id, name: user.name, createdAt: user.createdAt, hasPassword: Boolean(user.passwordHash) };
  }

  setPassword(userId, newPassword, currentPassword) {
    const user = this.requireUser(userId);
    validatePassword(newPassword);
    const nameKey = user.name.trim().toLowerCase();
    if (Object.values(this.state.users).some((u) => u.id !== userId && u.passwordHash && u.name.trim().toLowerCase() === nameKey)) {
      throw new HubError(409, 'ACCOUNT_NAME_TAKEN', 'Another password account already uses this name. Rename this account before setting a password.');
    }
    if (user.passwordHash && !verifyPassword(currentPassword, user.passwordHash)) {
      throw new HubError(403, 'CURRENT_PASSWORD_INVALID', 'The current password is incorrect.');
    }
    user.passwordHash = hashPassword(newPassword);
    const recoveryCode = `alrc_${randomBytes(18).toString('base64url')}`;
    user.recoveryHash = sha256(recoveryCode);
    this.save();
    return { user: this.publicUser(user), recoveryCode };
  }

  loginWithPassword(name, password) {
    const nameKey = String(name ?? '').trim().toLowerCase();
    const candidates = Object.values(this.state.users).filter((u) => u.passwordHash && u.name.trim().toLowerCase() === nameKey);
    for (const user of candidates) {
      if (!verifyPassword(password, user.passwordHash)) continue;
      const session = this._issueSession(user);
      this.save();
      return { user: this.publicUser(user), ...session };
    }
    throw new HubError(401, 'INVALID_CREDENTIALS', 'Account name or password is incorrect.');
  }

  recoverWithPassword(name, recoveryCode, newPassword) {
    validatePassword(newPassword);
    const nameKey = String(name ?? '').trim().toLowerCase();
    const candidateHash = sha256(String(recoveryCode ?? ''));
    const candidates = Object.values(this.state.users).filter((u) => u.passwordHash && u.name.trim().toLowerCase() === nameKey);
    let user = null;
    for (const candidate of candidates) {
      if (!candidate.recoveryHash || candidate.recoveryHash.length !== candidateHash.length) continue;
      if (timingSafeEqual(Buffer.from(candidate.recoveryHash, 'hex'), Buffer.from(candidateHash, 'hex'))) { user = candidate; break; }
    }
    if (!user) throw new HubError(401, 'RECOVERY_INVALID', 'Account name or recovery code is incorrect.');
    user.passwordHash = hashPassword(newPassword);
    const nextRecoveryCode = `alrc_${randomBytes(18).toString('base64url')}`;
    user.recoveryHash = sha256(nextRecoveryCode);
    const session = this._issueSession(user);
    this.save();
    return { user: this.publicUser(user), ...session, recoveryCode: nextRecoveryCode };
  }

  renameUser(userId, rawName) {
    const user = this.requireUser(userId);
    const name = cleanName(rawName, 'name');
    user.name = name;
    for (const project of Object.values(this.state.projects)) {
      let touched = false;
      for (const member of project.members) {
        if (member.userId === userId) { member.name = name; touched = true; }
      }
      if (touched) project.manifest = this.buildManifest(project, project.manifest.packages);
    }
    this.save();
    return this.publicUser(user);
  }

  userFromToken(token) {
    if (typeof token !== 'string' || !token) return null;
    const hash = sha256(token);
    for (const user of Object.values(this.state.users)) {
      if (user.tokenHash !== hash) continue;
      // Users created before token TTL existed had no tokenExpiresAt. Keep
      // accepting those legacy sessions; every newly issued session expires.
      if (!user.tokenExpiresAt || Date.parse(user.tokenExpiresAt) > Date.now()) return user;
    }
    return null;
  }

  refreshSession(refreshToken) {
    if (typeof refreshToken !== 'string' || !refreshToken) {
      throw new HubError(401, 'REFRESH_INVALID', 'The refresh token is invalid or expired. Sign in again.');
    }
    const hash = sha256(refreshToken);
    const user = Object.values(this.state.users).find((candidate) => candidate.refreshHash === hash);
    if (!user) throw new HubError(401, 'REFRESH_INVALID', 'The refresh token is invalid or expired. Sign in again.');
    if (!user.refreshExpiresAt || Date.parse(user.refreshExpiresAt) <= Date.now()) {
      throw new HubError(401, 'REFRESH_INVALID', 'The refresh token is invalid or expired. Sign in again.');
    }
    const session = this._issueSession(user);
    this.save();
    return { user: this.publicUser(user), ...session };
  }

  revokeSession(userId) {
    const user = this.requireUser(userId);
    user.tokenHash = null;
    user.tokenExpiresAt = null;
    user.refreshHash = null;
    user.refreshExpiresAt = null;
    for (const project of Object.values(this.state.projects)) {
      if (!project.presence) continue;
      for (const m of project.members) {
        if (m.userId === userId) delete project.presence[m.id];
      }
    }
    this.save();
    return { revoked: true };
  }

  requireUser(userId) {
    const user = this.state.users[userId];
    if (!user) throw new HubError(401, 'UNAUTHENTICATED', 'Unknown user. Register this device first.');
    return user;
  }

  // ---------- internal helpers ----------

  getProjectOrThrow(projectId) {
    const project = this.state.projects[projectId];
    if (!project) throw new HubError(404, 'PROJECT_NOT_FOUND', `Project ${projectId} was not found.`);
    return project;
  }

  memberForUser(project, userId) {
    return project.members.find((member) => member.userId === userId) ?? null;
  }

  requireMember(project, userId) {
    const member = this.memberForUser(project, userId);
    if (!member) throw new HubError(403, 'NOT_PROJECT_MEMBER', 'You are not a member of this project.');
    return member;
  }

  requireOwner(project, userId) {
    const member = this.requireMember(project, userId);
    if (member.role !== 'owner') throw new HubError(403, 'OWNER_ONLY', 'This action is limited to the project owner.');
    return member;
  }

  requirePermission(project, userId, permission) {
    const member = this.requireMember(project, userId);
    if (!projectRolePermissions(member.role)[permission]) {
      throw new HubError(403, 'FORBIDDEN', `Your project role (${member.role}) does not allow ${permission}.`);
    }
    return member;
  }

  canManageMember(actor, target) {
    if (target.role === 'owner' || target.id === actor.id) return false;
    if (actor.role === 'owner') return true;
    return actor.role === 'admin' && !['owner', 'admin'].includes(target.role);
  }

  activeLeaseForMember(project, memberId) {
    for (const [packageId, rec] of Object.entries(project.packages)) {
      if (rec.lease?.memberId === memberId) return packageId;
    }
    return null;
  }

  unassignOwnedPackages(project, memberId) {
    let changed = false;
    const packages = project.manifest.packages.map((pkg) => {
      if (pkg.owner !== memberId) return pkg;
      changed = true;
      return { ...pkg, owner: null };
    });
    if (changed) project.manifest = this.buildManifest(project, packages);
    return changed;
  }

  requireReady(project) {
    if (project.state !== 'ready') {
      throw new HubError(409, 'PROJECT_NOT_READY', 'The initial upload has not finished. Push the base branches and activate the project first.');
    }
  }

  packageDef(project, packageId) {
    const pkg = project.manifest.packages.find((p) => p.id === packageId);
    if (!pkg) throw new HubError(404, 'PACKAGE_NOT_FOUND', `Work package ${packageId} was not found.`);
    return pkg;
  }

  packageRec(project, packageId) {
    if (!project.packages[packageId]) project.packages[packageId] = newPackageState();
    return project.packages[packageId];
  }

  pushEvent(project, type, fields = {}) {
    project.eventSeq = (project.eventSeq ?? 0) + 1;
    project.events.push({ id: `ev_${project.eventSeq}`, seq: project.eventSeq, at: nowIso(), type, ...fields });
    if (project.events.length > 300) project.events.splice(0, project.events.length - 300);
    project.updatedAt = nowIso();
  }

  projectMaxOnlineWorkers(project) {
    const n = Number(project?.maxOnlineWorkers);
    return Number.isInteger(n) && n >= 1 && n <= MAX_ONLINE_WORKERS ? n : MAX_ONLINE_WORKERS;
  }

  reconcilePresence(project, now = Date.now()) {
    project.presence ||= {};
    let changed = false;
    for (const [memberId, entry] of Object.entries(project.presence)) {
      const member = project.members.find((m) => m.id === memberId);
      const validMember = Boolean(member && member.userId && projectRolePermissions(member.role).claim);
      const expiresMs = Date.parse(entry?.expiresAt ?? '');
      if (!validMember || !Number.isFinite(expiresMs) || expiresMs <= now) {
        delete project.presence[memberId];
        changed = true;
      }
    }
    return changed;
  }

  activeWorkerMemberIds(project, now = Date.now()) {
    this.reconcilePresence(project, now);
    const active = new Set();
    for (const rec of Object.values(project.packages || {})) {
      if (rec?.lease && Date.parse(rec.lease.expiresAt) > now) {
        active.add(rec.lease.memberId);
      }
    }
    for (const memberId of Object.keys(project.presence || {})) {
      active.add(memberId);
    }
    return active;
  }

  onlineWorkersSummary(project, now = Date.now()) {
    const ids = [...this.activeWorkerMemberIds(project, now)];
    const limit = this.projectMaxOnlineWorkers(project);
    return { count: ids.length, limit, memberIds: ids };
  }

  _refreshMemberPresence(project, memberId, now = Date.now()) {
    project.presence ||= {};
    project.presence[memberId] = {
      updatedAt: nowIso(now),
      expiresAt: nowIso(now + ONLINE_PRESENCE_TTL_SECONDS * 1000),
    };
  }

  touchPresence(userId, projectId, { now = Date.now() } = {}) {
    const project = this.getProjectOrThrow(projectId);
    const member = this.requireMember(project, userId);
    this.reconcileExpired(project, now);
    const workers = this.activeWorkerMemberIds(project, now);
    const limit = this.projectMaxOnlineWorkers(project);
    if (!projectRolePermissions(member.role).claim) {
      return { seatAllocated: false, role: member.role, onlineWorkers: { count: workers.size, limit, memberIds: [...workers] } };
    }
    if (!workers.has(member.id) && workers.size >= limit) {
      throw new HubError(409, 'PROJECT_ONLINE_LIMIT_REACHED', `This project allows at most ${limit} concurrent online task workers (${workers.size}/${limit} active). Wait for a teammate to finish or go offline.`, {
        limit,
        count: workers.size,
      });
    }
    this._refreshMemberPresence(project, member.id, now);
    return { seatAllocated: true, role: member.role, onlineWorkers: this.onlineWorkersSummary(project, now) };
  }

  leavePresence(userId, projectId, { now = Date.now() } = {}) {
    const project = this.getProjectOrThrow(projectId);
    const member = this.requireMember(project, userId);
    this.reconcileExpired(project, now);
    const hasActiveLease = Boolean(this.activeLeaseForMember(project, member.id));
    let released = false;
    if (project.presence && Object.hasOwn(project.presence, member.id)) {
      delete project.presence[member.id];
      released = !hasActiveLease;
    }
    return { released, onlineWorkers: this.onlineWorkersSummary(project, now) };
  }

  buildManifest(project, packageDefs) {
    const raw = {
      version: 1,
      project: project.name,
      description: project.description ?? '',
      defaultTtlSeconds: project.defaultTtlSeconds ?? 1800,
      checkTimeoutSeconds: project.checkTimeoutSeconds ?? 300,
      maxOnlineWorkers: this.projectMaxOnlineWorkers(project),
      members: Object.fromEntries(project.members.map((member) => [member.id, { displayName: member.name }])),
      packages: packageDefs,
    };
    try {
      return validateManifest(raw);
    } catch (error) {
      if (error instanceof AgentLinkError) throw new HubError(422, error.code, error.message, error.details);
      throw error;
    }
  }

  reconcileExpired(project, now = Date.now()) {
    let changed = false;
    for (const [packageId, rec] of Object.entries(project.packages)) {
      if (rec.lease && Date.parse(rec.lease.expiresAt) <= now) {
        this.pushEvent(project, 'lease.expired', { packageId, memberId: rec.lease.memberId, generation: rec.lease.generation });
        rec.lease = null;
        rec.state = 'idle';
        changed = true;
      }
    }
    if (changed) this.save();
    return changed;
  }

  // ---------- views ----------

  getProjectView(projectOrId, userId) {
    const project = typeof projectOrId === 'string' ? this.getProjectOrThrow(projectOrId) : projectOrId;
    const member = this.requireMember(project, userId);
    this.reconcileExpired(project, Date.now());
    const now = Date.now();
    const permissions = projectRolePermissions(member.role);
    const canManageMembers = permissions.manageMembers;
    const members = project.members.map((m) => {
      const inviteExpired = !m.userId && Boolean(m.inviteExpiresAt) && Date.parse(m.inviteExpiresAt) <= now;
      return {
        id: m.id,
        name: m.name,
        role: m.role,
        joined: Boolean(m.userId),
        isYou: m.id === member.id,
        ...(m.inviteExpiresAt ? { inviteExpiresAt: m.inviteExpiresAt } : {}),
        ...(!m.userId ? { inviteExpired, ...(m.inviteRevokedAt ? { inviteRevokedAt: m.inviteRevokedAt } : {}) } : {}),
        ...(canManageMembers && !m.userId && this.canManageMember(member, m) ? { inviteCode: m.inviteCode } : {}),
      };
    });
    const packages = project.manifest.packages.map((pkg) => {
      const rec = this.packageRec(project, pkg.id);
      const lease = rec.lease ? {
        id: rec.lease.id,
        memberId: rec.lease.memberId,
        memberName: rec.lease.memberName,
        generation: rec.lease.generation,
        claimedAt: rec.lease.claimedAt,
        expiresAt: rec.lease.expiresAt,
        ttlSeconds: rec.lease.ttlSeconds,
        baseCommit: rec.lease.baseCommit,
        branch: rec.lease.branch,
        remainingSeconds: Math.max(0, Math.ceil((Date.parse(rec.lease.expiresAt) - now) / 1000)),
      } : null;
      return {
        id: pkg.id,
        title: pkg.title,
        description: pkg.description,
        owner: pkg.owner,
        write: pkg.write,
        read: pkg.read,
        acceptance: pkg.acceptance,
        guidance: pkg.guidance,
        dependsOn: [...(pkg.dependsOn ?? [])],
        harness: pkg.harness ?? null,
        unmetDependencies: (pkg.dependsOn ?? []).filter((dep) => this.packageRec(project, dep).state !== 'integrated'),
        state: rec.state,
        generation: rec.generation,
        lease,
        submission: rec.submission ?? null,
      };
    });
    const events = [...project.events].slice(-50).reverse().map((event) => ({ ...event }));
    return {
      project: {
        id: project.id,
        name: project.name,
        description: project.description,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        baseBranch: project.baseBranch,
        integrationBranch: project.integrationBranch,
        gitPath: `/git/${project.id}.git`,
        pushPath: `/push/${project.id}.git`,
        state: project.state,
        revision: project.revision,
        maxOnlineWorkers: this.projectMaxOnlineWorkers(project),
        onlineWorkers: this.onlineWorkersSummary(project, now),
        integrationHead: project.integrationHead,
        baseCommit: project.baseCommit ?? null,
        viewerMemberId: member.id,
        viewerRole: member.role,
        isOwner: member.role === 'owner',
        canManage: permissions.managePackages,
        permissions,
        members,
        packages,
        events,
      },
    };
  }

  listProjectsForUser(userId) {
    const out = [];
    for (const project of Object.values(this.state.projects)) {
      const member = this.memberForUser(project, userId);
      if (!member) continue;
      this.reconcileExpired(project, Date.now());
      const counts = { idle: 0, claimed: 0, submitted: 0, integrated: 0 };
      for (const pkg of project.manifest.packages) {
        const rec = this.packageRec(project, pkg.id);
        if (counts[rec.state] !== undefined) counts[rec.state] += 1;
      }
      out.push({
        id: project.id,
        name: project.name,
        description: project.description,
        updatedAt: project.updatedAt,
        role: member.role,
        memberId: member.id,
        members: project.members.length,
        packages: project.manifest.packages.length,
        states: counts,
        state: project.state,
        maxOnlineWorkers: this.projectMaxOnlineWorkers(project),
        onlineWorkers: this.onlineWorkersSummary(project),
      });
    }
    out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return out;
  }

  getTree(userId, projectId) {
    const project = this.getProjectOrThrow(projectId);
    this.requireMember(project, userId);
    this.requireReady(project);
    if (!project.integrationHead) throw new HubError(409, 'NO_INTEGRATION_HEAD', 'The project has no integration commit yet.');
    const all = this.git.listFilesAtCommit(projectId, project.integrationHead);
    const limit = 8000;
    return { files: all.slice(0, limit), total: all.length, truncated: all.length > limit, head: project.integrationHead };
  }

  ownedProjectCount(userId) {
    let count = 0;
    for (const project of Object.values(this.state.projects)) {
      if (project.members.some((m) => m.userId === userId && m.role === 'owner')) count += 1;
    }
    return count;
  }

  // ---------- project creation, upload activation, invitations ----------

  createProject(userId, { name, description = '', baseBranch = 'main', defaultTtlSeconds = 1800, checkTimeoutSeconds = 300, maxOnlineWorkers = MAX_ONLINE_WORKERS }) {
    this.requireUser(userId);
    const totalProjects = Object.keys(this.state.projects).length;
    if (this.quotas.maxTotalProjects > 0 && totalProjects >= this.quotas.maxTotalProjects) {
      throw new HubError(403, 'HUB_PROJECT_LIMIT_REACHED', `This Hub has reached its server project capacity (${this.quotas.maxTotalProjects} projects).`, {
        limit: this.quotas.maxTotalProjects,
        count: totalProjects,
      });
    }
    const ownedProjects = this.ownedProjectCount(userId);
    if (this.quotas.maxProjectsPerUser > 0 && ownedProjects >= this.quotas.maxProjectsPerUser) {
      throw new HubError(403, 'USER_PROJECT_LIMIT_REACHED', `Each account can own at most ${this.quotas.maxProjectsPerUser} projects on this Hub (you can still join others via invite codes).`, {
        limit: this.quotas.maxProjectsPerUser,
        count: ownedProjects,
      });
    }
    const projectName = cleanName(name, 'project name', 80);
    if (typeof description !== 'string' || description.length > 1000) throw new HubError(400, 'INVALID_DESCRIPTION', 'description must be a string of at most 1000 characters.');
    if (![defaultTtlSeconds, checkTimeoutSeconds].every((n) => Number.isFinite(n) && n > 0)) {
      throw new HubError(400, 'INVALID_SETTING', 'Lease TTL and check timeout must be positive numbers.');
    }
    if (!Number.isInteger(maxOnlineWorkers) || maxOnlineWorkers < 1 || maxOnlineWorkers > MAX_ONLINE_WORKERS) {
      throw new HubError(400, 'INVALID_SETTING', `maxOnlineWorkers must be an integer between 1 and ${MAX_ONLINE_WORKERS}.`);
    }
    const branch = baseBranch || 'main';
    if (!validBranch(branch)) throw new HubError(400, 'INVALID_BRANCH', 'baseBranch is not a safe branch name.');
    const integrationBranch = 'agentlink/integration';
    if (branch === integrationBranch) throw new HubError(400, 'INVALID_BRANCH', 'baseBranch cannot equal the integration branch.');

    const projectId = randomId('p', 5);
    const user = this.state.users[userId];
    const used = new Set();
    const ownerMemberId = uniqueId(slugBase(user.name, 'owner'), used);
    used.add(ownerMemberId);
    const owner = { id: ownerMemberId, name: user.name, role: 'owner', userId, inviteCode: null, joinedAt: nowIso() };
    const project = {
      id: projectId,
      name: projectName,
      description,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      createdByUserId: userId,
      baseBranch: branch,
      integrationBranch,
      defaultTtlSeconds,
      checkTimeoutSeconds,
      maxOnlineWorkers,
      presence: {},
      state: 'uploading',
      revision: 1,
      integrationHead: null,
      baseCommit: null,
      eventSeq: 0,
      events: [],
      members: [owner],
      manifest: null,
      packages: {},
    };
    project.manifest = this.buildManifest(project, []);
    this.git.initBare(projectId, branch);
    this.pushEvent(project, 'project.created', { actorName: user.name, memberId: owner.id });
    this.state.projects[projectId] = project;
    this.save();
    return this.getProjectView(project, userId);
  }

  /** Clean up an unactivated 'uploading' project when initial Git upload fails, restoring quota slots. */
  deleteUploadingProject(userId, projectId) {
    this.requireUser(userId);
    const project = this.getProjectOrThrow(projectId);
    this.requirePermission(project, userId, 'transferOwnership');
    if (project.state !== 'uploading') {
      throw new HubError(409, 'PROJECT_ALREADY_READY', 'Only unactivated uploading projects can be discarded automatically.');
    }
    delete this.state.projects[projectId];
    this.save();
    for (const dir of [this.git.repoDir(projectId), this.git.pushRepoDir(projectId)]) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
    return { deletedProjectId: projectId };
  }

  /** Called by the owner app after it has pushed the initial branches to /git/<id>.git. */
  activateProject(userId, projectId) {
    const project = this.getProjectOrThrow(projectId);
    this.requirePermission(project, userId, 'managePackages');
    if (project.state === 'ready') return this.getProjectView(project, userId);
    const baseSha = this.git.getBranchSha(projectId, project.baseBranch);
    if (!baseSha) {
      throw new HubError(409, 'UPLOAD_REQUIRED', `Push the ${project.baseBranch} branch to the hub Git remote before activating the project.`);
    }
    if (!this.git.getBranchSha(projectId, project.integrationBranch)) {
      this.git.setBranchSha(projectId, project.integrationBranch, baseSha);
    }
    this.git.setDefaultBranch(projectId, project.baseBranch);
    project.baseCommit = baseSha;
    project.integrationHead = this.git.getBranchSha(projectId, project.integrationBranch);
    project.state = 'ready';
    project.uploadedAt = nowIso();
    this.git.sealTruthRepo(projectId);
    this.pushEvent(project, 'project.uploaded', { actorName: this.state.users[userId].name });
    this.save();
    return this.getProjectView(project, userId);
  }

  _inviteTtl(ttlSeconds) {
    const ttl = ttlSeconds === undefined ? DEFAULT_INVITE_TTL_SECONDS : Number(ttlSeconds);
    if (!Number.isFinite(ttl) || ttl <= 0) throw new HubError(400, 'INVALID_INVITE_TTL', 'Invite TTL must be a positive number of seconds.');
    return Math.min(ttl, MAX_INVITE_TTL_SECONDS);
  }

  inviteMember(userId, projectId, { name, ttlSeconds, role = 'member' } = {}) {
    const project = this.getProjectOrThrow(projectId);
    const actor = this.requirePermission(project, userId, 'manageMembers');
    if (!PROJECT_ROLES.includes(role) || role === 'owner') throw new HubError(400, 'INVALID_ROLE', `role must be one of ${PROJECT_ROLES.filter((r) => r !== 'owner').join(', ')}.`);
    if (actor.role === 'admin' && role === 'admin') throw new HubError(403, 'FORBIDDEN', 'Only the owner can invite an admin.');
    const displayName = cleanName(name, 'member name');
    const ttl = this._inviteTtl(ttlSeconds);
    const now = Date.now();
    const used = new Set(project.members.map((m) => m.id));
    const memberId = uniqueId(slugBase(displayName, 'member'), used);
    const member = {
      id: memberId,
      name: displayName,
      role,
      userId: null,
      inviteCode: `ainv_${randomBytes(16).toString('base64url')}`,
      invitedAt: nowIso(now),
      inviteExpiresAt: nowIso(now + ttl * 1000),
      invitedByUserId: userId,
    };
    project.members.push(member);
    project.manifest = this.buildManifest(project, project.manifest.packages);
    project.revision += 1;
    this.pushEvent(project, 'member.invited', { actorName: this.state.users[userId].name, memberId: member.id, name: displayName, role: member.role });
    this.save();
    return { view: this.getProjectView(project, userId), member: { id: member.id, name: member.name, inviteCode: member.inviteCode } };
  }

  inviteForCode(code) {
    if (typeof code !== 'string' || !code) return null;
    for (const project of Object.values(this.state.projects)) {
      const member = project.members.find((m) => m.inviteCode === code && !m.userId);
      if (!member) continue;
      if (member.inviteExpiresAt && Date.parse(member.inviteExpiresAt) <= Date.now()) continue;
      return { project, member };
    }
    return null;
  }

  acceptInvite(userId, code) {
    this.requireUser(userId);
    if (typeof code !== 'string' || !code) throw new HubError(400, 'INVALID_INVITE', 'Invite code is missing.');
    const invite = this.inviteForCode(code);
    if (invite) {
      const { project, member } = invite;
      if (this.memberForUser(project, userId)) {
        throw new HubError(409, 'ALREADY_PROJECT_MEMBER', 'You are already a member of this project.');
      }
      member.userId = userId;
      member.inviteCode = null;
      member.inviteExpiresAt = null;
      member.joinedAt = nowIso();
      this.pushEvent(project, 'member.joined', { actorName: this.state.users[userId].name, memberId: member.id, name: member.name });
      this.save();
      return this.getProjectView(project, userId);
    }
    throw new HubError(404, 'INVALID_INVITE', 'This invite code is invalid, expired, or has already been used.');
  }

  registerWithInvite(rawName, code) {
    const invite = this.inviteForCode(code);
    if (!invite) throw new HubError(403, 'REGISTRATION_REQUIRES_INVITE', 'A valid, unexpired invite code is required to create an account on this Hub.');
    const created = this.createUser(rawName);
    this.acceptInvite(created.user.id, code);
    return { ...created, joinedProjectId: invite.project.id };
  }

  revokeInvite(userId, projectId, memberId) {
    const project = this.getProjectOrThrow(projectId);
    const actor = this.requirePermission(project, userId, 'manageMembers');
    const member = project.members.find((m) => m.id === memberId);
    if (!member) throw new HubError(404, 'MEMBER_NOT_FOUND', `Member ${memberId} was not found.`);
    if (!this.canManageMember(actor, member)) throw new HubError(403, 'FORBIDDEN', 'You cannot manage an owner/admin invitation.');
    if (member.userId) throw new HubError(409, 'MEMBER_ALREADY_JOINED', 'This member has already accepted the invite.');
    if (!member.inviteCode) throw new HubError(409, 'NO_PENDING_INVITE', 'This member has no active invite.');
    member.inviteCode = null;
    member.inviteExpiresAt = null;
    member.inviteRevokedAt = nowIso();
    this.pushEvent(project, 'member.invite_revoked', { actorName: this.state.users[userId].name, memberId: member.id, name: member.name });
    this.save();
    return this.getProjectView(project, userId);
  }

  renewInvite(userId, projectId, memberId, { ttlSeconds } = {}) {
    const project = this.getProjectOrThrow(projectId);
    const actor = this.requirePermission(project, userId, 'manageMembers');
    const member = project.members.find((m) => m.id === memberId);
    if (!member) throw new HubError(404, 'MEMBER_NOT_FOUND', `Member ${memberId} was not found.`);
    if (!this.canManageMember(actor, member)) throw new HubError(403, 'FORBIDDEN', 'You cannot manage an owner/admin invitation.');
    if (member.userId) throw new HubError(409, 'MEMBER_ALREADY_JOINED', 'This member has already accepted the invite.');
    const ttl = this._inviteTtl(ttlSeconds);
    const now = Date.now();
    member.inviteCode = `ainv_${randomBytes(16).toString('base64url')}`;
    member.invitedAt = nowIso(now);
    member.inviteExpiresAt = nowIso(now + ttl * 1000);
    member.invitedByUserId = userId;
    delete member.inviteRevokedAt;
    this.pushEvent(project, 'member.invite_renewed', { actorName: this.state.users[userId].name, memberId: member.id, name: member.name });
    this.save();
    return {
      view: this.getProjectView(project, userId),
      member: { id: member.id, name: member.name, inviteCode: member.inviteCode, inviteExpiresAt: member.inviteExpiresAt },
    };
  }

  changeMemberRole(userId, projectId, memberId, role) {
    const project = this.getProjectOrThrow(projectId);
    const actor = this.requirePermission(project, userId, 'manageMembers');
    this.reconcileExpired(project, Date.now());
    if (!PROJECT_ROLES.includes(role) || role === 'owner') {
      throw new HubError(400, 'INVALID_ROLE', `Role ${role} cannot be assigned here. Use transferOwnership to transfer the owner role.`);
    }
    const member = project.members.find((m) => m.id === memberId);
    if (!member) throw new HubError(404, 'MEMBER_NOT_FOUND', `Member ${memberId} was not found.`);
    if (!this.canManageMember(actor, member)) throw new HubError(403, 'FORBIDDEN', 'You cannot change this member role.');
    if (actor.role === 'admin' && role === 'admin') throw new HubError(403, 'FORBIDDEN', 'Only the owner can assign the admin role.');
    if (member.role === role) return this.getProjectView(project, userId);
    const willClaim = projectRolePermissions(role).claim;
    if (!willClaim) {
      const packageId = this.activeLeaseForMember(project, member.id);
      if (packageId) throw new HubError(409, 'MEMBER_HAS_ACTIVE_LEASE', `${member.name} holds the active lease for ${packageId}; release it before changing to a non-contributor role.`, { packageId });
    }
    const previousRole = member.role;
    member.role = role;
    if (!willClaim && project.presence) delete project.presence[member.id];
    const unassigned = !willClaim && this.unassignOwnedPackages(project, member.id);
    if (unassigned) project.revision += 1;
    this.pushEvent(project, 'member.role_changed', {
      actorName: this.state.users[userId].name, memberId: member.id, name: member.name,
      fromRole: previousRole, toRole: role, unassignedPackages: unassigned,
    });
    this.save();
    return this.getProjectView(project, userId);
  }

  removeMember(userId, projectId, memberId) {
    const project = this.getProjectOrThrow(projectId);
    const actor = this.requirePermission(project, userId, 'manageMembers');
    this.reconcileExpired(project, Date.now());
    const member = project.members.find((m) => m.id === memberId);
    if (!member) throw new HubError(404, 'MEMBER_NOT_FOUND', `Member ${memberId} was not found.`);
    if (member.id === actor.id) throw new HubError(400, 'USE_LEAVE_PROJECT', 'Use leaveProject to remove yourself from the project.');
    if (!this.canManageMember(actor, member)) throw new HubError(403, 'FORBIDDEN', 'You cannot remove this member. Only the owner can remove admins.');
    if (member.role === 'owner') throw new HubError(409, 'OWNER_CANNOT_BE_REMOVED', 'Transfer project ownership before removing the owner.');
    const packageId = this.activeLeaseForMember(project, member.id);
    if (packageId) throw new HubError(409, 'MEMBER_HAS_ACTIVE_LEASE', `${member.name} holds the active lease for ${packageId}; release it before removing this member.`, { packageId });
    project.members = project.members.filter((m) => m.id !== member.id);
    if (project.presence) delete project.presence[member.id];
    let unassigned = false;
    const packages = project.manifest.packages.map((pkg) => {
      if (pkg.owner !== member.id) return pkg;
      unassigned = true;
      return { ...pkg, owner: null };
    });
    project.manifest = this.buildManifest(project, packages);
    project.revision += 1;
    this.pushEvent(project, 'member.removed', {
      actorName: this.state.users[userId].name, memberId: member.id, name: member.name,
      previousRole: member.role, unassignedPackages: unassigned,
    });
    this.save();
    return this.getProjectView(project, userId);
  }

  transferOwnership(userId, projectId, memberId) {
    const project = this.getProjectOrThrow(projectId);
    const owner = this.requirePermission(project, userId, 'transferOwnership');
    const target = project.members.find((m) => m.id === memberId);
    if (!target) throw new HubError(404, 'MEMBER_NOT_FOUND', `Member ${memberId} was not found.`);
    if (!target.userId) throw new HubError(409, 'INVITEE_NOT_JOINED', 'The new owner must have accepted the invitation first.');
    if (target.id === owner.id) throw new HubError(409, 'ALREADY_OWNER', 'This member is already the project owner.');
    target.role = 'owner';
    owner.role = 'admin';
    this.pushEvent(project, 'member.ownership_transferred', {
      actorName: this.state.users[userId].name, fromMemberId: owner.id, fromName: owner.name,
      toMemberId: target.id, toName: target.name,
    });
    this.save();
    return this.getProjectView(project, userId);
  }

  leaveProject(userId, projectId) {
    const project = this.getProjectOrThrow(projectId);
    const member = this.requireMember(project, userId);
    this.reconcileExpired(project, Date.now());
    if (member.role === 'owner') throw new HubError(409, 'OWNER_MUST_TRANSFER', 'Transfer project ownership before leaving the project.');
    const packageId = this.activeLeaseForMember(project, member.id);
    if (packageId) throw new HubError(409, 'MEMBER_HAS_ACTIVE_LEASE', `You hold the active lease for ${packageId}; release it before leaving the project.`, { packageId });
    project.members = project.members.filter((m) => m.id !== member.id);
    if (project.presence) delete project.presence[member.id];
    const packages = project.manifest.packages.map((pkg) => (pkg.owner === member.id ? { ...pkg, owner: null } : pkg));
    project.manifest = this.buildManifest(project, packages);
    project.revision += 1;
    this.pushEvent(project, 'member.left', { actorName: this.state.users[userId].name, memberId: member.id, name: member.name, previousRole: member.role });
    this.save();
    return { left: true, projectId: project.id };
  }

  // ---------- work-package definitions (scope editor) ----------

  sanitizeNewPackage(project, input) {
    if (!input || typeof input !== 'object') throw new HubError(400, 'INVALID_PACKAGE', 'Package data is required.');
    const title = cleanName(input.title, 'package title', 100);
    const used = new Set(project.manifest.packages.map((p) => p.id));
    const providedId = input.id === undefined ? null : String(input.id);
    const base = slugBase(title, 'package');
    const id = uniqueId(base, used);
    if (providedId && providedId !== id) {
      if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(providedId)) throw new HubError(400, 'INVALID_PACKAGE_ID', 'Package id must match [a-z0-9][a-z0-9_-]{0,39}.');
      if (used.has(providedId)) throw new HubError(409, 'PACKAGE_EXISTS', `Package id ${providedId} already exists.`);
    }
    const fields = ['description', 'guidance'];
    for (const field of fields) {
      if (input[field] !== undefined && typeof input[field] !== 'string') throw new HubError(400, 'INVALID_PACKAGE', `${field} must be a string.`);
    }
    const arrays = { write: input.write, read: input.read ?? [], acceptance: input.acceptance ?? [], dependsOn: input.dependsOn ?? [] };
    for (const [field, value] of Object.entries(arrays)) {
      if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) throw new HubError(400, 'INVALID_PACKAGE', `${field} must be an array of strings.`);
    }
    if (input.harness !== undefined && input.harness !== null && (typeof input.harness !== 'string' || input.harness.trim() === '' || input.harness.length > 64)) {
      throw new HubError(400, 'INVALID_PACKAGE', 'harness must be null or a non-empty string of at most 64 characters.');
    }
    return {
      id: providedId ?? id,
      title,
      description: input.description ?? '',
      owner: input.owner === undefined ? null : input.owner,
      write: arrays.write,
      read: arrays.read,
      acceptance: arrays.acceptance,
      guidance: input.guidance ?? '',
      dependsOn: [...new Set(arrays.dependsOn)],
      harness: input.harness === undefined || input.harness === null ? null : input.harness.trim(),
    };
  }

  assertExpectedRevision(project, expectedRevision) {
    if (expectedRevision === undefined || expectedRevision === null) return;
    const rev = Number(expectedRevision);
    if (!Number.isInteger(rev) || rev <= 0) {
      throw new HubError(400, 'INVALID_REVISION', 'expectedRevision must be a positive integer when provided.');
    }
    if (rev !== project.revision) {
      throw new HubError(409, 'REVISION_CONFLICT', `Project scope definitions changed on the Hub (expected r${rev}, current r${project.revision}). Refresh the project and retry.`, {
        expectedRevision: rev,
        currentRevision: project.revision,
      });
    }
  }

  createPackage(userId, projectId, input) {
    const project = this.getProjectOrThrow(projectId);
    this.requirePermission(project, userId, 'createPackage');
    this.requireReady(project);
    this.assertExpectedRevision(project, input?.expectedRevision);
    const pkg = this.sanitizeNewPackage(project, input);
    const manifest = this.buildManifest(project, [...project.manifest.packages, pkg]);
    project.manifest = manifest;
    project.packages[pkg.id] = newPackageState();
    project.revision += 1;
    this.pushEvent(project, 'package.created', {
      actorName: this.state.users[userId].name,
      packageId: pkg.id,
      title: pkg.title,
      write: pkg.write,
      owner: pkg.owner,
    });
    this.save();
    return this.getProjectView(project, userId);
  }

  updatePackage(userId, projectId, packageId, patch) {
    const project = this.getProjectOrThrow(projectId);
    this.requirePermission(project, userId, 'managePackages');
    this.reconcileExpired(project, Date.now());
    this.assertExpectedRevision(project, patch?.expectedRevision);
    const current = this.packageDef(project, packageId);
    const rec = this.packageRec(project, packageId);
    if (rec.state !== 'idle') throw new HubError(409, 'PACKAGE_BUSY', 'Only an idle package can be edited. Release or finish its current work first.');
    if (!patch || typeof patch !== 'object') throw new HubError(400, 'INVALID_PACKAGE', 'Patch data is required.');
    const merged = { ...current };
    for (const key of ['title', 'description', 'owner', 'write', 'read', 'acceptance', 'guidance', 'dependsOn', 'harness']) {
      if (Object.hasOwn(patch, key)) merged[key] = patch[key];
    }
    if (typeof merged.title !== 'string' || merged.title.trim() === '') throw new HubError(400, 'INVALID_PACKAGE', 'title must be a non-empty string.');
    if (Object.hasOwn(patch, 'owner')) merged.owner = patch.owner === undefined ? null : patch.owner;
    if (merged.harness !== null && (typeof merged.harness !== 'string' || merged.harness.trim() === '' || merged.harness.length > 64)) {
      throw new HubError(400, 'INVALID_PACKAGE', 'harness must be null or a non-empty string of at most 64 characters.');
    }
    if (typeof merged.harness === 'string') merged.harness = merged.harness.trim();
    if (!Array.isArray(merged.dependsOn) || merged.dependsOn.some((v) => typeof v !== 'string')) {
      throw new HubError(400, 'INVALID_PACKAGE', 'dependsOn must be an array of package ids.');
    }
    merged.dependsOn = [...new Set(merged.dependsOn)];
    const manifest = this.buildManifest(project, project.manifest.packages.map((p) => (p.id === packageId ? merged : p)));
    project.manifest = manifest;
    project.revision += 1;
    this.pushEvent(project, 'package.updated', { actorName: this.state.users[userId].name, packageId });
    this.save();
    return this.getProjectView(project, userId);
  }

  deletePackage(userId, projectId, packageId, { expectedRevision } = {}) {
    const project = this.getProjectOrThrow(projectId);
    this.requirePermission(project, userId, 'managePackages');
    this.reconcileExpired(project, Date.now());
    this.assertExpectedRevision(project, expectedRevision);
    this.packageDef(project, packageId);
    const rec = this.packageRec(project, packageId);
    if (rec.state !== 'idle') throw new HubError(409, 'PACKAGE_BUSY', 'Only an idle package can be deleted.');
    const dependents = project.manifest.packages.filter((p) => p.id !== packageId && (p.dependsOn ?? []).includes(packageId)).map((p) => p.id);
    if (dependents.length > 0) {
      throw new HubError(409, 'PACKAGE_DEPENDENCY_REFERENCED', `Other packages depend on ${packageId}: ${dependents.join(', ')}. Remove those dependencies first.`, { packageIds: dependents });
    }
    project.manifest = this.buildManifest(project, project.manifest.packages.filter((p) => p.id !== packageId));
    delete project.packages[packageId];
    project.revision += 1;
    this.pushEvent(project, 'package.deleted', { actorName: this.state.users[userId].name, packageId });
    this.save();
    return this.getProjectView(project, userId);
  }

  // ---------- leases and submissions ----------

  checkLeaseToken(rec, token, member, now) {
    if (!rec.lease) throw new HubError(409, 'NO_ACTIVE_LEASE', 'There is no active lease for this package.');
    if (typeof token !== 'string' || !token || sha256(token) !== rec.lease.tokenHash) {
      throw new HubError(403, 'INVALID_TOKEN', 'The lease token does not match the active lease.');
    }
    if (rec.lease.memberId !== member.id) throw new HubError(403, 'INVALID_TOKEN', 'This lease belongs to another member.');
    if (Date.parse(rec.lease.expiresAt) <= now) throw new HubError(409, 'LEASE_EXPIRED', 'This lease has expired. Claim the package again for a new generation.');
    return rec.lease;
  }

  claimPackage(userId, projectId, packageId, { ttlSeconds } = {}) {
    const project = this.getProjectOrThrow(projectId);
    const member = this.requirePermission(project, userId, 'claim');
    this.requireReady(project);
    this.reconcileExpired(project, Date.now());
    const pkg = this.packageDef(project, packageId);
    const rec = this.packageRec(project, packageId);
    if (rec.state === 'submitted') throw new HubError(409, 'ALREADY_SUBMITTED', 'This package is already submitted and waiting for integration.');
    if (rec.state === 'integrated') throw new HubError(409, 'ALREADY_INTEGRATED', 'This package is already integrated. Create a new work package for follow-up work.');
    if (rec.lease) {
      throw new HubError(409, 'ALREADY_CLAIMED', `This package is already claimed by ${rec.lease.memberName} until ${rec.lease.expiresAt}.`, {
        memberId: rec.lease.memberId, expiresAt: rec.lease.expiresAt, generation: rec.lease.generation,
      });
    }
    const unmet = (pkg.dependsOn ?? []).filter((dep) => this.packageRec(project, dep).state !== 'integrated');
    if (unmet.length > 0) {
      throw new HubError(409, 'DEPENDENCIES_NOT_MET', `This package is waiting for these dependencies to be integrated: ${unmet.join(', ')}.`, { dependencies: unmet });
    }
    if (pkg.owner && pkg.owner !== member.id) throw new HubError(403, 'NOT_OWNER', `This package is assigned to ${pkg.owner}, not ${member.id}.`);
    const now = Date.now();
    const activeWorkers = this.activeWorkerMemberIds(project, now);
    const maxWorkers = this.projectMaxOnlineWorkers(project);
    if (!activeWorkers.has(member.id) && activeWorkers.size >= maxWorkers) {
      throw new HubError(409, 'PROJECT_ONLINE_LIMIT_REACHED', `This project allows at most ${maxWorkers} concurrent online task workers (${activeWorkers.size}/${maxWorkers} active). Wait for a teammate to finish or go offline.`, {
        limit: maxWorkers,
        count: activeWorkers.size,
      });
    }
    const head = this.git.getBranchSha(projectId, project.integrationBranch);
    if (!head) throw new HubError(409, 'NO_INTEGRATION_HEAD', 'The integration branch does not exist yet.');
    project.integrationHead = head;
    let ttl = ttlSeconds ?? project.manifest.defaultTtlSeconds ?? 1800;
    if (typeof ttl !== 'number' || !Number.isFinite(ttl) || ttl <= 0) throw new HubError(400, 'INVALID_TTL', 'ttlSeconds must be a positive number.');
    ttl = Math.min(ttl, 7 * 24 * 3600);
    const generation = rec.generation + 1;
    const token = `all_${randomBytes(24).toString('base64url')}`;
    const lease = {
      id: randomId('lease', 5),
      tokenHash: sha256(token),
      memberId: member.id,
      memberName: member.name,
      generation,
      claimedAt: nowIso(now),
      expiresAt: nowIso(now + ttl * 1000),
      ttlSeconds: ttl,
      baseCommit: head,
      branch: `agentlink/${pkg.id}-g${generation}`,
    };
    rec.generation = generation;
    rec.state = 'claimed';
    rec.lease = lease;
    rec.submission = null;
    this._refreshMemberPresence(project, member.id, now);
    this.pushEvent(project, 'lease.claimed', { actorName: member.name, memberId: member.id, packageId, generation });
    this.save();
    return {
      view: this.getProjectView(project, userId),
      lease: { id: lease.id, token, generation, memberId: member.id, memberName: member.name, branch: lease.branch, baseCommit: lease.baseCommit, expiresAt: lease.expiresAt, ttlSeconds: lease.ttlSeconds },
    };
  }

  renewLease(userId, projectId, packageId, { token, ttlSeconds } = {}) {
    const project = this.getProjectOrThrow(projectId);
    const member = this.requirePermission(project, userId, 'claim');
    this.reconcileExpired(project, Date.now());
    const rec = this.packageRec(project, packageId);
    const now = Date.now();
    const lease = this.checkLeaseToken(rec, token, member, now);
    const ttl = ttlSeconds ?? lease.ttlSeconds;
    if (typeof ttl !== 'number' || !Number.isFinite(ttl) || ttl <= 0) throw new HubError(400, 'INVALID_TTL', 'ttlSeconds must be a positive number.');
    lease.ttlSeconds = Math.min(ttl, 7 * 24 * 3600);
    lease.expiresAt = nowIso(now + lease.ttlSeconds * 1000);
    this._refreshMemberPresence(project, member.id, now);
    this.pushEvent(project, 'lease.renewed', { actorName: member.name, memberId: member.id, packageId, generation: lease.generation, expiresAt: lease.expiresAt });
    this.save();
    return { view: this.getProjectView(project, userId), lease: { expiresAt: lease.expiresAt, ttlSeconds: lease.ttlSeconds } };
  }

  releaseLease(userId, projectId, packageId, { token } = {}) {
    const project = this.getProjectOrThrow(projectId);
    const member = this.requireMember(project, userId);
    const rec = this.packageRec(project, packageId);
    if (!rec.lease) throw new HubError(409, 'NO_ACTIVE_LEASE', 'There is no active lease for this package.');
    if (typeof token !== 'string' || !token || sha256(token) !== rec.lease.tokenHash) throw new HubError(403, 'INVALID_TOKEN', 'The lease token does not match the active lease.');
    if (rec.lease.memberId !== member.id) throw new HubError(403, 'INVALID_TOKEN', 'This lease belongs to another member.');
    const generation = rec.lease.generation;
    rec.lease = null;
    rec.state = 'idle';
    this.pushEvent(project, 'lease.released', { actorName: member.name, memberId: member.id, packageId, generation });
    this.save();
    return { view: this.getProjectView(project, userId) };
  }

  submitPackage(userId, projectId, packageId, { token, commit, message, runtime } = {}) {
    const project = this.getProjectOrThrow(projectId);
    const member = this.requirePermission(project, userId, 'claim');
    this.reconcileExpired(project, Date.now());
    const pkg = this.packageDef(project, packageId);
    const rec = this.packageRec(project, packageId);
    const lease = this.checkLeaseToken(rec, token, member, Date.now());
    if (typeof commit !== 'string' || !/^[0-9a-fA-F]{40}$/.test(commit)) throw new HubError(422, 'INVALID_COMMIT', 'commit must be a full 40-character Git SHA.');
    const commitSha = commit.toLowerCase();
    const incoming = this.git.importIncoming(projectId, lease.branch, commitSha, member.id);
    if (!incoming.ok) {
      if (incoming.reason === 'missing') {
        throw new HubError(409, 'COMMIT_NOT_FOUND', `The work branch ${lease.branch} was not found in the push repo. Push it to the push remote first.`);
      }
      if (incoming.reason === 'stale') {
        throw new HubError(409, 'BRANCH_MISMATCH', `The push repo branch ${lease.branch} points at ${incoming.incoming?.slice(0, 12)}, not the submitted commit ${commitSha.slice(0, 12)}.`);
      }
      throw new HubError(409, 'COMMIT_IMPORT_FAILED', `Could not import ${lease.branch} from the push repo: ${incoming.message || incoming.reason}`);
    }
    if (!this.git.commitExists(projectId, commitSha)) {
      throw new HubError(409, 'COMMIT_NOT_FOUND', 'That commit is not in the Hub repository yet. Push the work branch first.');
    }
    if (commitSha === lease.baseCommit) throw new HubError(422, 'NOTHING_TO_SUBMIT', 'The submitted commit is identical to the lease base commit.');
    if (!this.git.isAncestor(projectId, lease.baseCommit, commitSha)) {
      throw new HubError(422, 'NOT_DESCENDANT', 'The submitted commit is not a descendant of the lease base commit.');
    }
    const unsafeEntries = this.git.inspectDiffEntries(projectId, lease.baseCommit, commitSha);
    if (unsafeEntries.length > 0) {
      throw new HubError(422, 'UNSAFE_GIT_ENTRY', `Submission contains disallowed Git tree entries (symlinks, submodules, or protected paths): ${unsafeEntries.map((u) => `${u.path} (${u.reason})`).join('; ')}`, {
        packageId: pkg.id,
        unsafeEntries,
      });
    }
    const changedFiles = this.git.diffNames(projectId, lease.baseCommit, commitSha);
    if (changedFiles.length === 0) throw new HubError(422, 'NOTHING_TO_SUBMIT', 'The submitted commit changes no files.');
    const violations = changedFiles.filter((file) => !pkg.write.some((scope) => scopeCoversPath(scope, file)));
    if (violations.length > 0) {
      throw new HubError(422, 'OUT_OF_SCOPE', `Submission changes files outside the write scope of ${pkg.id}.`, {
        packageId: pkg.id,
        write: pkg.write,
        changedFiles,
        violations,
      });
    }

    const checked = this.git.runAcceptance(projectId, commitSha, pkg.acceptance, project.manifest.checkTimeoutSeconds ?? 300);
    if (!checked.ok) {
      const failed = checked.failed;
      const why = failed.timedOut ? 'timed out' : `exit ${failed.exitCode}`;
      throw new HubError(422, 'CHECKS_FAILED', `Hub acceptance check failed for ${pkg.id} (${why}): ${failed.command}\n${failed.output ?? ''}`, {
        packageId: pkg.id,
        command: failed.command,
        exitCode: failed.exitCode,
        timedOut: failed.timedOut,
        checks: checked.checks,
      });
    }

    const submission = {
      id: randomId('sub', 5),
      commit: commitSha,
      baseCommit: lease.baseCommit,
      branch: lease.branch,
      generation: lease.generation,
      memberId: member.id,
      memberName: member.name,
      changedFiles,
      submittedAt: nowIso(),
      message: cleanMessage(message),
      checks: checked.checks,
      runtime: cleanRuntime(runtime),
      integratedAt: null,
      integrationCommit: null,
    };
    rec.state = 'submitted';
    rec.lease = null;
    rec.submission = submission;
    this.pushEvent(project, 'package.submitted', {
      actorName: member.name, memberId: member.id, packageId, generation: lease.generation, commit: commitSha, files: changedFiles.length,
    });
    this.save();
    return { view: this.getProjectView(project, userId) };
  }

  integratePackage(userId, projectId, packageId) {
    const project = this.getProjectOrThrow(projectId);
    this.requirePermission(project, userId, 'integrate');
    const pkg = this.packageDef(project, packageId);
    const rec = this.packageRec(project, packageId);
    if (rec.state !== 'submitted' || !rec.submission) {
      throw new HubError(409, 'NOT_SUBMITTED', 'This package has no submitted commit to integrate.');
    }
    const submission = rec.submission;
    if (!this.git.commitExists(projectId, submission.commit)) throw new HubError(409, 'STATE_CORRUPT', 'The submitted commit no longer exists in the Hub repository.');
    const expected = this.git.getBranchSha(projectId, project.integrationBranch);
    if (!expected) throw new HubError(409, 'NO_INTEGRATION_HEAD', 'The integration branch is missing.');
    if (project.integrationHead !== expected) {
      project.integrationHead = expected;
      this.save();
    }
    const mergeMessage = `agentlink: integrate ${pkg.id} (generation ${submission.generation})`;
    const merged = this.git.integrate(projectId, project.integrationBranch, expected, submission.commit, mergeMessage);
    if (!merged.ok) {
      throw new HubError(409, 'MERGE_CONFLICT', `Integrating ${pkg.id} produced conflicts or failed: ${merged.message}`, { conflicts: merged.conflicts });
    }
    const unexpected = merged.files.filter((file) => !pkg.write.some((scope) => scopeCoversPath(scope, file)));
    if (unexpected.length > 0) {
      throw new HubError(500, 'INTEGRITY_ERROR', `The merge result unexpectedly changed paths outside ${pkg.id}: ${unexpected.join(', ')}`);
    }
    const unsafeMerged = this.git.inspectDiffEntries(projectId, expected, merged.integrationHead);
    if (unsafeMerged.length > 0) {
      throw new HubError(500, 'INTEGRITY_ERROR', `The merge result introduced unsafe Git tree entries: ${unsafeMerged.map((u) => u.path).join(', ')}`);
    }
    rec.state = 'integrated';
    rec.lease = null;
    rec.submission = { ...submission, integratedAt: nowIso(), integrationCommit: merged.integrationHead };
    project.integrationHead = merged.integrationHead;
    project.updatedAt = nowIso();
    this.pushEvent(project, 'package.integrated', {
      actorName: this.state.users[userId].name,
      packageId, generation: submission.generation, commit: submission.commit, integrationCommit: merged.integrationHead,
    });
    this.save();
    return { view: this.getProjectView(project, userId) };
  }
}
