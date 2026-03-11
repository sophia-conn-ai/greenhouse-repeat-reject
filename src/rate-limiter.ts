export class RateLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private queue: number[] = [];

  constructor(maxRequests = 10, windowMs = 10_000) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }

  async acquire(): Promise<void> {
    const now = Date.now();
    this.queue = this.queue.filter((t) => now - t < this.windowMs);

    if (this.queue.length < this.maxRequests) {
      this.queue.push(now);
      return;
    }

    const oldestTimestamp = this.queue[0];
    const waitMs = this.windowMs - (now - oldestTimestamp) + 50;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    return this.acquire();
  }

  async backoff(retryAfterMs = 10_000): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, retryAfterMs));
    this.queue = [];
  }
}
