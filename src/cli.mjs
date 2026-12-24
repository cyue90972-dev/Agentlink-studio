/** Command-line entry point for AgentLink. */
import path from 'node:path';
import { AgentLinkError, usageError } from './errors.mjs';
import { findProjectRoot } from './project.mjs';
import {
  claimPackage, getBrief, getStatus, guardPaths, initProject, integratePackage,
  releaseLease, renewLease, submitPackage,
} from './commands.mjs';
import {
  formatBrief, formatGuard, formatInit, formatIntegrate, formatRelease, formatRenew,
  formatStatus, formatSubmit,
} from './format.mjs';

const HELP = `AgentLink — local multi-agent coordination launcher

Usage: agentlink <command> [options]

Core flow:
  init                                       Validate agentlink.json and initialize local state
  status                                     Show packages, leases, submissions and integration progress
  claim <package> --member <member>          Claim a package; creates a branch + isolated Git worktree
                [--ttl <seconds>]
  brief <package> --token <token>            Print the current work brief for an active lease
  guard <package> --token <token> --path <p> Check paths before editing; repeat --path for several files
  renew <package> --token <token> [--ttl s]  Extend the active lease
  release <package> --token <token>          Give the package back (worktree is left in place)
  submit <package> --token <token>           Validate scope, run acceptance checks, commit the worktree
                  [--message <text>] [--skip-checks]
  integrate <package>                        Merge a submitted commit into the integration branch

Global options:
  --root <dir>   AgentLink project root (default: nearest agentlink.json from the current directory)
  --json         Machine-readable JSON output (success and error envelopes)
  --help         Show this help

Environment fallbacks: AGENTLINK_MEMBER, AGENTLINK_TOKEN

Write scopes: an exact file ("src/server.js") or a whole directory subtree ending in "/" ("src/auth/").
Scopes are pairwise disjoint across packages. The shared contract (agentlink.json) is never writable by an agent.
`;

const BOOLEAN_FLAGS = new Set(['json', 'help', 'skip-checks']);
const COMMON_OPTIONS = new Set(['json', 'root', 'help']);
const COMMAND_OPTIONS = {
  init: [],
  status: [],
  claim: ['member', 'ttl'],
  brief: ['token'],
  guard: ['token', 'path'],
  renew: ['token', 'ttl'],
  release: ['token'],
  submit: ['token', 'message', 'skip-checks'],
  integrate: [],
  help: [],
};

function parseArgv(argv) {
  const options = { _: [], paths: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--') {
      options._.push(...argv.slice(index + 1));
      break;
    }
    if (!arg.startsWith('-') || arg === '-') {
      options._.push(arg);
      continue;
    }
    if (arg === '-h') {
      options.help = true;
      continue;
    }
    if (!arg.startsWith('--')) throw usageError(`Unknown option "${arg}".`);
    const equals = arg.indexOf('=');
    const name = equals >= 0 ? arg.slice(2, equals) : arg.slice(2);
    let value = equals >= 0 ? arg.slice(equals + 1) : undefined;
    if (BOOLEAN_FLAGS.has(name)) {
      if (value !== undefined) throw usageError(`Option --${name} does not take a value.`);
      options[name] = true;
      continue;
    }
    if (value === undefined) {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith('--')) throw usageError(`Option --${name} needs a value.`);
      value = next;
      index += 1;
    }
    if (name === 'path') options.paths.push(value);
    else options[name] = value;
  }
  return options;
}

function rejectUnknownOptions(command, options) {
  const allowed = new Set([...COMMON_OPTIONS, ...(COMMAND_OPTIONS[command] ?? [])]);
  for (const key of Object.keys(options)) {
    if (key === '_' || key === 'paths') continue;
    if (!allowed.has(key)) throw usageError(`Unknown option --${key} for "${command}".`);
  }
  if (options.paths.length > 0 && command !== 'guard') throw usageError('--path is only accepted by "guard".');
}

function numberOption(options, name) {
  if (options[name] === undefined) return undefined;
  const value = Number(options[name]);
  if (!Number.isFinite(value) || value <= 0) throw usageError(`--${name} must be a positive number.`);
  return value;
}

function positionalPackage(options) {
  const packageId = options._[1];
  if (!packageId) throw usageError(`Missing <package> for "${options._[0]}".`);
  return packageId;
}

function tokenOption(options) {
  return options.token ?? process.env.AGENTLINK_TOKEN;
}

function memberOption(options) {
  return options.member ?? process.env.AGENTLINK_MEMBER;
}

function runCommand(command, options, root) {
  switch (command) {
    case 'init': {
      const data = initProject(root);
      return { data, text: formatInit(data) };
    }
    case 'status': {
      const data = getStatus(root);
      return { data, text: formatStatus(data) };
    }
    case 'claim': {
      const data = claimPackage(root, {
        packageId: positionalPackage(options),
        member: memberOption(options),
        ttlSeconds: numberOption(options, 'ttl'),
      });
      return { data, text: formatBrief(data) };
    }
    case 'brief': {
      const data = getBrief(root, { packageId: positionalPackage(options), token: tokenOption(options) });
      return { data, text: formatBrief(data) };
    }
    case 'guard': {
      const data = guardPaths(root, {
        packageId: positionalPackage(options),
        token: tokenOption(options),
        paths: options.paths,
      });
      return { data, text: formatGuard(data) };
    }
    case 'renew': {
      const data = renewLease(root, {
        packageId: positionalPackage(options),
        token: tokenOption(options),
        ttlSeconds: numberOption(options, 'ttl'),
      });
      return { data, text: formatRenew(data) };
    }
    case 'release': {
      const data = releaseLease(root, { packageId: positionalPackage(options), token: tokenOption(options) });
      return { data, text: formatRelease(data) };
    }
    case 'submit': {
      const data = submitPackage(root, {
        packageId: positionalPackage(options),
        token: tokenOption(options),
        message: options.message ?? '',
        skipChecks: options['skip-checks'] === true,
      });
      return { data, text: formatSubmit(data) };
    }
    case 'integrate': {
      const data = integratePackage(root, { packageId: positionalPackage(options) });
      return { data, text: formatIntegrate(data) };
    }
    default:
      throw usageError(`Unknown command "${command}". Run "agentlink help".`);
  }
}

function writeOut(text) {
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

/**
 * @param {string[]} argv arguments after the executable and script name
 * @returns {number} process exit code
 */
export function main(argv) {
  let options;
  try {
    options = parseArgv(argv);
    if (options.help || options._[0] === 'help' || options._.length === 0) {
      writeOut(HELP);
      return options.help || options._[0] === 'help' ? 0 : 1;
    }
    const command = options._[0];
    if (!(command in COMMAND_OPTIONS)) throw usageError(`Unknown command "${command}". Run "agentlink help".`);
    rejectUnknownOptions(command, options);

    let root;
    try {
      root = options.root !== undefined ? path.resolve(options.root) : findProjectRoot(process.cwd());
    } catch (error) {
      if (error instanceof AgentLinkError && command === 'init' && options.root !== undefined) {
        root = path.resolve(options.root);
      } else {
        throw error;
      }
    }
    const { data, text } = runCommand(command, options, root);
    if (options.json) writeOut(JSON.stringify({ ok: true, ...data }, null, 2));
    else writeOut(text);
    return 0;
  } catch (error) {
    const known = error instanceof AgentLinkError;
    const payload = known
      ? error.toJSON()
      : { code: 'INTERNAL_ERROR', message: error?.message ? String(error.message) : String(error) };
    if (options?.json) {
      writeOut(JSON.stringify({ ok: false, error: payload }, null, 2));
    } else {
      process.stderr.write(`Error [${payload.code}]: ${payload.message}\n`);
      if (!known && process.env.AGENTLINK_DEBUG) process.stderr.write(`${error?.stack ?? ''}\n`);
    }
    return 1;
  }
}
