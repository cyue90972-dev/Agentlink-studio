/**
 * AgentLink — DeepSeek Harness (DSH) adapter.
 *
 * Registers one native tool and one DSH skill. The tool is a thin, argument-safe
 * bridge to the local AgentLink CLI; all coordination invariants live there.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pluginDir = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.resolve(pluginDir, '..', 'bin', 'agentlink.mjs');
const skillPath = path.join(pluginDir, 'skill.md');

const ACTIONS = ['status', 'claim', 'brief', 'guard', 'renew', 'release', 'submit', 'integrate'];
const ARG_KEYS = new Set(['action', 'package', 'member', 'token', 'paths', 'ttlSeconds', 'message', 'project']);
const FALLBACK_CODES = new Set(['ENOENT', 'EACCES', 'EPERM']);

const TOOL_DESCRIPTION = `Coordinate parallel agents on an AgentLink project (a repository with agentlink.json).

Start with action "status" to read the board. Claim a package only for the member the user assigned: "claim" returns an isolated Git worktree, a write scope, acceptance checks and a lease token. Edit ONLY inside that worktree, and only paths in that scope. Before writing a new path, call "guard" with the token and repository-relative paths. Finish with "submit": it rejects any change outside the write scope, runs the acceptance checks in the worktree, commits the result and ends the lease. "integrate" merges a submitted package into the integration branch (do it only when asked). "renew" extends a lease; "release" gives a claimed package back; "brief" reprints the current lease instructions.

A failed action returns { ok: false } with an error such as OUT_OF_SCOPE, LEASE_EXPIRED or CHECKS_FAILED. Fix the situation inside the same worktree or report it; never bypass the gate or edit .agentlink/state.json or agentlink.json.`;

const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      enum: ACTIONS,
      description: 'Operation to perform. status: read the board. claim: get a lease + worktree for one package. brief: reprint the lease brief. guard: check paths before writing. renew: extend the lease. release: give the claim back. submit: validate, check, commit and end the lease. integrate: merge a submitted package into the integration branch.',
    },
    package: {
      type: 'string',
      description: 'Work-package id shown by status. Required for claim, brief, guard, renew, release, submit and integrate.',
    },
    member: {
      type: 'string',
      description: 'Your member id from agentlink.json (for example "alice"). Required for claim; must be the package owner or the claim is refused.',
    },
    token: {
      type: 'string',
      description: 'Lease token printed by the latest claim for this package. Required for brief, guard, renew, release and submit. Never put it in files or commits.',
    },
    paths: {
      type: 'array',
      items: { type: 'string' },
      description: 'Repository-relative file paths (for example "src/auth/auth.mjs") to check before writing. Required for guard; pass each path in the same call.',
    },
    ttlSeconds: {
      type: 'number',
      description: 'New lease lifetime in seconds. Optional for claim (default from agentlink.json) and renew (default: keep the current TTL).',
    },
    message: {
      type: 'string',
      description: 'Short summary used as the commit body when submitting. Optional for submit.',
    },
    project: {
      type: 'string',
      description: 'Optional path to an AgentLink project root, resolved against the session working directory. Omit to use the session working directory (or a linked worktree of it).',
    },
  },
};

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ok', 'message'],
  properties: {
    ok: { type: 'boolean', description: 'True when the AgentLink command succeeded.' },
    message: { type: 'string', description: 'Human-readable command output or error.' },
  },
};

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateArgs(raw) {
  if (!isRecord(raw)) throw new Error('agentlink: arguments must be an object.');
  for (const key of Object.keys(raw)) {
    if (!ARG_KEYS.has(key)) throw new Error(`agentlink: unknown argument "${key}".`);
  }
  const { action } = raw;
  if (typeof action !== 'string' || !ACTIONS.includes(action)) {
    throw new Error(`agentlink: "action" must be one of ${ACTIONS.join(', ')}.`);
  }
  const checkString = (key, required = true) => {
    const value = raw[key];
    if (value === undefined) {
      if (required) throw new Error(`agentlink: action "${action}" needs "${key}".`);
      return undefined;
    }
    if (typeof value !== 'string' || value.length === 0) throw new Error(`agentlink: "${key}" must be a non-empty string.`);
    return value;
  };
  if (raw.ttlSeconds !== undefined) {
    if (typeof raw.ttlSeconds !== 'number' || !Number.isFinite(raw.ttlSeconds) || raw.ttlSeconds <= 0) {
      throw new Error('agentlink: "ttlSeconds" must be a positive number.');
    }
  }
  if (raw.paths !== undefined) {
    if (!Array.isArray(raw.paths) || raw.paths.length === 0 || raw.paths.some((p) => typeof p !== 'string' || p.length === 0)) {
      throw new Error('agentlink: "paths" must be a non-empty array of non-empty strings.');
    }
  }
  if (raw.message !== undefined && typeof raw.message !== 'string') throw new Error('agentlink: "message" must be a string.');
  if (raw.project !== undefined && (typeof raw.project !== 'string' || raw.project.length === 0)) {
    throw new Error('agentlink: "project" must be a non-empty string when given.');
  }

  const args = { action };
  switch (action) {
    case 'status':
      break;
    case 'claim':
      args.package = checkString('package');
      args.member = checkString('member');
      if (raw.ttlSeconds !== undefined) args.ttlSeconds = raw.ttlSeconds;
      break;
    case 'brief':
      args.package = checkString('package');
      args.token = checkString('token');
      break;
    case 'guard':
      args.package = checkString('package');
      args.token = checkString('token');
      if (raw.paths === undefined) throw new Error('agentlink: action "guard" needs "paths".');
      args.paths = raw.paths;
      break;
    case 'renew':
      args.package = checkString('package');
      args.token = checkString('token');
      if (raw.ttlSeconds !== undefined) args.ttlSeconds = raw.ttlSeconds;
      break;
    case 'release':
      args.package = checkString('package');
      args.token = checkString('token');
      break;
    case 'submit':
      args.package = checkString('package');
      args.token = checkString('token');
      if (raw.message !== undefined) args.message = raw.message;
      break;
    case 'integrate':
      args.package = checkString('package');
      break;
    default:
      break;
  }
  if (raw.project !== undefined) args.project = raw.project;
  return args;
}

function buildCliArgs(args) {
  const command = [args.action];
  switch (args.action) {
    case 'claim':
      command.push(args.package, '--member', args.member);
      if (args.ttlSeconds !== undefined) command.push('--ttl', String(args.ttlSeconds));
      break;
    case 'brief':
    case 'renew':
    case 'release':
      command.push(args.package, '--token', args.token);
      if (args.ttlSeconds !== undefined) command.push('--ttl', String(args.ttlSeconds));
      break;
    case 'guard':
      command.push(args.package, '--token', args.token);
      for (const file of args.paths) command.push('--path', file);
      break;
    case 'submit':
      command.push(args.package, '--token', args.token);
      if (args.message) command.push('--message', args.message);
      break;
    case 'integrate':
      command.push(args.package);
      break;
    default:
      break;
  }
  return command;
}

function runAttempt(executable, envExtra, cliArgs, { cwd, signal }) {
  return new Promise((resolve) => {
    execFile(executable, [cliPath, ...cliArgs], {
      cwd,
      env: { ...process.env, ...envExtra, FORCE_COLOR: '0', NO_COLOR: '1' },
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
      signal,
    }, (error, stdout, stderr) => {
      if (error?.name === 'AbortError' || signal?.aborted) {
        resolve({ ok: false, message: 'AgentLink command was aborted.' });
        return;
      }
      if (error && typeof error.code === 'string' && FALLBACK_CODES.has(error.code)) {
        resolve({ spawnFailed: true, code: error.code, message: error.message });
        return;
      }
      if (error) {
        const detail = (stderr || '').trim() || (stdout || '').trim() || error.message || 'AgentLink command failed.';
        resolve({ ok: false, message: detail });
        return;
      }
      resolve({ ok: true, message: (stdout || '').trim() || 'Done.' });
    });
  });
}

async function runCli(cliArgs, context) {
  const electronEnv = process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {};
  let result = await runAttempt(process.execPath, electronEnv, cliArgs, context);
  if (result.spawnFailed) {
    // A DSH Desktop launch normally runs the CLI through its Electron runtime
    // as Node. If that mode is unavailable, try a normal node on PATH.
    const fallback = await runAttempt('node', {}, cliArgs, context);
    result = fallback.spawnFailed
      ? { ok: false, message: `Could not start the AgentLink CLI (${result.code}; fallback: ${fallback.code}). Ensure Node.js is available to DSH.` }
      : fallback;
  }
  delete result.spawnFailed;
  return result;
}

function agentlinkTool(getContext) {
  return {
    name: 'agentlink',
    description: TOOL_DESCRIPTION,
    parameters: PARAMETERS,
    output: {
      schema: OUTPUT_SCHEMA,
      render(_args, value) {
        return [{ type: 'text', text: value.message }];
      },
    },
    async execute(rawArgs, exec) {
      const args = validateArgs(rawArgs);
      const ctx = getContext();
      let cwd = process.cwd();
      if (exec.agent !== undefined) {
        try {
          cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal);
        } catch {
          // Keep going with the host cwd only if the working directory cannot be resolved.
          cwd = process.cwd();
        }
      }
      let cliArgs = buildCliArgs(args);
      if (args.project !== undefined) {
        cliArgs = ['--root', path.resolve(cwd, args.project), ...cliArgs];
      }
      return runCli(cliArgs, { cwd, signal: exec.signal });
    },
  };
}

const SKILL = {
  name: 'agentlink',
  description: 'Coordinate agents on an AgentLink project: ownership scopes, lease tokens, isolated Git worktrees, acceptance gates and integration.',
  whenToUse: 'Use when the repository contains agentlink.json or the user mentions AgentLink. Follow this skill before editing an AgentLink-managed repository.',
  source: 'runtime',
  invocation: { modelInvocable: true, userInvocable: true },
  content: fs.readFileSync(skillPath, 'utf8'),
};

export const name = 'agentlink';
export const inject = ['tools', 'skills', 'workingDirectory'];

export function apply(ctx) {
  if (!fs.existsSync(cliPath)) {
    throw new Error(`AgentLink plugin is incomplete: missing CLI at ${cliPath}`);
  }
  ctx.tools.register(agentlinkTool(() => ctx));
  ctx.skills.register(SKILL);
}

// Pure helpers exposed only for the adapter's unit tests.
export const _internals = { validateArgs, buildCliArgs, PARAMETERS, OUTPUT_SCHEMA };
