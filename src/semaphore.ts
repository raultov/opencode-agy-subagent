/** Counts free slots; `acquire` waits for one, in call order, and gives up when its signal aborts. */
export class Semaphore {
  private available: number;
  private readonly waiting: Array<() => void> = [];

  constructor(slots: number) {
    if (!Number.isInteger(slots) || slots < 1) throw new Error("slots must be a positive integer");
    this.available = slots;
  }

  /** Free slots right now (for tests and progress messages). */
  get free(): number {
    return this.available;
  }

  /** Resolves with a release function once a slot is free. */
  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw new Error("cancelled while waiting for a free Antigravity slot");
    if (this.available > 0) {
      this.available -= 1;
      return this.releaser();
    }
    await new Promise<void>((resolve, reject) => {
      const grant = (): void => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      };
      const onAbort = (): void => {
        const index = this.waiting.indexOf(grant);
        if (index >= 0) this.waiting.splice(index, 1);
        reject(new Error("cancelled while waiting for a free Antigravity slot"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiting.push(grant);
    });
    return this.releaser();
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      // A waiter takes the slot over directly, so the count only grows when nobody waits.
      if (next) next();
      else this.available += 1;
    };
  }
}
