/** Human-friendly CLI renderers. JSON output is assembled by src/cli.mjs from raw data. */
function pad(text, width) {
  return String(text).padEnd(width, ' ');
}

function shortSha(sha) {
  return sha ? sha.slice(0, 12) : '';
}

function formatSeconds(seconds) {
  const s = Math.max(0, Math.ceil(seconds));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.ceil(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

function listFiles(files, limit = 20) {
  const lines = files.slice(0, limit).map((file) => `  - ${file}`);
  if (files.length > limit) lines.push(`  … and ${files.length - limit} more`);
  return lines.join('\n');
}

export function formatInit(data) {
  const lines = [];
  if (data.alreadyInitialized) lines.push(`AgentLink is already initialized for "${data.project}".`);
  else lines.push(`AgentLink initialized for "${data.project}" (${data.packages} package${data.packages === 1 ? '' : 's'}).`);
  lines.push(`Project root:      ${data.root}`);
  lines.push(`Base branch:       ${data.baseBranch}`);
  lines.push(`Integration branch: ${data.integrationBranch}`);
  lines.push('Local state:       .agentlink/  (kept out of Git via .git/info/exclude)');
  lines.push('');
  lines.push('Next: run `agentlink status`, then `agentlink claim <package> --member <member>`.');
  return lines.join('\n');
}

function packageStateDetail(pkg) {
  const s = pkg.state;
  if (s === 'claimed' && pkg.lease) {
    return `${pkg.lease.member} · g${pkg.lease.generation} · expires in ${formatSeconds(pkg.lease.remainingSeconds)}`;
  }
  if (s === 'expired' && pkg.lease) return `lease expired · g${pkg.lease.generation} can be reclaimed`;
  if (s === 'submitted' && pkg.submission) return `${shortSha(pkg.submission.commit)} · ${pkg.submission.changedFiles?.length ?? 0} files · awaiting integrate`;
  if (s === 'integrated' && pkg.submission) return `${shortSha(pkg.submission.commit)} → ${shortSha(pkg.submission.integrationCommit)}`;
  return '—';
}

export function formatStatus(data) {
  const lines = [];
  lines.push(`AgentLink · ${data.project}`);
  if (data.description) lines.push(data.description);
  lines.push(`Root: ${data.root}`);
  lines.push(`Integration: ${data.integrationBranch} — ${data.integrationAhead ?? '?'} ahead, ${data.integrationBehind ?? '?'} behind ${data.baseBranch}`);
  if (data.integrationBehind > 0) lines.push('Note: the base branch has moved ahead of the integration branch; land or reconcile before continuing.');
  lines.push('');
  if (data.packages.length === 0) {
    lines.push('No work packages are defined yet. Add packages to agentlink.json.');
    return lines.join('\n');
  }
  const rows = data.packages.map((pkg) => [
    pkg.id,
    pkg.owner ?? '(any)',
    pkg.state,
    `g${pkg.generation}`,
    packageStateDetail(pkg),
  ]);
  const headers = ['PACKAGE', 'OWNER', 'STATE', 'GEN', 'LEASE / SUBMISSION'];
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((row) => String(row[i]).length)));
  lines.push(headers.map((h, i) => pad(h, widths[i])).join('  ').trimEnd());
  lines.push(widths.map((w) => '-'.repeat(w)).join('  '));
  for (const row of rows) lines.push(row.map((cell, i) => pad(cell, widths[i])).join('  ').trimEnd());
  lines.push('');
  lines.push('WRITE SCOPES');
  for (const pkg of data.packages) lines.push(`  ${pkg.id}: ${pkg.write.join(', ')}`);
  lines.push('');
  lines.push('Next: show one package inside the lease/brief, or claim an idle package.');
  return lines.join('\n');
}

export function formatGuard(data) {
  return [`Path check passed for "${data.packageId}".`, ...data.allowed.map((file) => `  allowed: ${file}`)].join('\n');
}

export function formatRenew(data) {
  return `Lease renewed for "${data.packageId}" until ${data.lease.expiresAt} (${formatSeconds(data.lease.remainingSeconds)} remaining).`;
}

export function formatRelease(data) {
  return `Released the lease for "${data.packageId}" (generation ${data.generation}). Its worktree is left in place without an active lease.`;
}

export function formatSubmit(data) {
  const lines = [];
  lines.push(`Submitted "${data.packageId}" (generation ${data.generation}) as ${shortSha(data.commit)} on ${data.branch}.`);
  lines.push(`Changed files (${data.changedFiles.length}):`);
  lines.push(listFiles(data.changedFiles));
  if (data.checks.length > 0) lines.push(`Acceptance: ${data.checks.length}/${data.checks.length} checks passed.`);
  else if (data.skippedChecks) lines.push('Acceptance: checks were skipped explicitly.');
  else lines.push('Acceptance: no automated checks configured.');
  lines.push(`Next: agentlink integrate ${data.packageId}`);
  return lines.join('\n');
}

export function formatIntegrate(data) {
  const lines = [];
  lines.push(`Integrated "${data.packageId}" into ${data.integrationBranch}.`);
  lines.push(`Package commit: ${shortSha(data.commit)}`);
  lines.push(`Integration head: ${shortSha(data.integrationHead)}${data.alreadyMerged ? ' (already merged; state recovered)' : ''}`);
  lines.push(`Changed files (${data.changedFiles.length}):`);
  lines.push(listFiles(data.changedFiles));
  lines.push('');
  lines.push(`Land when ready: git switch ${data.baseBranch} && git merge --ff-only ${data.integrationBranch}`);
  lines.push(`Check status: agentlink status`);
  return lines.join('\n');
}

export function formatBrief(data) {
  return data.brief;
}
