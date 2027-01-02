export interface PendingTerminalCommand<E extends string = string, T extends string = string> {
  readonly environmentId: E;
  readonly threadId: T;
  readonly terminalId: string;
  readonly data: string;
}

/**
 * Tracks initial commands queued for newly spawned terminal tabs:
 * - Captures `environmentId` and `threadId` at spawn time so later thread switches cannot misroute input.
 * - Waits until PTY attach reaches `Success` before sending (never fires early on slow/remote servers).
 * - Tracks and clears any post-attach settle timer on tab close, attach failure, or surface unmount
 *   so timers never leak or execute post-unmount.
 */
export class PendingTerminalCommandQueue<E extends string = string, T extends string = string> {
  private disposed = false;
  private readonly pending = new Map<
    string,
    {
      readonly entry: PendingTerminalCommand<E, T>;
      timer: ReturnType<typeof setTimeout> | null;
    }
  >();

  constructor(
    private readonly onWrite: (entry: PendingTerminalCommand<E, T>) => void,
    private readonly postAttachDelayMs = 0,
  ) {}

  private keyOf(environmentId: E, threadId: T, terminalId: string): string {
    return `${environmentId}:${threadId}:${terminalId}`;
  }

  schedule(entry: PendingTerminalCommand<E, T>): void {
    if (this.disposed) return;
    const key = this.keyOf(entry.environmentId, entry.threadId, entry.terminalId);
    const existing = this.pending.get(key);
    if (existing?.timer) {
      clearTimeout(existing.timer);
    }
    this.pending.set(key, { entry, timer: null });
  }

  /**
   * Called when the target PTY attach stream reaches `Success`.
   * Delivers immediately (or after `postAttachDelayMs` if configured), at most once.
   */
  notifyAttached(environmentId: E, threadId: T, terminalId: string): boolean {
    if (this.disposed) return false;
    const key = this.keyOf(environmentId, threadId, terminalId);
    const queued = this.pending.get(key);
    if (!queued || queued.timer !== null) return false;

    if (this.postAttachDelayMs <= 0) {
      this.pending.delete(key);
      this.onWrite(queued.entry);
      return true;
    }

    queued.timer = setTimeout(() => {
      if (this.disposed) return;
      const current = this.pending.get(key);
      if (!current || current !== queued) return;
      this.pending.delete(key);
      this.onWrite(current.entry);
    }, this.postAttachDelayMs);
    return true;
  }

  cancel(environmentId: E, threadId: T, terminalId: string): void {
    const key = this.keyOf(environmentId, threadId, terminalId);
    const queued = this.pending.get(key);
    if (!queued) return;
    if (queued.timer) clearTimeout(queued.timer);
    this.pending.delete(key);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const { timer } of this.pending.values()) {
      if (timer) clearTimeout(timer);
    }
    this.pending.clear();
  }

  get pendingCount(): number {
    return this.pending.size;
  }
}
