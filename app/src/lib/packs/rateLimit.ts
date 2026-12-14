// A small in-memory sliding-window rate limiter. It lives in one server process: it resets on restart and is not
// shared between several servers. It slows guessing and hammering; it is not a substitute for the 150-bit codes.
export type RateLimiter = {
  /** true if this request is allowed (and counts it); false if the client is over the limit */
  allow(key: string): boolean;
  /** seconds until the oldest counted request leaves the window (for Retry-After) */
  retryAfter(key: string): number;
};

export function createRateLimiter(opts: { limit: number; windowMs: number; now?: () => number; maxKeys?: number }): RateLimiter {
  const now = opts.now ?? Date.now;
  const maxKeys = opts.maxKeys ?? 10_000;
  const hits = new Map<string, number[]>();

  const prune = (key: string, t: number) => {
    const list = (hits.get(key) ?? []).filter((x) => t - x < opts.windowMs);
    if (list.length) hits.set(key, list);
    else hits.delete(key);
    return list;
  };

  return {
    allow(key) {
      const t = now();
      const list = prune(key, t);
      if (list.length >= opts.limit) return false;
      if (hits.size >= maxKeys && !hits.has(key)) {
        // memory guard: drop the oldest key instead of growing without bound
        const first = hits.keys().next().value;
        if (first !== undefined) hits.delete(first);
      }
      list.push(t);
      hits.set(key, list);
      return true;
    },
    retryAfter(key) {
      const t = now();
      const list = prune(key, t);
      if (!list.length) return 0;
      return Math.max(1, Math.ceil((list[0] + opts.windowMs - t) / 1000));
    },
  };
}
