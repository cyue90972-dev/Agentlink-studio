#!/usr/bin/env node
/**
 * Safely initialize the first owner account in a fresh AgentLink Hub data directory
 * BEFORE exposing the Hub behind Caddy HTTPS — eliminates the empty-Hub first-user takeover window.
 *
 * Idempotent: if any user already exists in state.json, exits cleanly without modifying state.
 *
 * Usage:
 *   node scripts/hub-init-owner.mjs --data /var/lib/agentlink-hub [--name Owner] [--password <pwd>] [--json]
 */
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Hub, HubError } from '../hub/hub.mjs';

function generateStrongPassword() {
  // 20-char URL-safe random secret with high entropy (~120 bits)
  return randomBytes(15).toString('base64url');
}

export function initHubOwner({ dataDir, name = 'Owner', password, _onBeforeSetPassword } = {}) {
  if (!dataDir || typeof dataDir !== 'string') {
    throw new Error('initHubOwner requires a non-empty dataDir.');
  }
  const cleanOwnerName = String(name ?? '').trim();
  if (!cleanOwnerName || cleanOwnerName.length > 60) {
    throw new HubError(400, 'INVALID_NAME', 'Owner name must be 1 to 60 characters.');
  }

  const chosenPassword = password === undefined || password === null || password === ''
    ? generateStrongPassword()
    : String(password);
  if (chosenPassword.length < 8 || chosenPassword.length > 256) {
    throw new HubError(400, 'WEAK_PASSWORD', 'Password must contain 8 to 256 characters.');
  }

  const hub = new Hub({ dataDir: path.resolve(dataDir) });
  const existingUsers = Object.keys(hub.state.users);
  if (existingUsers.length > 0) {
    return {
      initialized: false,
      skipped: true,
      userCount: existingUsers.length,
    };
  }

  const created = hub.createUser(cleanOwnerName);
  let secured;
  try {
    if (typeof _onBeforeSetPassword === 'function') _onBeforeSetPassword(created.user);
    secured = hub.setPassword(created.user.id, chosenPassword);
  } catch (err) {
    // Roll back so a failed password setup never leaves a passwordless user locking out the Hub
    delete hub.state.users[created.user.id];
    hub.save();
    throw err;
  }
  return {
    initialized: true,
    skipped: false,
    userCount: Object.keys(hub.state.users).length,
    user: secured.user,
    password: chosenPassword,
    recoveryCode: secured.recoveryCode,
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
  const dataDir = option('data');
  const name = option('name', 'Owner');
  const password = option('password', process.env.AGENTLINK_OWNER_PASSWORD || undefined);
  const json = argv.includes('--json');

  if (!dataDir) {
    console.error('Usage: node scripts/hub-init-owner.mjs --data <hub-data-dir> [--name Owner] [--password <pwd>] [--json]');
    process.exit(1);
  }

  try {
    const result = initHubOwner({ dataDir, name, password });
    if (json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.skipped) {
      console.log(`[hub-init-owner] Hub already has ${result.userCount} user(s); skipping initialization (invite-only already active).`);
    } else {
      console.log('==============================================================');
      console.log(' AgentLink Hub First Owner Initialized (Invite-Only Active)');
      console.log('==============================================================');
      console.log(` Account Name : ${result.user.name}`);
      console.log(` User ID      : ${result.user.id}`);
      console.log(` Password     : ${result.password}`);
      console.log(` Recovery Code: ${result.recoveryCode}`);
      console.log('--------------------------------------------------------------');
      console.log(' SAVE THE PASSWORD AND ONE-TIME RECOVERY CODE NOW.');
      console.log(' The recovery code is stored only as a hash and cannot be shown again.');
      console.log('==============================================================');
    }
  } catch (err) {
    console.error(`[hub-init-owner] Failed: ${err.message}`);
    process.exitCode = 1;
  }
}
