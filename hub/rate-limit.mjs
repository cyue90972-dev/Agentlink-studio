/** Small in-process fixed-window limiters used by the standalone Hub. */

export function pruneExpiredBuckets(buckets, now = Date.now()) {
  let removed = 0;
  for (const [key, bucket] of buckets) {
    if (now >= bucket.resetAt) { buckets.delete(key); removed += 1; }
  }
  return removed;
}

export function consumeRateLimit(buckets, key, limit, windowMs, now = Date.now()) {
  // Keep the map bounded when an attacker cycles keys (e.g. spoofed IP array
  // only when trustProxy is correctly configured, or many real clients).
  if (buckets.size > 256) pruneExpiredBuckets(buckets, now);
  let bucket = buckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + windowMs };
    buckets.set(key, bucket);
  }
  bucket.count += 1;
  if (bucket.count > limit) {
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
  }
  return { allowed: true, remaining: limit - bucket.count };
}

/**
 * Consecutive failed password attempts per normalized account name.
 * A trade-off: a third party can temporarily lock a known account by guessing
 * wrong; the configurable short lock window and per-IP limit bound that cost.
 */
export function createLoginFailureGuard({ failureLimit = 5, windowMs = 15 * 60_000, lockMs = 5 * 60_000 } = {}) {
  const attempts = new Map();
  function prune(now) {
    for (const [k, item] of attempts) {
      const lockExpired = Boolean(item.lockedUntil && item.lockedUntil <= now);
      const windowExpired = !item.lockedUntil && (now - item.firstFailureAt >= windowMs);
      if (lockExpired || windowExpired) attempts.delete(k);
    }
  }
  return {
    check(key, now = Date.now()) {
      const item = attempts.get(key);
      if (!item) return { locked: false };
      if (item.lockedUntil && item.lockedUntil > now) {
        return { locked: true, retryAfterSeconds: Math.max(1, Math.ceil((item.lockedUntil - now) / 1000)) };
      }
      if ((item.lockedUntil && item.lockedUntil <= now) || now - item.firstFailureAt >= windowMs) attempts.delete(key);
      return { locked: false };
    },
    fail(key, now = Date.now()) {
      if (attempts.size > 256) prune(now);
      let item = attempts.get(key);
      if (!item || now - item.firstFailureAt >= windowMs || (item.lockedUntil && item.lockedUntil <= now)) {
        item = { firstFailureAt: now, count: 0, lockedUntil: 0 };
        attempts.set(key, item);
      }
      item.count += 1;
      if (item.count >= failureLimit) item.lockedUntil = now + lockMs;
      return { count: item.count, locked: item.count >= failureLimit, retryAfterSeconds: item.count >= failureLimit ? Math.max(1, Math.ceil(lockMs / 1000)) : null };
    },
    succeed(key) { attempts.delete(key); },
    get size() { return attempts.size; },
  };
}
