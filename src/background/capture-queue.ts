export interface CaptureQueueOptions {
  minIntervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Serializes `chrome.tabs.captureVisibleTab` invocations and enforces a minimum
 * interval between calls so rapid clicks comply with Chrome's capture rate limit
 * without dropping text steps or throwing unhandled errors.
 */
export class CaptureQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private lastCaptureAt = 0;
  private readonly minIntervalMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: CaptureQueueOptions = {}) {
    this.minIntervalMs = options.minIntervalMs ?? 550;
    this.now = options.now ?? (() => Date.now());
    this.sleep =
      options.sleep ??
      ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(async () => {
      const elapsed = this.now() - this.lastCaptureAt;
      if (this.lastCaptureAt > 0 && elapsed < this.minIntervalMs) {
        await this.sleep(this.minIntervalMs - elapsed);
      }
      this.lastCaptureAt = this.now();
      return task();
    });

    this.tail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  /**
   * Waits for all currently queued capture tasks to finish (up to timeoutMs)
   * so stopping a recording does not prematurely cut off the last click's screenshot.
   */
  async drain(timeoutMs = 1500): Promise<void> {
    await Promise.race([
      this.tail,
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }
}

export function isRateLimitError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? '');
  return /MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND|quota|rate.?limit/i.test(msg);
}
