/**
 * Scope grammar for AgentLink.
 *
 * A write scope is either an exact file ("src/server.js") or a directory
 * subtree that ends with a slash ("src/auth/"). There are deliberately no
 * globs: ownership must be obvious to a human, an agent, and a verifier.
 * Comparisons use lower-case because the MVP must behave the same on
 * case-insensitive (Windows/macOS) and case-sensitive (Linux) checkouts.
 */
import { AgentLinkError } from './errors.mjs';

export const PROTECTED_PATHS = ['agentlink.json', '.git/', '.agentlink/', '.gitmodules', '.gitattributes'];

const FORBIDDEN_SEGMENT_RE = /^(?:\.git|\.agentlink|git~\d+|agentl~\d+)$/i;
const PROTECTED_ROOT_FILES = new Set(['agentlink.json', '.gitmodules', '.gitattributes']);

function isForbiddenSegment(segment) {
  const trimmed = String(segment).replace(/[. ]+$/g, '');
  if (!trimmed) return true;
  if (FORBIDDEN_SEGMENT_RE.test(trimmed)) return true;
  return false;
}

/**
 * True when a raw Git diff path contains dangerous segments, backslashes,
 * control bytes, NTFS Alternate Data Stream colons, or protected Git/AgentLink
 * infrastructure files that no work package may modify.
 */
export function isUnsafeRepoPath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.length === 0) return 'empty path';
  if (/[\x00-\x1f]/.test(rawPath)) return 'control characters';
  if (rawPath.includes('\\')) return 'backslash in Git tree path';
  if (rawPath.startsWith('/') || rawPath.endsWith('/')) return 'invalid leading/trailing slash';
  const parts = rawPath.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return 'dot/traversal segment';
    if (part.includes(':')) return 'colon / NTFS stream segment';
    if (/[. ]$/.test(part)) return 'trailing dot or space on path segment';
    if (isForbiddenSegment(part)) return `protected directory segment (${part})`;
  }
  const rootFile = parts[0].replace(/[. ]+$/g, '').toLowerCase();
  if (PROTECTED_ROOT_FILES.has(rootFile)) return `protected root file (${parts[0]})`;
  return null;
}

/**
 * Normalise a repository-relative path. Returns slash-separated text with no
 * leading slash, no "." segments, and no trailing slash.
 * @param {unknown} input
 * @returns {string}
 */
export function normalizeRepoPath(input) {
  const { text, isDirectory } = parsePath(input, 'path');
  return text + (isDirectory ? '/' : '');
}

/**
 * Normalise and validate a scope entry as written in agentlink.json.
 * @param {unknown} input
 * @returns {string}
 */
export function normalizeScope(input) {
  const { text, isDirectory } = parsePath(input, 'scope');
  const normalized = text + (isDirectory ? '/' : '');
  const cf = normalized.toLowerCase();
  if (cf === 'agentlink.json' || cf.startsWith('agentlink.json/')) {
    throw new AgentLinkError('INVALID_MANIFEST', 'agentlink.json is the shared contract and cannot belong to a package write scope.');
  }
  if (cf === '.git/' || cf.startsWith('.git/')) {
    throw new AgentLinkError('INVALID_MANIFEST', '.git/ is infrastructure and cannot belong to a write scope.');
  }
  if (cf === '.agentlink/' || cf.startsWith('.agentlink/')) {
    throw new AgentLinkError('INVALID_MANIFEST', '.agentlink/ is local coordination state and cannot belong to a write scope.');
  }
  if (cf === '.gitmodules' || cf.startsWith('.gitmodules/') || cf === '.gitattributes' || cf.startsWith('.gitattributes/')) {
    throw new AgentLinkError('INVALID_MANIFEST', '.gitmodules and .gitattributes control Git checkout/submodule behavior and cannot belong to a write scope.');
  }
  return normalized;
}

function parsePath(input, label) {
  if (typeof input !== 'string' || input.length === 0) {
    throw new AgentLinkError('INVALID_MANIFEST', `A ${label} must be a non-empty string.`);
  }
  if (/[\x00-\x1f]/.test(input)) {
    throw new AgentLinkError('INVALID_MANIFEST', `A ${label} cannot contain control characters.`);
  }
  const slash = input.replaceAll('\\', '/');
  if (slash.startsWith('/') || /^[A-Za-z]:/.test(slash)) {
    throw new AgentLinkError('INVALID_MANIFEST', `A ${label} must be repository-relative, got "${input}".`);
  }
  const isDirectory = slash.endsWith('/');
  const parts = [];
  for (const part of slash.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      throw new AgentLinkError('INVALID_MANIFEST', `A ${label} cannot contain "..", got "${input}".`);
    }
    if (part.includes(':')) {
      throw new AgentLinkError('INVALID_MANIFEST', `A ${label} cannot contain ":", got "${input}".`);
    }
    if (/[. ]$/.test(part)) {
      throw new AgentLinkError('INVALID_MANIFEST', `A ${label} segment cannot end with a dot or space, got "${input}".`);
    }
    if (isForbiddenSegment(part)) {
      throw new AgentLinkError('INVALID_MANIFEST', `A ${label} cannot target protected Git/AgentLink segment "${part}".`);
    }
    parts.push(part);
  }
  if (parts.length === 0) {
    throw new AgentLinkError('INVALID_MANIFEST', `A ${label} cannot be empty, got "${input}".`);
  }
  return { text: parts.join('/'), isDirectory };
}

/** True when a directory or exact-file scope covers a repository file path. */
export function scopeCoversPath(scope, filePath) {
  const s = scope.toLowerCase();
  const f = filePath.toLowerCase();
  return s.endsWith('/') ? f.startsWith(s) : f === s;
}

/** True when two write scopes could refer to the same path on any supported filesystem. */
export function scopesOverlap(a, b) {
  const ac = a.toLowerCase();
  const bc = b.toLowerCase();
  const aDir = ac.endsWith('/');
  const bDir = bc.endsWith('/');
  if (aDir && bDir) return ac.startsWith(bc) || bc.startsWith(ac);
  if (aDir) return bc.startsWith(ac);
  if (bDir) return ac.startsWith(bc);
  return ac === bc;
}

/** Return the package that owns a file, if any. */
export function ownerOfPath(manifest, filePath) {
  for (const pkg of manifest.packages) {
    if (pkg.write.some((scope) => scopeCoversPath(scope, filePath))) return pkg;
  }
  return undefined;
}
