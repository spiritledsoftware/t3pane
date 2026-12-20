import { describe, expect, test } from "bun:test";
import {
  deriveScheduledTaskStatusPresentation,
  formatScheduledTaskSchedule,
  parseScheduledTaskScheduleInput,
} from "../src/state/scheduledTasksSurface.ts";
import { clampSelectionIndex } from "../src/state/secondarySurfaces.ts";
import {
  deriveFileRowVisualState,
  resolveFullThreadDiffTurnCount,
  resolveIssueIdentity,
  shouldResetSelectedFilePath,
} from "../src/state/workspaceSurfaces.ts";

describe("Scheduled Tasks state helpers", () => {
  test("displays blockedByPolicy state with warning tone and reason", () => {
    const blocked = deriveScheduledTaskStatusPresentation({
      blockedByPolicy: "Webhooks are disabled by organization policy",
      lastRunStatus: "succeeded",
      lastRunQueued: false,
      lastRunInProgress: false,
    });
    expect(blocked).toEqual({
      label: "blocked",
      tone: "warning",
      icon: "warning",
      blockedByPolicy: "Webhooks are disabled by organization policy",
    });

    const running = deriveScheduledTaskStatusPresentation({
      lastRunStatus: "succeeded",
      lastRunInProgress: true,
    });
    expect(running).toEqual({
      label: "running",
      tone: "info",
      icon: "running",
      blockedByPolicy: null,
    });

    const queued = deriveScheduledTaskStatusPresentation({
      lastRunStatus: "succeeded",
      lastRunQueued: true,
    });
    expect(queued.label).toBe("queued");
    expect(queued.blockedByPolicy).toBeNull();
  });

  test("formats sub-minute and non-whole-minute intervals in seconds instead of 0m/1m", () => {
    expect(formatScheduledTaskSchedule({ type: "interval", everyMs: 15_000 })).toBe("every 15s");
    expect(formatScheduledTaskSchedule({ type: "interval", everyMs: 30_000 })).toBe("every 30s");
    expect(formatScheduledTaskSchedule({ type: "interval", everyMs: 45_000 })).toBe("every 45s");
    expect(formatScheduledTaskSchedule({ type: "interval", everyMs: 90_000 })).toBe("every 90s");
    expect(formatScheduledTaskSchedule({ type: "interval", everyMs: 60_000 })).toBe("every 1m");
    expect(formatScheduledTaskSchedule({ type: "interval", everyMs: 900_000 })).toBe("every 15m");
    expect(formatScheduledTaskSchedule({ type: "interval", everyMs: 3_600_000 })).toBe("every 1h");
    expect(formatScheduledTaskSchedule({ type: "interval", everyMs: 7_200_000 })).toBe("every 2h");
    expect(formatScheduledTaskSchedule({ type: "fixed_time", timeOfDay: "09:30" })).toBe(
      "at 09:30 daily",
    );
    expect(
      formatScheduledTaskSchedule({ type: "fixed_time", timeOfDay: "09:30", weekdays: [1, 2, 3, 4, 5] }),
    ).toBe("at 09:30 (5d/wk)");
    expect(formatScheduledTaskSchedule({ type: "webhook", signature: null })).toBe(
      "webhook trigger",
    );
  });

  test("validates create-form schedule input and rejects invalid or sub-minute strings", () => {
    expect(parseScheduledTaskScheduleInput("15m")).toEqual({
      ok: true,
      schedule: { type: "interval", everyMs: 900_000 },
    });
    expect(parseScheduledTaskScheduleInput("2h")).toEqual({
      ok: true,
      schedule: { type: "interval", everyMs: 7_200_000 },
    });
    expect(parseScheduledTaskScheduleInput("120s")).toEqual({
      ok: true,
      schedule: { type: "interval", everyMs: 120_000 },
    });
    expect(parseScheduledTaskScheduleInput("9:05")).toEqual({
      ok: true,
      schedule: { type: "fixed_time", timeOfDay: "09:05" },
    });

    const invalidInputs = ["", "   ", "every day", "abc", "25:00", "12:60", "0m", "30s", "-5m"];
    for (const bad of invalidInputs) {
      const res = parseScheduledTaskScheduleInput(bad);
      expect(res.ok).toBe(false);
    }
  });
});

describe("Diffs surface helpers", () => {
  test("disables fullThreadDiff when checkpoints is empty or scope is not latest", () => {
    expect(resolveFullThreadDiffTurnCount("latest", [])).toBeNull();
    expect(resolveFullThreadDiffTurnCount("branch", [{ checkpointTurnCount: 3 }])).toBeNull();
    expect(resolveFullThreadDiffTurnCount("unstaged", [{ checkpointTurnCount: 3 }])).toBeNull();
    expect(
      resolveFullThreadDiffTurnCount("latest", [
        { checkpointTurnCount: 1 },
        { checkpointTurnCount: 4 },
      ]),
    ).toBe(4);
  });
});

describe("Files surface helpers", () => {
  test("distinguishes cursor highlight from active file highlight", () => {
    const cursorOnly = deriveFileRowVisualState(true, false);
    const activeOnly = deriveFileRowVisualState(false, true);
    const both = deriveFileRowVisualState(true, true);
    const neither = deriveFileRowVisualState(false, false);

    expect(cursorOnly).toEqual({
      kind: "cursor",
      showActiveRail: false,
      showCursorGlyph: true,
      backgroundRole: "sidebarRowHover",
      bold: false,
    });
    expect(activeOnly).toEqual({
      kind: "active",
      showActiveRail: true,
      showCursorGlyph: false,
      backgroundRole: "sidebarRowActive",
      bold: true,
    });
    expect(both).toEqual({
      kind: "active-and-cursor",
      showActiveRail: true,
      showCursorGlyph: true,
      backgroundRole: "sidebarRowActive",
      bold: true,
    });
    expect(neither).toEqual({
      kind: "none",
      showActiveRail: false,
      showCursorGlyph: false,
      backgroundRole: null,
      bold: false,
    });
  });

  test("resets selectedFilePath across cwd changes only when cwd actually changes", () => {
    expect(shouldResetSelectedFilePath(undefined, "/repo-a")).toBe(false);
    expect(shouldResetSelectedFilePath("/repo-a", "/repo-a")).toBe(false);
    expect(shouldResetSelectedFilePath("/repo-a", "/repo-b")).toBe(true);
    expect(shouldResetSelectedFilePath("/repo-a", null)).toBe(true);
    expect(shouldResetSelectedFilePath(null, "/repo-b")).toBe(true);
  });
});

describe("Issues surface helpers", () => {
  test("clamps selection index when filters narrow list and builds stable issue identities", () => {
    expect(clampSelectionIndex(5, 2)).toBe(1);
    expect(clampSelectionIndex(2, 0)).toBe(0);
    expect(clampSelectionIndex(-1, 4)).toBe(0);

    expect(resolveIssueIdentity(null)).toBeNull();
    expect(
      resolveIssueIdentity({
        projectId: "proj-1",
        tracker: "github",
        scope: "org/repo",
        key: "42",
      }),
    ).toBe("proj-1:github:org/repo:42");
  });
});
