import { describe, expect, test } from "bun:test";
import type { StyledText } from "@opentui/core";
import {
  DEFAULT_VT_RENDER_INTERVAL_MS,
  VtRenderScheduler,
} from "../src/ui/terminal/vtRenderScheduler.ts";
import { VtScreen, type VtRenderPalette } from "../src/ui/terminal/vtScreen.ts";

const PALETTE: VtRenderPalette = {
  defaultFg: "#cdd6f4",
  defaultBg: "#1e1e2e",
  cursorFg: "#1e1e2e",
  cursorBg: "#89b4fa",
  showCursor: true,
};

interface ScheduledTimer {
  readonly id: number;
  readonly fireAt: number;
  readonly callback: () => void;
  cancelled: boolean;
}

class FakeClock {
  nowMs = 0;
  private nextId = 1;
  private timers: ScheduledTimer[] = [];

  readonly now = (): number => this.nowMs;

  readonly setTimer = (callback: () => void, delayMs: number): ReturnType<typeof setTimeout> => {
    const id = this.nextId++;
    this.timers.push({
      id,
      fireAt: this.nowMs + Math.max(0, delayMs),
      callback,
      cancelled: false,
    });
    return id as unknown as ReturnType<typeof setTimeout>;
  };

  readonly clearTimer = (handle: ReturnType<typeof setTimeout>): void => {
    const id = handle as unknown as number;
    for (const timer of this.timers) {
      if (timer.id === id) {
        timer.cancelled = true;
      }
    }
  };

  get activeTimerCount(): number {
    return this.timers.filter((t) => !t.cancelled).length;
  }

  advanceTo(targetMs: number): void {
    while (true) {
      const next = this.timers
        .filter((t) => !t.cancelled && t.fireAt <= targetMs)
        .sort((a, b) => a.fireAt - b.fireAt || a.id - b.id)[0];
      if (!next) break;
      next.cancelled = true;
      this.nowMs = next.fireAt;
      next.callback();
    }
    this.nowMs = Math.max(this.nowMs, targetMs);
  }
}

function serializeStyledText(st: StyledText): string {
  return JSON.stringify(
    st.chunks.map((c) => ({
      text: c.text,
      fg: c.fg ? [c.fg.r, c.fg.g, c.fg.b, c.fg.a] : null,
      bg: c.bg ? [c.bg.r, c.bg.g, c.bg.b, c.bg.a] : null,
      attributes: c.attributes ?? 0,
    })),
  );
}

function buildBurstChunks(count: number): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < count; i++) {
    const color = 31 + (i % 6);
    chunks.push(
      `\x1b[1;${color}m[${String(i).padStart(3, "0")}]\x1b[0m ` +
        `output-line-${i} \x1b[38;5;${(i * 7) % 256}mpayload-${"x".repeat(40)}\x1b[0m\r\n`,
    );
  }
  return chunks;
}

describe("VtRenderScheduler", () => {
  test("renders an idle single output event immediately with 0ms wait", async () => {
    const clock = new FakeClock();
    const vt = new VtScreen(120, 40, 1000);
    const renderTimes: number[] = [];
    let latestScreen: StyledText | null = null;

    const scheduler = new VtRenderScheduler(
      () => {
        renderTimes.push(clock.nowMs);
        latestScreen = vt.renderToStyledText(PALETTE);
      },
      {
        intervalMs: DEFAULT_VT_RENDER_INTERVAL_MS,
        now: clock.now,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
      },
    );

    try {
      await vt.writeAsync("hello world");
      scheduler.schedule();

      expect(renderTimes).toEqual([0]);
      expect(scheduler.hasPending).toBe(false);
      expect(clock.activeTimerCount).toBe(0);
      expect(latestScreen).not.toBeNull();
      expect(latestScreen!.chunks.map((c) => c.text).join("")).toContain("hello world");

      // After being idle past the 16ms window, the next event also renders immediately
      clock.advanceTo(50);
      await vt.writeAsync("!");
      scheduler.schedule();

      expect(renderTimes).toEqual([0, 50]);
      expect(clock.activeTimerCount).toBe(0);
    } finally {
      scheduler.dispose();
      vt.dispose();
    }
  });

  test("coalesces 100 output events at 10ms spacing on 120x40 grid from 100 to <=64 renders with byte-identical output", async () => {
    const eventCount = 100;
    const spacingMs = 10;
    const chunks = buildBurstChunks(eventCount);

    // BEFORE: unthrottled renderToStyledText on every VT write completion
    const vtBefore = new VtScreen(120, 40, 1000);
    let beforeRenders = 0;
    let beforeFinal: StyledText | null = null;

    // AFTER: leading+trailing 16ms scheduler
    const clock = new FakeClock();
    const vtAfter = new VtScreen(120, 40, 1000);
    let afterRenders = 0;
    let afterFinal: StyledText | null = null;

    const scheduler = new VtRenderScheduler(
      () => {
        afterRenders++;
        afterFinal = vtAfter.renderToStyledText(PALETTE);
      },
      {
        intervalMs: DEFAULT_VT_RENDER_INTERVAL_MS,
        now: clock.now,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
      },
    );

    try {
      for (let i = 0; i < eventCount; i++) {
        clock.advanceTo(i * spacingMs);
        const chunk = chunks[i]!;

        await vtBefore.writeAsync(chunk);
        beforeRenders++;
        beforeFinal = vtBefore.renderToStyledText(PALETTE);

        await vtAfter.writeAsync(chunk);
        scheduler.schedule();
      }

      // Advance past the final trailing 16ms tick
      clock.advanceTo(eventCount * spacingMs + DEFAULT_VT_RENDER_INTERVAL_MS);

      expect(beforeRenders).toBe(100);
      expect(afterRenders).toBeLessThanOrEqual(64);
      expect(afterRenders).toBeGreaterThan(0);
      expect(beforeFinal).not.toBeNull();
      expect(afterFinal).not.toBeNull();
      expect(serializeStyledText(afterFinal!)).toBe(serializeStyledText(beforeFinal!));
      expect(vtAfter.getPlainLines()).toEqual(vtBefore.getPlainLines());
    } finally {
      scheduler.dispose();
      vtBefore.dispose();
      vtAfter.dispose();
    }
  });

  test("flushes pending trailing render immediately on resize or reset without duplicate trailing tick", async () => {
    const clock = new FakeClock();
    const vt = new VtScreen(120, 40, 1000);
    const renderTimes: number[] = [];
    let latestScreen: StyledText | null = null;

    const scheduler = new VtRenderScheduler(
      () => {
        renderTimes.push(clock.nowMs);
        latestScreen = vt.renderToStyledText(PALETTE);
      },
      {
        intervalMs: DEFAULT_VT_RENDER_INTERVAL_MS,
        now: clock.now,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
      },
    );

    try {
      // First chunk renders immediately at t=0
      await vt.writeAsync("line-1\r\n");
      scheduler.schedule();
      expect(renderTimes).toEqual([0]);

      // Second chunk at t=5 queues a trailing tick for t=16
      clock.advanceTo(5);
      await vt.writeAsync("line-2\r\n");
      scheduler.schedule();
      expect(renderTimes).toEqual([0]);
      expect(scheduler.hasPending).toBe(true);
      expect(clock.activeTimerCount).toBe(1);

      // Resize at t=8 flushes immediately and cancels the pending t=16 timer
      clock.advanceTo(8);
      vt.resize(80, 24);
      scheduler.flush();
      expect(renderTimes).toEqual([0, 8]);
      expect(scheduler.hasPending).toBe(false);
      expect(clock.activeTimerCount).toBe(0);
      expect(latestScreen!.chunks.map((c) => c.text).join("")).toContain("line-2");

      // Passing t=16 must not trigger a duplicate trailing render
      clock.advanceTo(20);
      expect(renderTimes).toEqual([0, 8]);

      // Reset during a burst also flushes immediately
      clock.advanceTo(24);
      await vt.writeAsync("before-reset\r\n");
      scheduler.schedule();
      expect(renderTimes).toEqual([0, 8, 24]);

      clock.advanceTo(30);
      await vt.writeAsync("burst-before-reset\r\n");
      scheduler.schedule();
      expect(scheduler.hasPending).toBe(true);

      clock.advanceTo(32);
      vt.reset();
      scheduler.flush();
      expect(renderTimes).toEqual([0, 8, 24, 32]);
      expect(scheduler.hasPending).toBe(false);
      expect(clock.activeTimerCount).toBe(0);
      expect(vt.getPlainLines().every((line) => line === "")).toBe(true);
    } finally {
      scheduler.dispose();
      vt.dispose();
    }
  });

  test("cancels pending timer and performs no state updates after dispose", () => {
    const clock = new FakeClock();
    let renders = 0;

    const scheduler = new VtRenderScheduler(
      () => {
        renders++;
      },
      {
        intervalMs: DEFAULT_VT_RENDER_INTERVAL_MS,
        now: clock.now,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
      },
    );

    scheduler.schedule();
    expect(renders).toBe(1);

    clock.advanceTo(5);
    scheduler.schedule();
    expect(scheduler.hasPending).toBe(true);
    expect(clock.activeTimerCount).toBe(1);

    scheduler.dispose();
    expect(scheduler.isDisposed).toBe(true);
    expect(scheduler.hasPending).toBe(false);
    expect(clock.activeTimerCount).toBe(0);

    // Advancing past the original timer and calling schedule/flush must do nothing
    clock.advanceTo(100);
    scheduler.schedule();
    scheduler.flush();
    expect(renders).toBe(1);
  });
});
