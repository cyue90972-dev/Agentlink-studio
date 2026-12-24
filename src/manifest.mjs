/** Load and validate the shared, Git-versioned ownership contract. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { AgentLinkError } from './errors.mjs';
import { normalizeScope, scopesOverlap } from './scope.mjs';

export const MANIFEST_FILE = 'agentlink.json';

const TOP_LEVEL_KEYS = new Set([
  'version', 'project', 'description', 'defaultTtlSeconds', 'checkTimeoutSeconds',
  'maxOnlineWorkers', 'members', 'packages', 'teamProfile',
]);
const PACKAGE_KEYS = new Set(['id', 'title', 'description', 'owner', 'write', 'read', 'acceptance', 'guidance', 'dependsOn', 'harness']);
const MEMBER_KEYS = new Set(['displayName']);
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function manifestError(errors) {
  return new AgentLinkError(
    'INVALID_MANIFEST',
    `Invalid ${MANIFEST_FILE}:\n- ${errors.join('\n- ')}`,
    { errors },
  );
}

function checkKeys(value, allowed, where, errors) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) errors.push(`${where}: unknown field "${key}".`);
  }
}

export function manifestPath(root) {
  return path.join(root, MANIFEST_FILE);
}

export function loadManifest(root) {
  const file = manifestPath(root);
  if (!fs.existsSync(file)) {
    throw new AgentLinkError(
      'NO_MANIFEST',
      `No ${MANIFEST_FILE} found in ${root}. Create a manifest in the repository root first (see examples/demo or README).`,
    );
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new AgentLinkError('INVALID_MANIFEST', `Cannot parse ${MANIFEST_FILE}: ${error.message}`);
  }
  return validateManifest(raw);
}

/** Return a normalised manifest or throw INVALID_MANIFEST with all found problems. */
export function validateManifest(raw) {
  const errors = [];
  if (!isPlainObject(raw)) throw manifestError(['The root value must be an object.']);

  checkKeys(raw, TOP_LEVEL_KEYS, 'manifest', errors);
  if (raw.version !== 1) errors.push('version: expected the number 1.');
  if (typeof raw.project !== 'string' || raw.project.trim() === '') errors.push('project: expected a non-empty string.');
  if (raw.description !== undefined && typeof raw.description !== 'string') errors.push('description: expected a string.');
  if (raw.teamProfile !== undefined && !isPlainObject(raw.teamProfile)) errors.push('teamProfile: expected an object.');
  if (raw.defaultTtlSeconds !== undefined && (!Number.isFinite(raw.defaultTtlSeconds) || raw.defaultTtlSeconds <= 0)) {
    errors.push('defaultTtlSeconds: expected a positive number.');
  }
  if (raw.checkTimeoutSeconds !== undefined && (!Number.isFinite(raw.checkTimeoutSeconds) || raw.checkTimeoutSeconds <= 0)) {
    errors.push('checkTimeoutSeconds: expected a positive number.');
  }
  if (raw.maxOnlineWorkers !== undefined && (!Number.isInteger(raw.maxOnlineWorkers) || raw.maxOnlineWorkers < 1 || raw.maxOnlineWorkers > 5)) {
    errors.push('maxOnlineWorkers: expected an integer from 1 to 5.');
  }

  const members = {};
  if (!isPlainObject(raw.members)) {
    errors.push('members: expected an object keyed by member id.');
  } else {
    for (const [id, value] of Object.entries(raw.members)) {
      if (!ID_RE.test(id)) errors.push(`members.${id}: id must match ${ID_RE} (lower-case letters, digits, _ and -).`);
      if (!isPlainObject(value)) {
        errors.push(`members.${id}: expected an object such as { "displayName": "Alice" }.`);
        continue;
      }
      checkKeys(value, MEMBER_KEYS, `members.${id}`, errors);
      if (value.displayName !== undefined && typeof value.displayName !== 'string') {
        errors.push(`members.${id}.displayName: expected a string.`);
      }
      members[id] = { id, displayName: value.displayName ?? id };
    }
    if (Object.keys(members).length === 0) errors.push('members: define at least one member.');
  }

  const packages = [];
  if (!Array.isArray(raw.packages)) {
    errors.push('packages: expected an array of work packages.');
  } else {
    const seen = new Set();
    raw.packages.forEach((entry, index) => {
      const where = `packages[${index}]`;
      if (!isPlainObject(entry)) {
        errors.push(`${where}: expected an object.`);
        return;
      }
      checkKeys(entry, PACKAGE_KEYS, where, errors);
      const id = entry.id;
      if (typeof id !== 'string' || !ID_RE.test(id)) {
        errors.push(`${where}.id: must match ${ID_RE}.`);
        return;
      }
      if (seen.has(id)) errors.push(`${where}.id: duplicate package id "${id}".`);
      seen.add(id);
      const pkg = {
        id,
        title: entry.title ?? id,
        description: entry.description ?? '',
        owner: entry.owner ?? null,
        write: [],
        read: [],
        acceptance: [],
        guidance: entry.guidance ?? '',
        dependsOn: [],
        harness: null,
      };
      if (typeof pkg.title !== 'string' || pkg.title.trim() === '') errors.push(`${where}.title: expected a non-empty string.`);
      if (typeof pkg.description !== 'string') errors.push(`${where}.description: expected a string.`);
      if (typeof pkg.guidance !== 'string') errors.push(`${where}.guidance: expected a string.`);
      if (entry.owner !== undefined && entry.owner !== null) {
        if (typeof entry.owner !== 'string' || !raw.members || !(entry.owner in raw.members)) {
          errors.push(`${where}.owner: "${String(entry.owner)}" is not a member.`);
        }
      }
      if (entry.harness !== undefined && entry.harness !== null) {
        if (typeof entry.harness !== 'string' || entry.harness.trim() === '' || entry.harness.length > 64) {
          errors.push(`${where}.harness: expected null or a non-empty string of at most 64 characters.`);
        } else {
          pkg.harness = entry.harness.trim();
        }
      }
      if (entry.dependsOn !== undefined) {
        if (!Array.isArray(entry.dependsOn)) {
          errors.push(`${where}.dependsOn: expected an array of package ids.`);
        } else {
          for (const dep of entry.dependsOn) {
            if (typeof dep !== 'string' || !ID_RE.test(dep)) {
              errors.push(`${where}.dependsOn: "${String(dep)}" is not a valid package id.`);
            } else if (dep === id) {
              errors.push(`${where}.dependsOn: package "${id}" cannot depend on itself.`);
            } else {
              pkg.dependsOn.push(dep);
            }
          }
          pkg.dependsOn = [...new Set(pkg.dependsOn)];
        }
      }
      const arrays = [['write', true], ['read', false], ['acceptance', false]];
      for (const [field, scopeList] of arrays) {
        const value = entry[field];
        if (value === undefined) {
          if (field === 'write') errors.push(`${where}.write: expected a non-empty array of scopes.`);
          continue;
        }
        if (!Array.isArray(value)) {
          errors.push(`${where}.${field}: expected an array.`);
          continue;
        }
        for (const item of value) {
          if (field === 'acceptance') {
            if (typeof item !== 'string' || item.trim() === '') errors.push(`${where}.acceptance: every item must be a non-empty command string.`);
            else pkg.acceptance.push(item);
          } else {
            try {
              pkg[field].push(normalizeScope(item));
            } catch (error) {
              errors.push(`${where}.${field}: ${error.message}`);
            }
          }
        }
        pkg[field] = [...new Set(pkg[field])];
        if (field === 'write' && pkg.write.length === 0) errors.push(`${where}.write: at least one exact-file or directory scope is required.`);
      }
      packages.push(pkg);
    });
  }

  // Dependency references must exist, and the work-package graph must be acyclic.
  const packageIds = new Set(packages.map((pkg) => pkg.id));
  for (const pkg of packages) {
    for (const dep of pkg.dependsOn) {
      if (!packageIds.has(dep)) errors.push(`package "${pkg.id}".dependsOn: unknown package "${dep}".`);
    }
  }
  const visitState = new Map();
  const findCycle = (id, trail) => {
    const state = visitState.get(id);
    if (state === 2) return null;
    if (state === 1) return [...trail, id];
    visitState.set(id, 1);
    const pkg = packages.find((candidate) => candidate.id === id);
    for (const dep of pkg?.dependsOn ?? []) {
      if (!packageIds.has(dep)) continue;
      const cycle = findCycle(dep, [...trail, id]);
      if (cycle) return cycle;
    }
    visitState.set(id, 2);
    return null;
  };
  let dependencyCycle = null;
  for (const pkg of packages) {
    dependencyCycle = findCycle(pkg.id, []);
    if (dependencyCycle) break;
  }
  if (dependencyCycle) {
    const start = dependencyCycle.indexOf(dependencyCycle[dependencyCycle.length - 1]);
    errors.push(`package dependency cycle: ${dependencyCycle.slice(start).join(' -> ')}.`);
  }

  // Pairwise disjoint write scopes are the static half of the safety contract.
  for (let i = 0; i < packages.length; i += 1) {
    for (let j = i + 1; j < packages.length; j += 1) {
      const a = packages[i];
      const b = packages[j];
      for (const sa of a.write) {
        for (const sb of b.write) {
          if (scopesOverlap(sa, sb)) {
            errors.push(`write scopes overlap: package "${a.id}" (${sa}) and package "${b.id}" (${sb}); assign each edit region to exactly one owner.`);
          }
        }
      }
    }
  }

  if (errors.length > 0) throw manifestError(errors);

  return {
    version: 1,
    project: raw.project,
    description: raw.description ?? '',
    defaultTtlSeconds: raw.defaultTtlSeconds ?? 1800,
    checkTimeoutSeconds: raw.checkTimeoutSeconds ?? 300,
    maxOnlineWorkers: raw.maxOnlineWorkers ?? 5,
    members,
    packages,
    teamProfile: raw.teamProfile ?? null,
  };
}

export function manifestDigest(manifest) {
  return createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
}

export function packageById(manifest, id) {
  const pkg = manifest.packages.find((candidate) => candidate.id === id);
  if (!pkg) {
    throw new AgentLinkError(
      'PACKAGE_NOT_FOUND',
      `Unknown package "${id}". Available packages: ${manifest.packages.map((p) => p.id).join(', ') || '(none)'}.`,
    );
  }
  return pkg;
}
