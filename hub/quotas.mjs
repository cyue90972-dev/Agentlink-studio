/**
 * Hardware-aware automatic quota detection and real-time disk safety guards
 * for public AgentLink Hub deployments.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

export const QUOTA_TIERS = Object.freeze({
  small: Object.freeze({
    tier: 'small',
    maxProjectsPerUser: 2,
    maxTotalProjects: 20,
    maxTotalUsers: 200,
    maxGitBodyMb: 30,
    minFreeDiskMb: 2048,
    registerLimitPerMinute: 6,
    registerLimitPerDay: 15,
    projectCreateLimitPerHour: 3,
    backupRetentionDays: 5,
  }),
  standard: Object.freeze({
    tier: 'standard',
    maxProjectsPerUser: 3,
    maxTotalProjects: 40,
    maxTotalUsers: 300,
    maxGitBodyMb: 50,
    minFreeDiskMb: 3072,
    registerLimitPerMinute: 10,
    registerLimitPerDay: 25,
    projectCreateLimitPerHour: 5,
    backupRetentionDays: 7,
  }),
  large: Object.freeze({
    tier: 'large',
    maxProjectsPerUser: 5,
    maxTotalProjects: 80,
    maxTotalUsers: 500,
    maxGitBodyMb: 80,
    minFreeDiskMb: 5120,
    registerLimitPerMinute: 15,
    registerLimitPerDay: 40,
    projectCreateLimitPerHour: 8,
    backupRetentionDays: 7,
  }),
});

function existingAncestor(targetPath) {
  let cur = path.resolve(targetPath || '.');
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return cur;
}

function parseNonNegInt(raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return undefined;
  return Math.floor(num);
}

export function probeServerHardware(dataDir, { statfsImpl = fs.statfsSync, totalmemImpl = os.totalmem } = {}) {
  const totalMemoryBytes = Number(totalmemImpl?.() ?? 0);
  let totalDiskBytes = 40 * GiB;
  let freeDiskBytes = null;
  try {
    const target = existingAncestor(dataDir);
    const st = statfsImpl(target);
    const bsize = Number(st?.bsize ?? 0);
    const blocks = Number(st?.blocks ?? 0);
    const bavail = Number(st?.bavail ?? st?.bfree ?? 0);
    if (bsize > 0 && blocks > 0) totalDiskBytes = bsize * blocks;
    if (bsize > 0 && bavail >= 0) freeDiskBytes = bsize * bavail;
  } catch {
    // Fall back to standard 40 GiB disk assumption if statfs is unavailable.
  }
  return { totalDiskBytes, freeDiskBytes, totalMemoryBytes };
}

export function selectHardwareTier({ totalDiskBytes = 40 * GiB, totalMemoryBytes = 2 * GiB } = {}) {
  const diskGiB = totalDiskBytes / GiB;
  const ramGiB = totalMemoryBytes / GiB;
  if (diskGiB < 30 || ramGiB < 1.5) return QUOTA_TIERS.small;
  if (diskGiB < 55 || ramGiB < 3.5) return QUOTA_TIERS.standard;
  return QUOTA_TIERS.large;
}

export function resolveAutoQuotas({ totalDiskBytes, totalMemoryBytes, env = process.env, overrides = {} } = {}) {
  const base = selectHardwareTier({ totalDiskBytes, totalMemoryBytes });
  const pick = (overrideVal, envKey, fallback) => {
    const o = parseNonNegInt(overrideVal);
    if (o !== undefined) return o;
    const e = parseNonNegInt(env?.[envKey]);
    if (e !== undefined) return e;
    return fallback;
  };
  const maxGitBodyMbRaw = pick(overrides.maxGitBodyMb, 'AGENTLINK_HUB_MAX_GIT_BODY_MB', base.maxGitBodyMb);
  return {
    tier: base.tier,
    totalDiskGiB: Math.round((Number(totalDiskBytes || 0) / GiB) * 10) / 10,
    totalMemoryGiB: Math.round((Number(totalMemoryBytes || 0) / GiB) * 10) / 10,
    maxProjectsPerUser: pick(overrides.maxProjectsPerUser, 'AGENTLINK_HUB_MAX_PROJECTS_PER_USER', base.maxProjectsPerUser),
    maxTotalProjects: pick(overrides.maxTotalProjects, 'AGENTLINK_HUB_MAX_TOTAL_PROJECTS', base.maxTotalProjects),
    maxTotalUsers: pick(overrides.maxTotalUsers, 'AGENTLINK_HUB_MAX_TOTAL_USERS', base.maxTotalUsers),
    maxGitBodyMb: maxGitBodyMbRaw > 0 ? maxGitBodyMbRaw : 200,
    minFreeDiskMb: pick(overrides.minFreeDiskMb, 'AGENTLINK_HUB_MIN_FREE_DISK_MB', base.minFreeDiskMb),
    registerLimitPerMinute: pick(overrides.registerLimitPerMinute, 'AGENTLINK_HUB_REGISTER_RATE_LIMIT', base.registerLimitPerMinute),
    registerLimitPerDay: pick(overrides.registerLimitPerDay, 'AGENTLINK_HUB_REGISTER_DAILY_LIMIT', base.registerLimitPerDay),
    projectCreateLimitPerHour: pick(overrides.projectCreateLimitPerHour, 'AGENTLINK_HUB_PROJECT_CREATE_HOURLY_LIMIT', base.projectCreateLimitPerHour),
    backupRetentionDays: pick(overrides.backupRetentionDays, 'AGENTLINK_HUB_BACKUP_RETENTION_DAYS', base.backupRetentionDays),
  };
}

export function checkFreeDiskSpace(dataDir, minFreeDiskMb, statfsImpl = fs.statfsSync) {
  const minMb = parseNonNegInt(minFreeDiskMb) ?? 0;
  if (minMb <= 0) return { ok: true, freeMb: null, minFreeDiskMb: 0 };
  try {
    const target = existingAncestor(dataDir);
    const st = statfsImpl(target);
    const bsize = Number(st?.bsize ?? 0);
    const bavail = Number(st?.bavail ?? st?.bfree ?? 0);
    if (bsize <= 0) return { ok: true, freeMb: null, minFreeDiskMb: minMb };
    const freeMb = Math.floor((bsize * bavail) / MiB);
    return { ok: freeMb >= minMb, freeMb, minFreeDiskMb: minMb };
  } catch {
    return { ok: true, freeMb: null, minFreeDiskMb: minMb };
  }
}
