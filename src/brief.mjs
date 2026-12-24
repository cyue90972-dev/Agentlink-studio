/** Build the self-contained work brief handed to an agent after claim. */
import path from 'node:path';
import { worktreePath } from './state.mjs';

function minutesLeft(expiresAt, nowMs) {
  const ms = Date.parse(expiresAt) - nowMs;
  if (!(ms > 0)) return 'expired';
  const mins = Math.ceil(ms / 60_000);
  return `about ${mins} min from now`;
}

export function buildBrief({ root, manifest, pkg, lease, nowMs = Date.now() }) {
  const worktreeAbs = worktreePath(root, lease.worktree);
  const lines = [];
  lines.push(`AgentLink work brief — ${pkg.id}`);
  lines.push('');
  lines.push(`Project: ${manifest.project}`);
  if (manifest.description) lines.push(`Summary: ${manifest.description}`);
  lines.push(`Package: ${pkg.title}`);
  if (pkg.description) lines.push(`What to deliver: ${pkg.description}`);
  if (pkg.guidance) lines.push(`Package guidance: ${pkg.guidance}`);
  if (pkg.harness) lines.push(`Preferred harness: ${pkg.harness}`);
  if (pkg.dependsOn?.length) lines.push(`Integrated dependencies: ${pkg.dependsOn.join(', ')}`);
  lines.push(`Assigned member: ${lease.member} · generation ${lease.generation}`);
  if (manifest.teamProfile) lines.push(`Team profile: ${JSON.stringify(manifest.teamProfile)}`);
  lines.push('');
  lines.push('WORKTREE — edit only inside this directory:');
  lines.push(`  ${worktreeAbs}`);
  lines.push(`  branch ${lease.branch} · base commit ${lease.baseCommit}`);
  lines.push('');
  lines.push('WRITE SCOPE — only these paths may be changed or added:');
  for (const scope of pkg.write) lines.push(`  - ${scope}`);
  lines.push('  A trailing slash means the whole directory subtree; otherwise it is one exact file.');
  lines.push('');
  if (pkg.read.length > 0) {
    lines.push('READ SCOPE — reference only, never edit:');
    for (const scope of pkg.read) lines.push(`  - ${scope}`);
  }
  lines.push('Everything outside WRITE SCOPE is read-only. Do not edit the main checkout.');
  lines.push('');
  if (pkg.acceptance.length > 0) {
    lines.push('ACCEPTANCE — these commands run automatically inside the worktree on submit:');
    for (const command of pkg.acceptance) lines.push(`  $ ${command}`);
  } else {
    lines.push('ACCEPTANCE — no automated checks are configured for this package.');
  }
  lines.push('');
  lines.push('LEASE:');
  lines.push(`  token: ${lease.token}`);
  lines.push(`  expires: ${lease.expiresAt} (${minutesLeft(lease.expiresAt, nowMs)})`);
  lines.push('  The token is a fence: once this lease expires or is replaced, this worktree cannot submit.');
  lines.push('');
  lines.push('PROTOCOL:');
  lines.push('  1. Only write inside the worktree above. Never edit the main checkout.');
  lines.push('  2. Only paths in WRITE SCOPE may change. Before touching a new path, guard it.');
  lines.push('  3. Never edit agentlink.json or change another package. If the boundary is wrong, stop and report.');
  lines.push('  4. Renew before expiry if the task takes long. After expiry, changes in this worktree are kept but rejected; re-claim for a fresh worktree.');
  lines.push('  5. When done, submit the worktree; it becomes reviewable and can be integrated by the lead.');
  lines.push('');
  lines.push('COMMANDS (run against the project root; paths are repository-relative):');
  lines.push(`  agentlink guard ${pkg.id} --token <token> --path <path>`);
  lines.push(`  agentlink renew ${pkg.id} --token <token> --ttl <seconds>`);
  lines.push(`  agentlink submit ${pkg.id} --token <token> --message "<short summary>"`);
  lines.push(`  agentlink brief ${pkg.id} --token <token>`);
  lines.push('');
  lines.push('DSH: use the `agentlink` tool with the same package id, token and paths (actions: guard, renew, submit).');
  return lines.join('\n');
}
