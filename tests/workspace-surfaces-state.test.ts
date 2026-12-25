import { describe, expect, test } from "bun:test";
import { createAppState } from "../src/state/appState.ts";
import {
  deriveScheduledTaskStatusPresentation,
  formatScheduledTaskSchedule,
  parseScheduledTaskScheduleInput,
} from "../src/state/scheduledTasksSurface.ts";
import {
  formatIssueRowMeta,
  isSelectedFileStaleForCwd,
  resolveSelectedFilePathForCwd,
} from "../src/state/workspaceSurfaces.ts";
import { computeIssueDetailHeaderLayout } from "../src/ui/paneLayout.ts";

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
    expect(queued).toEqual({
      label: "queued",
      tone: "info",
      icon: "queued",
      blockedByPolicy: null,
    });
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
      formatScheduledTaskSchedule({
        type: "fixed_time",
        timeOfDay: "09:30",
        weekdays: [1, 2, 3, 4, 5],
      }),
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

describe("Files surface helpers", () => {
  test("preserves same-cwd file selection and rejects stale selection when cwd changes while unmounted", () => {
    const appState = createAppState();

    // Selecting a file records its cwd so remounting in the same cwd preserves it
    appState.setSelectedFilePath("src/app.ts", "/repo-a");
    expect(
      resolveSelectedFilePathForCwd(
        appState.selectedFilePath(),
        appState.selectedFileCwd(),
        "/repo-a",
      ),
    ).toBe("src/app.ts");

    // Switching workspace to /repo-b while FilesSurface is unmounted rejects the stale /repo-a path
    expect(
      resolveSelectedFilePathForCwd(
        appState.selectedFilePath(),
        appState.selectedFileCwd(),
        "/repo-b",
      ),
    ).toBeNull();

    // Clearing selectedFilePath also clears selectedFileCwd
    appState.setSelectedFilePath(null);
    expect(appState.selectedFilePath()).toBeNull();
    expect(appState.selectedFileCwd()).toBeNull();

    // No active cwd rejects any selection; legacy selection with null cwd resolves when cwd is set
    expect(resolveSelectedFilePathForCwd("src/app.ts", "/repo-a", null)).toBeNull();
    expect(resolveSelectedFilePathForCwd("src/app.ts", null, "/repo-a")).toBe("src/app.ts");
  });

  test("atomically updates selectedFilePath/selectedFileCwd and only clears genuinely stale selections", () => {
    const appState = createAppState();

    // Atomic update: switching from (/repo-a, a.ts) to (/repo-b, b.ts) updates both signals together
    appState.setSelectedFilePath("a.ts", "/repo-a");
    appState.setSelectedFilePath("b.ts", "/repo-b");
    expect(appState.selectedFilePath()).toBe("b.ts");
    expect(appState.selectedFileCwd()).toBe("/repo-b");

    // null -> /repo-b hydration preserves a fresh (b.ts, /repo-b) selection
    expect(isSelectedFileStaleForCwd("b.ts", "/repo-b", "/repo-b", null)).toBe(false);
    // Sibling pane propagation /repo-a -> /repo-b preserves a fresh (b.ts, /repo-b) selection
    expect(isSelectedFileStaleForCwd("b.ts", "/repo-b", "/repo-b", "/repo-a")).toBe(false);
    // Stale selection from /repo-a when moving to /repo-b IS cleared
    expect(isSelectedFileStaleForCwd("a.ts", "/repo-a", "/repo-b", "/repo-a")).toBe(true);
    // Moving to null cwd clears any selection
    expect(isSelectedFileStaleForCwd("b.ts", "/repo-b", null, "/repo-b")).toBe(true);
    // Legacy selection (selectedCwd === null) is preserved on initial null -> /repo-b hydration,
    // but cleared when switching /repo-a -> /repo-b
    expect(isSelectedFileStaleForCwd("a.ts", null, "/repo-b", null)).toBe(false);
    expect(isSelectedFileStaleForCwd("a.ts", null, "/repo-b", "/repo-a")).toBe(true);
    // No selection at all is never stale
    expect(isSelectedFileStaleForCwd(null, null, "/repo-b", "/repo-a")).toBe(false);
  });
});

describe("Issues surface helpers", () => {
  test("formats Issues list row metadata with repository scope alongside tracker and state", () => {
    expect(
      formatIssueRowMeta({
        scope: "org/repo",
        tracker: "github",
        state: { name: "open" },
      }),
    ).toBe("org/repo · github · open");

    expect(
      formatIssueRowMeta({
        scope: "  ",
        tracker: "linear",
        state: { name: "In Progress" },
      }),
    ).toBe("linear · In Progress");

    // Compacts long owner/repo scope while keeping repo name, tracker, and state visible
    const compact = formatIssueRowMeta(
      {
        scope: "spiritledsoftware/t3pane",
        tracker: "github",
        state: { name: "open" },
      },
      32,
    );
    expect(compact.length).toBeLessThanOrEqual(32);
    expect(compact).toContain("t3pane");
    expect(compact).toContain("github");
    expect(compact).toContain("open");

    // Prioritizes repo segment over org prefix when repo alone exceeds scopeBudget
    const longRepo = formatIssueRowMeta(
      {
        scope: "spiritledsoftware/t3code-cloud",
        tracker: "github",
        state: { name: "open" },
      },
      26,
    );
    expect(longRepo.length).toBeLessThanOrEqual(26);
    expect(longRepo).toContain("t3code-");
    expect(longRepo).not.toContain("spirit");
    expect(longRepo).toContain("github");
    expect(longRepo).toContain("open");

    // Tight list width (e.g. 100x30 Single-Pane listWidth - 4 = 21) retains distinct repo, tracker, and state
    const tightA = formatIssueRowMeta(
      {
        scope: "spiritledsoftware/t3pane",
        tracker: "linear",
        state: { name: "In Progress" },
      },
      21,
    );
    const tightB = formatIssueRowMeta(
      {
        scope: "spiritledsoftware/t3flare",
        tracker: "linear",
        state: { name: "In Progress" },
      },
      21,
    );
    expect(tightA.length).toBeLessThanOrEqual(21);
    expect(tightB.length).toBeLessThanOrEqual(21);
    expect(tightA).not.toBe(tightB);
    expect(tightA).toContain("t3pane");
    expect(tightB).toContain("t3fla");
    expect(tightA.split(" · ").length).toBe(3);
    expect(tightB.split(" · ").length).toBe(3);
  });

  test("reserves enough width in Issue detail header so o open never clips", () => {
    // Actions width: "t Thread" (8) + "c Comment" (9) + "o open" (6) + gaps (2*gap) + padding (2) + inter-group gap (1)
    for (const detailWidth of [30, 38, 45, 46, 54, 65, 90]) {
      const layout = computeIssueDetailHeaderLayout(detailWidth);
      if (layout.stacked) {
        expect(layout.titleMaxChars).toBeLessThanOrEqual(Math.max(12, detailWidth - 2));
      } else {
        const actionsWidth = 8 + 9 + 6 + layout.actionsGap * 2;
        const totalRowWidth = layout.titleMaxChars + actionsWidth + 3; // 2 padding + 1 gap
        expect(totalRowWidth).toBeLessThanOrEqual(detailWidth);
      }
    }
  });
});
