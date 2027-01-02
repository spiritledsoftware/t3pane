export interface PendingTerminalCommand<E extends string = string, T extends string = string> {
  readonly environmentId: E;
  readonly threadId: T;
  readonly terminalId: string;
  readonly data: string;
}

/**
 * Tracks initial commands queued for newly spawned terminal tabs:
 * - Captures `environmentId` and `threadId` at spawn time so later thread switches cannot misroute input.
 * - Delivers immediately when the target PTY session attaches (cancelling the fallback timer) or on fallback timeout.
 * - Cancels all pending timers on tab close or surface unmount so timers never leak or execute post-unmount.
 */
export class PendingTerminalCommandQueue<E extends string = string, T extends string = string> {
  private disposed = false;
  private readonly pending = new Map<
    string,
    {
      readonly entry: PendingTerminalCommand<E, T>;
      readonly timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(
    private readonly onWrite: (entry: PendingTerminalCommand<E, T>) => void,
    private readonly fallbackDelayMs = 250,
  ) {}

  private keyOf(environmentId: E, threadId: T, terminalId: string): string {
    return `${environmentId}:${threadId}:${terminalId}`;
  }

  schedule(entry: PendingTerminalCommand<E, T>): void {
    if (this.disposed) return;
    const key = this.keyOf(entry.environmentId, entry.threadId, entry.terminalId);
    const existing = this.pending.get(key);
    if (existing) {
      clearTimeout(existing.timer);
      this.pending.delete(key);
    }
    const timer = setTimeout(() => {
      this.flush(entry.environmentId, entry.threadId, entry.terminalId);
    }, this.fallbackDelayMs);
    this.pending.set(key, { entry, timer });
  }

  flush(environmentId: E, threadId: T, terminalId: string): boolean {
    if (this.disposed) return false;
    const key = this.keyOf(environmentId, threadId, terminalId);
    const queued = this.pending.get(key);
    if (!queued) return false;
    clearTimeout(queued.timer);
    this.pending.delete(key);
    this.onWrite(queued.entry);
    return true;
  }

  cancel(environmentId: E, threadId: T, terminalId: string): void {
    const key = this.keyOf(environmentId, threadId, terminalId);
    const queued = this.pending.get(key);
    if (!queued) return;
    clearTimeout(queued.timer);
    this.pending.delete(key);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const { timer } of this.pending.values()) {
      clearTimeout(timer);
    }
    this.pending.clear();
  }

  get pendingCount(): number {
    return this.pending.size;
  }
}
