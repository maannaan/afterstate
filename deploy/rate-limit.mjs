/** Fixed one-minute windows per key. */
export class RateLimiter {
  constructor(limit, windowMs = 60000) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.counts = new Map();
    this.resetAt = Date.now() + windowMs;
  }

  allow(key) {
    const now = Date.now();
    if (now >= this.resetAt) {
      this.counts.clear();
      this.resetAt = now + this.windowMs;
    }
    const count = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, count);
    return count <= this.limit;
  }
}
