/** Fixed-window failure counter for login attempts, per key plus a global cap. */
export class LoginRateLimiter {
  readonly #hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly perKey = 5,
    private readonly global = 50,
    private readonly windowMs = 15 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  #bucket(key: string) {
    const t = this.now();
    let b = this.#hits.get(key);
    if (!b || b.resetAt <= t) {
      b = { count: 0, resetAt: t + this.windowMs };
      this.#hits.set(key, b);
    }
    return b;
  }

  /** Seconds until the key may try again, or 0 if allowed. */
  blockedFor(key: string): number {
    const t = this.now();
    for (const k of [key, "*"]) {
      const b = this.#bucket(k);
      const max = k === "*" ? this.global : this.perKey;
      if (b.count >= max) return Math.ceil((b.resetAt - t) / 1000);
    }
    return 0;
  }

  fail(key: string): void {
    this.#bucket(key).count++;
    this.#bucket("*").count++;
    if (this.#hits.size > 10_000) this.#hits.clear();
  }

  succeed(key: string): void {
    this.#hits.delete(key);
  }
}
