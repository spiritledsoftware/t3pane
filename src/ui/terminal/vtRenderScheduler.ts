export const DEFAULT_VT_RENDER_INTERVAL_MS = 16;

export interface VtRenderSchedulerOptions {
  readonly intervalMs?: number;
  readonly now?: () => number;
  readonly setTimer?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  readonly clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
}

/**
 * Leading + trailing render-tick scheduler for VT100 output bursts.
 *
 * - Idle first event renders immediately (0ms added echo latency).
 * - Subsequent events within `intervalMs` coalesce into one trailing tick.
 * - `flush()` cancels any pending trailing tick and renders immediately (resize/reset/session change).
 * - `dispose()` cancels any pending timer and suppresses all subsequent renders.
 */
export class VtRenderScheduler {
  private readonly onRender: () => void;
  private readonly intervalMs: number;
  private readonly now: () => number;
  private readonly setTimer: (
    callback: () => void,
    delayMs: number,
  ) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (handle: ReturnType<typeof setTimeout>) => void;

  private lastRenderAt: number | null = null;
  private pending = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(onRender: () => void, options: VtRenderSchedulerOptions = {}) {
    this.onRender = onRender;
    this.intervalMs = Math.max(0, options.intervalMs ?? DEFAULT_VT_RENDER_INTERVAL_MS);
    this.now = options.now ?? (() => performance.now());
    this.setTimer = options.setTimer ?? ((cb, delay) => setTimeout(cb, delay));
    this.clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle));
  }

  get hasPending(): boolean {
    return this.pending;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  schedule(): void {
    if (this.disposed) return;

    const current = this.now();
    const elapsed = this.lastRenderAt === null ? this.intervalMs : current - this.lastRenderAt;

    if (elapsed >= this.intervalMs) {
      if (this.timer !== null) {
        this.clearTimer(this.timer);
        this.timer = null;
      }
      this.pending = false;
      this.lastRenderAt = current;
      this.onRender();
      return;
    }

    this.pending = true;
    if (this.timer !== null) return;

    const remaining = Math.min(this.intervalMs, Math.max(0, this.intervalMs - elapsed));
    this.timer = this.setTimer(() => {
      this.timer = null;
      if (this.disposed || !this.pending) return;
      this.pending = false;
      this.lastRenderAt = this.now();
      this.onRender();
    }, remaining);
  }

  flush(): void {
    if (this.disposed) return;

    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    this.pending = false;
    this.lastRenderAt = this.now();
    this.onRender();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pending = false;
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
  }
}
