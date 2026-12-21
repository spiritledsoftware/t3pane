import { describe, expect, test } from "bun:test";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  EnvironmentId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import {
  buildSingleThreadProgramStatusReport,
  createOscTrackerState,
  createProgramStatusEmitterState,
  deriveThreadOscStatus,
  deriveThreadProgramStatus,
  formatThreadOscTitle,
  stepOscTrackerBatch,
  stepSingleThreadProgramStatus,
  stepWorkspaceProgramStatus,
} from "../src/state/oscStatus.ts";
import {
  buildThreadStatusContext,
  presentThreadForStatus,
  resolveThreadStatusBadge,
} from "../src/state/threadStatus.ts";
import { UNICODE_ICONS } from "../src/ui/theme/icons.ts";
import { createVirtualTtyHarness } from "./helpers/liveTuiHarness.ts";
import {
  createStubRuntime,
  makeProjectShell,
  makeShellSnapshot,
  makeThreadShell as makeSharedThreadShell,
} from "./helpers/mockRuntime.ts";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");
const NOW_ISO = "2026-12-20T12:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);

function makeThreadShell(
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  const createdAt = DateTime.makeUnsafe("2026-12-20T11:00:00.000Z");
  const visitedAt = DateTime.makeUnsafe("2026-12-20T11:30:00.000Z");
  const completedAt = DateTime.makeUnsafe("2026-12-20T11:45:00.000Z");
  return makeSharedThreadShell({
    title: "Fix auth",
    latestRunId: RunId.make("run-1"),
    latestRunRequestedAt: createdAt,
    latestRunStartedAt: createdAt,
    latestRunCompletedAt: completedAt,
    status: "completed",
    itemCount: 2,
    visibleItemCount: 2,
    createdAt,
    updatedAt: completedAt,
    lastVisitedAt: visitedAt,
    ...overrides,
  });
}

describe("deriveThreadOscStatus, formatThreadOscTitle & stepOscTrackerBatch", () => {
  test("does not fire a bogus Turn completed notification when switching from a running thread to an idle or already-done thread", () => {
    const runningThread = presentThreadForStatus(
      makeThreadShell({
        id: ThreadId.make("thread-running"),
        title: "Build pipeline",
        status: "running",
        activeRunId: RunId.make("run-live"),
        activityRunStatus: "running",
      }),
      { environmentId: ENV_LOCAL },
    );
    const idleThread = presentThreadForStatus(
      makeThreadShell({
        id: ThreadId.make("thread-idle"),
        title: "Docs cleanup",
        status: "completed",
        lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
      }),
      { environmentId: ENV_LOCAL },
    );
    const alreadyDoneThread = presentThreadForStatus(
      makeThreadShell({
        id: ThreadId.make("thread-done"),
        title: "Already finished",
        status: "completed",
      }),
      { environmentId: ENV_LOCAL },
    );

    let state = createOscTrackerState();

    // Baseline all threads
    const r1 = stepOscTrackerBatch({
      state,
      threads: [runningThread, idleThread, alreadyDoneThread],
      nowMs: NOW_MS,
    });
    state = r1.nextState;
    expect(r1.notifications).toEqual([]);
    expect(formatThreadOscTitle(runningThread, "Thread", NOW_MS)).toBe("⠋ Build pipeline — t3pane");
    expect(formatThreadOscTitle(idleThread, "Thread", NOW_MS)).toBe("Docs cleanup — t3pane");
    expect(formatThreadOscTitle(alreadyDoneThread, "Thread", NOW_MS)).toBe("✓ Already finished — t3pane");

    // Subsequent tick with same states: zero notifications
    const r2 = stepOscTrackerBatch({
      state,
      threads: [runningThread, idleThread, alreadyDoneThread],
      nowMs: NOW_MS,
    });
    expect(r2.notifications).toEqual([]);
  });

  test("preserves completion notification across Working -> Waiting -> Done and deduplicates snapshots", () => {
    const id = ThreadId.make("thread-subagents");
    const working = presentThreadForStatus(
      makeThreadShell({
        id,
        title: "Refactor tests",
        status: "running",
        activeRunId: RunId.make("run-1"),
        activityRunStatus: "running",
      }),
      { environmentId: ENV_LOCAL },
    );
    const waiting = presentThreadForStatus(
      makeThreadShell({
        id,
        title: "Refactor tests",
        status: "completed",
        activeRunId: null,
        pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
        runningSubagentCount: 1,
      }),
      { environmentId: ENV_LOCAL },
    );
    const done = presentThreadForStatus(
      makeThreadShell({
        id,
        title: "Refactor tests",
        status: "completed",
        activeRunId: null,
        pendingBackgroundTasks: [],
        runningSubagentCount: 0,
      }),
      { environmentId: ENV_LOCAL },
    );

    let state = createOscTrackerState();

    // Working
    const s1 = stepOscTrackerBatch({ state, threads: [working], nowMs: NOW_MS });
    state = s1.nextState;
    expect(formatThreadOscTitle(working, "Thread", NOW_MS)).toBe("⠋ Refactor tests — t3pane");
    expect(s1.notifications).toEqual([]);

    // Waiting (subagent still running): no ✓ title, no premature Turn completed
    const s2 = stepOscTrackerBatch({ state, threads: [waiting], nowMs: NOW_MS });
    state = s2.nextState;
    expect(formatThreadOscTitle(waiting, "Thread", NOW_MS)).toBe("Refactor tests — t3pane");
    expect(s2.notifications).toEqual([]);

    // Done (subagent cleared): shows ✓ title and fires Turn completed once
    const s3 = stepOscTrackerBatch({ state, threads: [done], nowMs: NOW_MS });
    state = s3.nextState;
    expect(formatThreadOscTitle(done, "Thread", NOW_MS)).toBe("✓ Refactor tests — t3pane");
    expect(s3.notifications).toEqual([
      { kind: "completed", message: "Turn completed: Refactor tests" },
    ]);

    // Repeated Done snapshot: deduplicated, no second notification
    const s4 = stepOscTrackerBatch({ state, threads: [done], nowMs: NOW_MS });
    state = s4.nextState;
    expect(s4.notifications).toEqual([]);

    // Subsequent run on the same thread notifies again once it completes
    const run2Working = presentThreadForStatus(
      makeThreadShell({
        id,
        title: "Refactor tests",
        latestRunId: RunId.make("run-2"),
        activeRunId: RunId.make("run-2"),
        status: "running",
        activityRunStatus: "running",
      }),
      { environmentId: ENV_LOCAL },
    );
    const run2Done = presentThreadForStatus(
      makeThreadShell({
        id,
        title: "Refactor tests",
        latestRunId: RunId.make("run-2"),
        activeRunId: null,
        status: "completed",
        latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:55:00.000Z"),
      }),
      { environmentId: ENV_LOCAL },
    );
    state = stepOscTrackerBatch({ state, threads: [run2Working], nowMs: NOW_MS }).nextState;
    const s5 = stepOscTrackerBatch({ state, threads: [run2Done], nowMs: NOW_MS });
    expect(s5.notifications).toEqual([
      { kind: "completed", message: "Turn completed: Refactor tests" },
    ]);
  });

  test("suppresses notifications on first sighting for pending approval/input, notifies back-to-back request IDs, and notifies completion once answered", () => {
    const id = ThreadId.make("thread-approvals");
    const approval1 = presentThreadForStatus(
      makeThreadShell({
        id,
        title: "Deploy prod",
        status: "running",
        activeRunId: RunId.make("run-1"),
        activityRunStatus: "running",
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-1"),
          kind: "command",
          blocking: true,
          createdAt: DateTime.makeUnsafe(NOW_ISO),
        },
      }),
      { environmentId: ENV_LOCAL },
    );
    const approval2 = presentThreadForStatus(
      makeThreadShell({
        id,
        title: "Deploy prod",
        status: "running",
        activeRunId: RunId.make("run-1"),
        activityRunStatus: "running",
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-2"),
          kind: "command",
          blocking: true,
          createdAt: DateTime.makeUnsafe(NOW_ISO),
        },
      }),
      { environmentId: ENV_LOCAL },
    );
    const done = presentThreadForStatus(
      makeThreadShell({
        id,
        title: "Deploy prod",
        status: "completed",
        activeRunId: null,
        pendingRuntimeRequest: null,
      }),
      { environmentId: ENV_LOCAL },
    );

    let state = createOscTrackerState();

    // First sighting of pending approval establishes baseline without notifying, while showing title
    const r1 = stepOscTrackerBatch({ state, threads: [approval1], nowMs: NOW_MS });
    state = r1.nextState;
    expect(formatThreadOscTitle(approval1, "Thread", NOW_MS)).toBe(
      "? Approval needed — Deploy prod · t3pane",
    );
    expect(r1.notifications).toEqual([]);

    // Same request ID on next tick: still no notification
    const r1Dup = stepOscTrackerBatch({ state, threads: [approval1], nowMs: NOW_MS });
    state = r1Dup.nextState;
    expect(r1Dup.notifications).toEqual([]);

    // Back-to-back approval with a NEW request ID notifies!
    const r2 = stepOscTrackerBatch({ state, threads: [approval2], nowMs: NOW_MS });
    state = r2.nextState;
    expect(r2.notifications).toEqual([
      { kind: "approval", message: "Approval needed: Deploy prod" },
    ]);

    // Answering the approval and completing notifies Turn completed (inProgress preserved from baseline)
    const r3 = stepOscTrackerBatch({ state, threads: [done], nowMs: NOW_MS });
    expect(r3.notifications).toEqual([
      { kind: "completed", message: "Turn completed: Deploy prod" },
    ]);
  });

  test("excludes auth_refresh and dynamic_tool_call (root and subagent) from Approval needed badges, titles, and notifications", () => {
    for (const kind of ["auth_refresh", "dynamic_tool_call"] as const) {
      const raw = makeThreadShell({
        title: "Background auth",
        status: "running",
        activeRunId: RunId.make("run-1"),
        activityRunStatus: "running",
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make(`req-${kind}`),
          kind,
          blocking: true,
          createdAt: DateTime.makeUnsafe(NOW_ISO),
        },
      });
      const thread = presentThreadForStatus(raw, { environmentId: ENV_LOCAL });

      expect(
        resolveThreadStatusBadge(raw, UNICODE_ICONS, { environmentId: ENV_LOCAL, nowMs: NOW_MS }).kind,
      ).toBe("working");

      const status = deriveThreadOscStatus(thread, NOW_MS);
      expect(status.approvalNeeded).toBe(false);
      expect(status.running).toBe(true);

      let state = createOscTrackerState();
      const idle = presentThreadForStatus(
        makeThreadShell({ title: "Background auth", status: "completed" }),
        { environmentId: ENV_LOCAL },
      );
      state = stepOscTrackerBatch({ state, threads: [idle], nowMs: NOW_MS }).nextState;
      const res = stepOscTrackerBatch({ state, threads: [thread], nowMs: NOW_MS });
      expect(formatThreadOscTitle(thread, "Thread", NOW_MS)).toBe("⠋ Background auth — t3pane");
      expect(res.notifications).toEqual([]);
    }

    // Subagent auth_refresh and dynamic_tool_call also do not roll up as approvals
    for (const childKind of ["auth_refresh", "dynamic_tool_call"] as const) {
      const parentId = ThreadId.make(`parent-${childKind}`);
      const childId = ThreadId.make(`child-${childKind}`);
      const parent = makeThreadShell({
        id: parentId,
        title: "Coordinator",
        status: "completed",
        pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent", childThreadId: childId }],
        runningSubagentCount: 1,
      });
      const child = makeThreadShell({
        id: childId,
        creationSource: "mcp",
        status: "running",
        activeRunId: RunId.make("run-child"),
        activityRunStatus: "running",
        lineage: {
          parentThreadId: parentId,
          relationshipToParent: "subagent",
          rootThreadId: parentId,
        },
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make(`req-child-${childKind}`),
          kind: childKind,
          blocking: true,
          createdAt: DateTime.makeUnsafe(NOW_ISO),
        },
      });
      const ctx = buildThreadStatusContext([
        { environmentId: ENV_LOCAL, thread: parent },
        { environmentId: ENV_LOCAL, thread: child },
      ]);
      const presentedParent = presentThreadForStatus(parent, {
        environmentId: ENV_LOCAL,
        context: ctx,
      });
      expect(deriveThreadOscStatus(presentedParent, NOW_MS).approvalNeeded).toBe(false);
      expect(formatThreadOscTitle(presentedParent, "Thread", NOW_MS)).toBe("Coordinator — t3pane");
      const res = stepOscTrackerBatch({
        state: createOscTrackerState(),
        threads: [presentedParent],
        nowMs: NOW_MS,
      });
      expect(res.notifications).toEqual([]);
    }
  });

  test("triggers Approval/Input needed titles and notifications for rolled-up subagent approval, rolled-up subagent user_input, and needsUserAction waits", () => {
    const parentId = ThreadId.make("parent-rollup");
    const childId = ThreadId.make("child-rollup");
    const baseParent = makeThreadShell({
      id: parentId,
      title: "Deploy service",
      status: "completed",
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent", childThreadId: childId }],
      runningSubagentCount: 1,
    });
    const childRunning = makeThreadShell({
      id: childId,
      creationSource: "mcp",
      status: "running",
      activeRunId: RunId.make("run-child"),
      activityRunStatus: "running",
      lineage: {
        parentThreadId: parentId,
        relationshipToParent: "subagent",
        rootThreadId: parentId,
      },
    });
    const childApproval = makeThreadShell({
      ...childRunning,
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-sub-approval"),
        kind: "command",
        blocking: true,
        createdAt: DateTime.makeUnsafe(NOW_ISO),
      },
    });
    const childUserInput = makeThreadShell({
      ...childRunning,
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-sub-input"),
        kind: "user_input",
        blocking: true,
        userOnly: true,
        createdAt: DateTime.makeUnsafe(NOW_ISO),
      },
    });

    // Baseline: parent waiting on running child (no pending request yet)
    const baselineCtx = buildThreadStatusContext([
      { environmentId: ENV_LOCAL, thread: baseParent },
      { environmentId: ENV_LOCAL, thread: childRunning },
    ]);
    let state = createOscTrackerState();
    state = stepOscTrackerBatch({
      state,
      threads: [presentThreadForStatus(baseParent, { environmentId: ENV_LOCAL, context: baselineCtx })],
      nowMs: NOW_MS,
    }).nextState;

    // Transition to rolled-up subagent approval
    const approvalCtx = buildThreadStatusContext([
      { environmentId: ENV_LOCAL, thread: baseParent },
      { environmentId: ENV_LOCAL, thread: childApproval },
    ]);
    const presentedApproval = presentThreadForStatus(baseParent, {
      environmentId: ENV_LOCAL,
      context: approvalCtx,
    });
    const r1 = stepOscTrackerBatch({ state, threads: [presentedApproval], nowMs: NOW_MS });
    state = r1.nextState;
    expect(formatThreadOscTitle(presentedApproval, "Thread", NOW_MS)).toBe(
      "? Approval needed — Deploy service · t3pane",
    );
    expect(r1.notifications).toEqual([
      { kind: "approval", message: "Approval needed: Deploy service" },
    ]);

    // Deduplicates repeated snapshots for the same pending approval
    const r1Dup = stepOscTrackerBatch({ state, threads: [presentedApproval], nowMs: NOW_MS });
    expect(r1Dup.notifications).toEqual([]);

    // Transition to rolled-up subagent user_input
    const inputCtx = buildThreadStatusContext([
      { environmentId: ENV_LOCAL, thread: baseParent },
      { environmentId: ENV_LOCAL, thread: childUserInput },
    ]);
    const presentedInput = presentThreadForStatus(baseParent, {
      environmentId: ENV_LOCAL,
      context: inputCtx,
    });
    const r2 = stepOscTrackerBatch({ state, threads: [presentedInput], nowMs: NOW_MS });
    state = r2.nextState;
    expect(formatThreadOscTitle(presentedInput, "Thread", NOW_MS)).toBe(
      "? Input needed — Deploy service · t3pane",
    );
    expect(r2.notifications).toEqual([
      { kind: "input", message: "Input needed: Deploy service" },
    ]);

    // needsUserAction background wait triggers Input needed on transition
    const oauthId = ThreadId.make("thread-user-action");
    const oauthRunning = presentThreadForStatus(
      makeThreadShell({
        id: oauthId,
        title: "Complete OAuth",
        status: "running",
        activeRunId: RunId.make("run-oauth"),
        activityRunStatus: "running",
      }),
      { environmentId: ENV_LOCAL },
    );
    const oauthAction = presentThreadForStatus(
      makeThreadShell({
        id: oauthId,
        title: "Complete OAuth",
        status: "completed",
        pendingBackgroundTasks: [
          { taskId: "oauth", kind: "command", awaited: true, needsUserAction: true },
        ],
      }),
      { environmentId: ENV_LOCAL },
    );
    state = stepOscTrackerBatch({ state, threads: [oauthRunning], nowMs: NOW_MS }).nextState;
    const r3 = stepOscTrackerBatch({ state, threads: [oauthAction], nowMs: NOW_MS });
    expect(formatThreadOscTitle(oauthAction, "Thread", NOW_MS)).toBe(
      "? Input needed — Complete OAuth · t3pane",
    );
    expect(r3.notifications).toEqual([
      { kind: "input", message: "Input needed: Complete OAuth" },
    ]);
  });

  test("suppresses unread checkmark titles and Turn completed notifications on unvisited, interrupted, cancelled, stop-requested, quiet, snoozed, and background-waiting threads", () => {
    const cases: Array<{
      readonly name: string;
      readonly overrides: Partial<OrchestrationV2ThreadShell>;
    }> = [
      { name: "unvisited", overrides: { status: "completed", lastVisitedAt: null } },
      { name: "interrupted", overrides: { status: "interrupted" } },
      { name: "cancelled", overrides: { status: "cancelled" } },
      { name: "stop-requested", overrides: { status: "completed", latestRunStopRequested: true } },
      { name: "quiet", overrides: { status: "completed", latestRunQuiet: true } },
      {
        name: "snoozed",
        overrides: {
          status: "completed",
          snoozedAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
          snoozedUntil: DateTime.makeUnsafe("2026-12-20T13:00:00.000Z"),
        },
      },
      {
        name: "background-waiting",
        overrides: {
          status: "completed",
          pendingBackgroundTasks: [{ taskId: "cmd-1", kind: "command", awaited: true }],
        },
      },
    ];

    for (const c of cases) {
      const id = ThreadId.make(`thread-${c.name}`);
      const running = presentThreadForStatus(
        makeThreadShell({
          id,
          title: `Task ${c.name}`,
          status: "running",
          activeRunId: RunId.make("run-1"),
          activityRunStatus: "running",
        }),
        { environmentId: ENV_LOCAL },
      );
      const settled = presentThreadForStatus(
        makeThreadShell({
          id,
          title: `Task ${c.name}`,
          activeRunId: null,
          ...c.overrides,
        }),
        { environmentId: ENV_LOCAL },
      );

      let state = createOscTrackerState();
      state = stepOscTrackerBatch({ state, threads: [running], nowMs: NOW_MS }).nextState;
      const res = stepOscTrackerBatch({ state, threads: [settled], nowMs: NOW_MS });
      const title = formatThreadOscTitle(settled, "Thread", NOW_MS);
      expect(title).toBe(`Task ${c.name} — t3pane`);
      expect(title.startsWith("✓")).toBe(false);
      expect(res.notifications).toEqual([]);
    }
  });

  test("records completedKey on silenced/snoozed states so re-entering and exiting waiting without a new run does not fire a spurious Turn completed", () => {
    const id = ThreadId.make("thread-snoozed-reenter");
    const snoozed = presentThreadForStatus(
      makeThreadShell({
        id,
        title: "Snoozed task",
        status: "completed",
        snoozedAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
        snoozedUntil: DateTime.makeUnsafe("2026-12-20T13:00:00.000Z"),
      }),
      { environmentId: ENV_LOCAL },
    );
    const waitingSameRun = presentThreadForStatus(
      makeThreadShell({
        id,
        title: "Snoozed task",
        status: "completed",
        pendingBackgroundTasks: [{ taskId: "bg-1", kind: "background_task" }],
      }),
      { environmentId: ENV_LOCAL },
    );
    const doneSameRun = presentThreadForStatus(
      makeThreadShell({
        id,
        title: "Snoozed task",
        status: "completed",
        pendingBackgroundTasks: [],
      }),
      { environmentId: ENV_LOCAL },
    );

    let state = createOscTrackerState();
    state = stepOscTrackerBatch({ state, threads: [snoozed], nowMs: NOW_MS }).nextState;
    state = stepOscTrackerBatch({ state, threads: [waitingSameRun], nowMs: NOW_MS }).nextState;
    const res = stepOscTrackerBatch({ state, threads: [doneSameRun], nowMs: NOW_MS });
    expect(res.notifications).toEqual([]);
  });

  test("pruneEnvironmentIds removes missing threads from live environments while retaining entries from non-live environments", () => {
    const localA = presentThreadForStatus(
      makeThreadShell({ id: ThreadId.make("local-a"), title: "Local A" }),
      { environmentId: ENV_LOCAL },
    );
    const localB = presentThreadForStatus(
      makeThreadShell({ id: ThreadId.make("local-b"), title: "Local B" }),
      { environmentId: ENV_LOCAL },
    );
    const remoteA = presentThreadForStatus(
      makeThreadShell({
        id: ThreadId.make("remote-a"),
        title: "Remote A",
        status: "running",
        activeRunId: RunId.make("run-r"),
        activityRunStatus: "running",
      }),
      { environmentId: ENV_REMOTE },
    );

    let state = createOscTrackerState();
    state = stepOscTrackerBatch({
      state,
      threads: [localA, localB, remoteA],
      nowMs: NOW_MS,
      pruneEnvironmentIds: new Set([ENV_LOCAL, ENV_REMOTE]),
    }).nextState;

    const keyLocalA = threadKey({ environmentId: ENV_LOCAL, threadId: localA.id });
    const keyLocalB = threadKey({ environmentId: ENV_LOCAL, threadId: localB.id });
    const keyRemoteA = threadKey({ environmentId: ENV_REMOTE, threadId: remoteA.id });
    expect(state.byThreadKey.has(keyLocalA)).toBe(true);
    expect(state.byThreadKey.has(keyLocalB)).toBe(true);
    expect(state.byThreadKey.has(keyRemoteA)).toBe(true);

    // localB disappears from live ENV_LOCAL, while ENV_REMOTE is non-live (excluded from pruneEnvironmentIds)
    state = stepOscTrackerBatch({
      state,
      threads: [localA],
      nowMs: NOW_MS,
      pruneEnvironmentIds: new Set([ENV_LOCAL]),
    }).nextState;

    expect(state.byThreadKey.has(keyLocalA)).toBe(true);
    expect(state.byThreadKey.has(keyLocalB)).toBe(false);
    expect(state.byThreadKey.has(keyRemoteA)).toBe(true);
  });

  test("stepOscTrackerBatch notifies immediately when an unselected background thread transitions Working -> Waiting -> Done and avoids duplicates on switch", () => {
    const fgId = ThreadId.make("thread-fg");
    const bgId = ThreadId.make("thread-bg");
    const fgIdle = presentThreadForStatus(
      makeThreadShell({
        id: fgId,
        title: "Foreground",
        status: "completed",
        lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
      }),
      { environmentId: ENV_LOCAL },
    );
    const bgWorking = presentThreadForStatus(
      makeThreadShell({
        id: bgId,
        title: "Background job",
        status: "running",
        activeRunId: RunId.make("run-bg"),
        activityRunStatus: "running",
      }),
      { environmentId: ENV_LOCAL },
    );
    const bgWaiting = presentThreadForStatus(
      makeThreadShell({
        id: bgId,
        title: "Background job",
        status: "completed",
        activeRunId: null,
        pendingBackgroundTasks: [{ taskId: "sub-bg", kind: "subagent" }],
        runningSubagentCount: 1,
      }),
      { environmentId: ENV_LOCAL },
    );
    const bgDone = presentThreadForStatus(
      makeThreadShell({
        id: bgId,
        title: "Background job",
        status: "completed",
        activeRunId: null,
        pendingBackgroundTasks: [],
        runningSubagentCount: 0,
      }),
      { environmentId: ENV_LOCAL },
    );

    let state = createOscTrackerState();
    const b1 = stepOscTrackerBatch({ state, threads: [fgIdle, bgWorking], nowMs: NOW_MS });
    state = b1.nextState;
    expect(b1.notifications).toEqual([]);

    const b2 = stepOscTrackerBatch({ state, threads: [fgIdle, bgWaiting], nowMs: NOW_MS });
    state = b2.nextState;
    expect(b2.notifications).toEqual([]);

    const b3 = stepOscTrackerBatch({ state, threads: [fgIdle, bgDone], nowMs: NOW_MS });
    state = b3.nextState;
    expect(b3.notifications).toEqual([
      { kind: "completed", message: "Turn completed: Background job" },
    ]);

    // Switching focus to bgDone afterward produces ✓ title and zero duplicate notifications
    expect(formatThreadOscTitle(bgDone, "Thread", NOW_MS)).toBe("✓ Background job — t3pane");
    const b4 = stepOscTrackerBatch({ state, threads: [fgIdle, bgDone], nowMs: NOW_MS });
    expect(b4.notifications).toEqual([]);
  });
});

describe("T3UiProvider OSC emission integration", () => {
  test("notifies once from primary pane across all listed threads, suppresses thread-switch false positives, and emits zero duplicate notifications on secondary/pinned panes", async () => {
    const projectId = ProjectId.make("proj-1");
    const runningId = ThreadId.make("thread-running-osc");
    const idleId = ThreadId.make("thread-idle-osc");

    const runningThread = makeThreadShell({
      id: runningId,
      projectId,
      title: "Active build",
      status: "running",
      activeRunId: RunId.make("run-active"),
      activityRunStatus: "running",
    });
    const idleThread = makeThreadShell({
      id: idleId,
      projectId,
      title: "Idle notes",
      status: "completed",
      lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
    });

    const project = makeProjectShell({ id: projectId, title: "t3pane", workspaceRoot: "/t3pane" });
    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          snapshot: makeShellSnapshot({ projects: [project], threads: [runningThread, idleThread] }),
          snapshotStatus: "live",
        },
      ],
    });

    const h = await createVirtualTtyHarness({
      runtime,
      configureAppState: (appState) => {
        appState.selectThread(ENV_LOCAL, runningId, false);
      },
    });

    try {
      const primary = await h.mountSurface({
        id: "thread-primary",
        kind: "thread",
        primary: true,
        cols: 60,
        rows: 20,
        title: "Thread",
      });
      const secondary = await h.mountSurface({
        id: "thread-pinned",
        kind: "thread",
        primary: false,
        cols: 60,
        rows: 20,
        params: { environmentId: ENV_LOCAL, threadId: runningId },
        title: "Pinned Thread",
      });

      await primary.waitFor(
        () =>
          primary.rawWrites.some((w) => w.includes("⠋ Active build — t3pane")) &&
          secondary.rawWrites.some((w) => w.includes("⠋ Active build — t3pane")),
        { description: "initial OSC 2 titles on both panes" },
      );

      // Switch primary pane from running thread to idle thread: updates title, zero Turn completed
      h.appState.selectThread(ENV_LOCAL, idleId, false);
      await primary.waitFor(
        () => primary.rawWrites.some((w) => w.includes("Idle notes — t3pane")),
        { description: "primary pane OSC 2 title to update to Idle notes" },
      );

      expect(primary.rawWrites.some((w) => w.includes("Turn completed"))).toBe(false);
      expect(secondary.rawWrites.some((w) => w.includes("Turn completed"))).toBe(false);

      // Now the unselected background thread completes: primary pane notifies ONCE, secondary emits ZERO notifications
      const completedRunningThread = makeThreadShell({
        id: runningId,
        projectId,
        title: "Active build",
        status: "completed",
        activeRunId: null,
        activityRunStatus: null,
      });
      runtime.stub.setSnapshot(
        ENV_LOCAL,
        makeShellSnapshot({ projects: [project], threads: [completedRunningThread, idleThread] }),
      );

      await primary.waitFor(
        () =>
          primary.rawWrites.some((w) => w.includes("Turn completed: Active build")) &&
          secondary.rawWrites.some((w) => w.includes("✓ Active build — t3pane")),
        { description: "completion OSC notification and secondary ✓ title" },
      );

      const primaryCompletionNotifs = primary.rawWrites.filter((w) =>
        w.includes("Turn completed: Active build"),
      );
      const secondaryCompletionNotifs = secondary.rawWrites.filter((w) =>
        w.includes("Turn completed"),
      );
      expect(primaryCompletionNotifs).toHaveLength(1);
      expect(secondaryCompletionNotifs).toHaveLength(0);
      // Secondary pinned pane still updated its own OSC 2 title to ✓
      expect(secondary.rawWrites.some((w) => w.includes("✓ Active build — t3pane"))).toBe(true);
    } finally {
      await h.cleanup();
    }
  });
});

function parseOsc7501(seq: string): Record<string, string> | null {
  if (!seq.startsWith("\x1b]7501;") || !seq.endsWith("\x1b\\")) return null;
  const body = seq.slice("\x1b]7501;".length, -"\x1b\\".length);
  const out: Record<string, string> = {};
  for (const pair of body.split(":")) {
    const eq = pair.indexOf("=");
    if (eq === -1) continue;
    const key = pair.slice(0, eq);
    const val = pair.slice(eq + 1);
    out[key] =
      key === "msg" || key === "title" ? Buffer.from(val, "base64").toString("utf8") : val;
  }
  return out;
}

describe("OSC 7501 Program Status Protocol state derivation and diffing", () => {
  test("maps all thread status kinds to OSC 7501 states and blocked kinds accurately", () => {
    const approval = presentThreadForStatus(
      makeThreadShell({
        title: "Deploy prod",
        status: "running",
        activeRunId: RunId.make("run-1"),
        activityRunStatus: "running",
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-approval"),
          kind: "command",
          blocking: true,
          createdAt: DateTime.makeUnsafe(NOW_ISO),
        },
      }),
      { environmentId: ENV_LOCAL },
    );
    expect(deriveThreadProgramStatus(approval, NOW_MS)).toMatchObject({
      state: "blocked",
      kind: "permission",
      detail: "Approval needed",
      rootMessage: "Approval needed: Deploy prod",
    });

    const question = presentThreadForStatus(
      makeThreadShell({
        title: "Pick region",
        status: "running",
        activeRunId: RunId.make("run-2"),
        activityRunStatus: "running",
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-q"),
          kind: "user_input",
          blocking: true,
          createdAt: DateTime.makeUnsafe(NOW_ISO),
        },
      }),
      { environmentId: ENV_LOCAL },
    );
    expect(deriveThreadProgramStatus(question, NOW_MS)).toMatchObject({
      state: "blocked",
      kind: "question",
      detail: "Input needed",
    });

    const secretAuth = presentThreadForStatus(
      makeThreadShell({
        title: "Sign in",
        status: "running",
        activeRunId: RunId.make("run-auth"),
        activityRunStatus: "running",
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-secret"),
          kind: "user_input",
          blocking: true,
          userOnly: true,
          createdAt: DateTime.makeUnsafe(NOW_ISO),
        },
      }),
      { environmentId: ENV_LOCAL },
    );
    expect(deriveThreadProgramStatus(secretAuth, NOW_MS)).toMatchObject({
      state: "blocked",
      kind: "auth",
      detail: "Auth needed",
    });

    const planReady = presentThreadForStatus(
      makeThreadShell({
        title: "Refactor auth",
        interactionMode: "plan",
        hasActionableProposedPlan: true,
        status: "completed",
      }),
      { environmentId: ENV_LOCAL },
    );
    expect(deriveThreadProgramStatus(planReady, NOW_MS)).toMatchObject({
      state: "blocked",
      kind: "permission",
      detail: "Plan ready for review",
    });

    const failed = presentThreadForStatus(
      makeThreadShell({
        title: "Migration",
        status: "failed",
        lastError: "Connection refused\nretrying failed",
      }),
      { environmentId: ENV_LOCAL },
    );
    expect(deriveThreadProgramStatus(failed, NOW_MS)).toMatchObject({
      state: "error",
      kind: null,
      detail: "Failed: Connection refused retrying failed",
    });

    const limited = presentThreadForStatus(
      makeThreadShell({
        title: "Big audit",
        status: "failed",
        lastErrorClass: "usage_limit",
      }),
      { environmentId: ENV_LOCAL },
    );
    expect(deriveThreadProgramStatus(limited, NOW_MS)).toMatchObject({
      state: "error",
      kind: null,
      detail: "Usage limit reached",
    });

    const waitingSubagents = presentThreadForStatus(
      makeThreadShell({
        title: "Coordinator",
        status: "completed",
        pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
        runningSubagentCount: 2,
      }),
      { environmentId: ENV_LOCAL },
    );
    expect(deriveThreadProgramStatus(waitingSubagents, NOW_MS)).toMatchObject({
      state: "working",
      kind: null,
      detail: "Waiting on 2 subagents",
      rootMessage: "Coordinator (2 subagents)",
    });

    const done = presentThreadForStatus(
      makeThreadShell({
        title: "Fix tests",
        status: "completed",
      }),
      { environmentId: ENV_LOCAL },
    );
    expect(deriveThreadProgramStatus(done, NOW_MS)).toMatchObject({
      state: "done",
      kind: null,
      detail: "Completed",
    });

    const stopRequested = presentThreadForStatus(
      makeThreadShell({
        title: "Cancelled job",
        status: "completed",
        latestRunStopRequested: true,
      }),
      { environmentId: ENV_LOCAL },
    );
    expect(deriveThreadProgramStatus(stopRequested, NOW_MS)).toMatchObject({
      state: "idle",
      kind: null,
    });

    expect(buildSingleThreadProgramStatusReport(null, NOW_MS)).toEqual({
      state: "idle",
      app: "t3pane",
    });
  });

  test("steps workspace root and child records across 0 -> 1 -> 2+ -> 1 -> 0 non-idle transitions with deduplication and clearing", () => {
    const idle = presentThreadForStatus(
      makeThreadShell({
        id: ThreadId.make("t-idle"),
        title: "Idle docs",
        status: "completed",
        lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
      }),
      { environmentId: ENV_LOCAL },
    );
    const workingA = presentThreadForStatus(
      makeThreadShell({
        id: ThreadId.make("t-work-a"),
        title: "Fix auth",
        status: "running",
        activeRunId: RunId.make("run-a"),
        activityRunStatus: "running",
      }),
      { environmentId: ENV_LOCAL },
    );
    const blockedB = presentThreadForStatus(
      makeThreadShell({
        id: ThreadId.make("t-block-b"),
        title: "Deploy prod",
        status: "running",
        activeRunId: RunId.make("run-b"),
        activityRunStatus: "running",
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-b"),
          kind: "command",
          blocking: true,
          createdAt: DateTime.makeUnsafe(NOW_ISO),
        },
      }),
      { environmentId: ENV_LOCAL },
    );
    const doneB = presentThreadForStatus(
      makeThreadShell({
        id: ThreadId.make("t-block-b"),
        title: "Deploy prod",
        status: "completed",
        activeRunId: null,
        pendingRuntimeRequest: null,
      }),
      { environmentId: ENV_LOCAL },
    );

    let state = createProgramStatusEmitterState();

    // 0 non-idle threads -> idle root only
    const s0 = stepWorkspaceProgramStatus({ state, threads: [idle], nowMs: NOW_MS });
    state = s0.nextState;
    expect(s0.sequences.map(parseOsc7501)).toEqual([{ state: "idle", app: "t3pane" }]);

    // Unchanged tick -> zero writes
    const s0Dup = stepWorkspaceProgramStatus({ state, threads: [idle], nowMs: NOW_MS });
    expect(s0Dup.sequences).toEqual([]);

    // 1 non-idle thread -> root reports it directly, zero children
    const s1 = stepWorkspaceProgramStatus({ state, threads: [idle, workingA], nowMs: NOW_MS });
    state = s1.nextState;
    expect(s1.sequences.map(parseOsc7501)).toEqual([
      { state: "working", app: "t3pane", msg: "Fix auth" },
    ]);

    // 2 non-idle threads (working + blocked) -> root rolls up blocked, emits both child records
    const s2 = stepWorkspaceProgramStatus({
      state,
      threads: [idle, workingA, blockedB],
      nowMs: NOW_MS,
    });
    state = s2.nextState;
    expect(s2.sequences.map(parseOsc7501)).toEqual([
      {
        state: "blocked",
        kind: "permission",
        app: "t3pane",
        msg: "Approval needed: Deploy prod (+1 more)",
      },
      {
        state: "blocked",
        kind: "permission",
        id: "env-local/t-block-b",
        title: "Deploy prod",
        msg: "Approval needed",
      },
      {
        state: "working",
        id: "env-local/t-work-a",
        title: "Fix auth",
        msg: "Working",
      },
    ]);

    // Deploy prod completes while Fix auth stays working -> root + only changed child re-emitted
    const s3 = stepWorkspaceProgramStatus({
      state,
      threads: [idle, workingA, doneB],
      nowMs: NOW_MS,
    });
    state = s3.nextState;
    expect(s3.sequences.map(parseOsc7501)).toEqual([
      { state: "working", app: "t3pane", msg: "Fix auth (+1 more)" },
      { state: "done", id: "env-local/t-block-b", title: "Deploy prod", msg: "Completed" },
    ]);

    // Back to 1 non-idle thread (doneB only) -> root updates to doneB and BOTH children are cleared
    const s4 = stepWorkspaceProgramStatus({ state, threads: [idle, doneB], nowMs: NOW_MS });
    state = s4.nextState;
    expect(s4.sequences.map(parseOsc7501)).toEqual([
      { state: "done", app: "t3pane", msg: "Completed: Deploy prod" },
      { state: "clear", id: "env-local/t-work-a" },
      { state: "clear", id: "env-local/t-block-b" },
    ]);

    // Back to 0 non-idle -> idle root
    const s5 = stepWorkspaceProgramStatus({ state, threads: [idle], nowMs: NOW_MS });
    expect(s5.sequences.map(parseOsc7501)).toEqual([{ state: "idle", app: "t3pane" }]);
  });

  test("tie-breaks workspace root toward activeThreadKey and enforces maxChildRecords cap", () => {
    const workA = presentThreadForStatus(
      makeThreadShell({
        id: ThreadId.make("t-a"),
        title: "Thread A",
        status: "running",
        activeRunId: RunId.make("run-a"),
        activityRunStatus: "running",
      }),
      { environmentId: ENV_LOCAL },
    );
    const workB = presentThreadForStatus(
      makeThreadShell({
        id: ThreadId.make("t-b"),
        title: "Thread B",
        status: "running",
        activeRunId: RunId.make("run-b"),
        activityRunStatus: "running",
      }),
      { environmentId: ENV_LOCAL },
    );
    const workC = presentThreadForStatus(
      makeThreadShell({
        id: ThreadId.make("t-c"),
        title: "Thread C",
        status: "running",
        activeRunId: RunId.make("run-c"),
        activityRunStatus: "running",
      }),
      { environmentId: ENV_LOCAL },
    );

    const step = stepWorkspaceProgramStatus({
      state: createProgramStatusEmitterState(),
      threads: [workA, workB, workC],
      activeThreadKey: threadKey({ environmentId: ENV_LOCAL, threadId: workB.id }),
      nowMs: NOW_MS,
      maxChildRecords: 2,
    });
    const parsed = step.sequences.map(parseOsc7501);
    expect(parsed[0]).toEqual({
      state: "working",
      app: "t3pane",
      msg: "Thread B (+2 more)",
    });
    expect(parsed.slice(1)).toEqual([
      { state: "working", id: "env-local/t-b", title: "Thread B", msg: "Working" },
      { state: "working", id: "env-local/t-a", title: "Thread A", msg: "Working" },
    ]);
  });

  test("stepSingleThreadProgramStatus emits only root record and deduplicates unchanged state", () => {
    const working = presentThreadForStatus(
      makeThreadShell({
        id: ThreadId.make("pinned-1"),
        title: "Pinned task",
        status: "running",
        activeRunId: RunId.make("run-p"),
        activityRunStatus: "running",
      }),
      { environmentId: ENV_LOCAL },
    );

    let state = createProgramStatusEmitterState();
    const r1 = stepSingleThreadProgramStatus({ state, thread: working, nowMs: NOW_MS });
    state = r1.nextState;
    expect(r1.sequences.map(parseOsc7501)).toEqual([
      { state: "working", app: "t3pane", msg: "Pinned task" },
    ]);
    const r2 = stepSingleThreadProgramStatus({ state, thread: working, nowMs: NOW_MS });
    expect(r2.sequences).toEqual([]);
  });
});

describe("T3UiProvider OSC 7501 Program Status emission & SurfaceManager teardown", () => {
  test("emits workspace status on primary pane, single-thread status on pinned pane, nothing on sidebar, and clears on detach", async () => {
    const projectId = ProjectId.make("proj-7501");
    const workingId = ThreadId.make("thread-work-7501");
    const idleId = ThreadId.make("thread-idle-7501");
    const blockedId = ThreadId.make("thread-block-7501");

    const workingThread = makeThreadShell({
      id: workingId,
      projectId,
      title: "Build pipeline",
      status: "running",
      activeRunId: RunId.make("run-work"),
      activityRunStatus: "running",
    });
    const idleThread = makeThreadShell({
      id: idleId,
      projectId,
      title: "Notes",
      status: "completed",
      lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
    });
    const project = makeProjectShell({ id: projectId, title: "t3pane", workspaceRoot: "/t3pane" });
    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          snapshot: makeShellSnapshot({ projects: [project], threads: [workingThread, idleThread] }),
          snapshotStatus: "live",
        },
      ],
    });

    const h = await createVirtualTtyHarness({
      runtime,
      configureAppState: (appState) => {
        appState.selectThread(ENV_LOCAL, idleId, false);
      },
    });

    try {
      const primary = await h.mountSurface({
        id: "main-thread",
        kind: "thread",
        primary: true,
        cols: 60,
        rows: 20,
        title: "Thread",
      });
      const pinned = await h.mountSurface({
        id: "pinned-thread",
        kind: "thread",
        primary: false,
        cols: 60,
        rows: 20,
        params: { environmentId: ENV_LOCAL, threadId: workingId },
        title: "Pinned",
      });
      const sidebar = await h.mountSurface({
        id: "sidebar",
        kind: "sidebar",
        primary: true,
        cols: 32,
        rows: 20,
        title: "Sidebar",
      });

      const osc7501Of = (writes: readonly string[]) =>
        writes.map(parseOsc7501).filter((p): p is Record<string, string> => p !== null);

      // Even though primary pane is focused on the idle thread, workspace status reports the running background thread
      await primary.waitFor(
        () =>
          osc7501Of(primary.rawWrites).some(
            (r) => r.state === "working" && r.app === "t3pane" && r.msg === "Build pipeline",
          ) &&
          osc7501Of(pinned.rawWrites).some(
            (r) => r.state === "working" && r.app === "t3pane" && r.msg === "Build pipeline",
          ),
        { description: "initial OSC 7501 working reports on primary and pinned panes" },
      );

      // Sidebar never emits OSC 7501
      expect(osc7501Of(sidebar.rawWrites)).toEqual([]);

      // Add a second non-idle thread (blocked on permission): primary rolls up blocked + emits both child records,
      // while pinned pane stays focused strictly on its own pinned working thread with zero child records.
      const blockedThread = makeThreadShell({
        id: blockedId,
        projectId,
        title: "Deploy prod",
        status: "running",
        activeRunId: RunId.make("run-block"),
        activityRunStatus: "running",
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-7501"),
          kind: "command",
          blocking: true,
          createdAt: DateTime.makeUnsafe(NOW_ISO),
        },
      });
      runtime.stub.setSnapshot(
        ENV_LOCAL,
        makeShellSnapshot({
          projects: [project],
          threads: [workingThread, idleThread, blockedThread],
        }),
      );

      await primary.waitFor(
        () =>
          osc7501Of(primary.rawWrites).some(
            (r) => r.state === "blocked" && r.kind === "permission" && !r.id,
          ) &&
          osc7501Of(primary.rawWrites).some(
            (r) => r.state === "blocked" && r.id === `env-local/${blockedId}`,
          ) &&
          osc7501Of(primary.rawWrites).some(
            (r) => r.state === "working" && r.id === `env-local/${workingId}`,
          ),
        { description: "primary pane multi-record OSC 7501 root + child updates" },
      );

      // Pinned pane never emits child records
      expect(osc7501Of(pinned.rawWrites).every((r) => !r.id)).toBe(true);
      expect(osc7501Of(sidebar.rawWrites)).toEqual([]);

      // Register surfaces on SurfaceManager and verify detachAll emits OSC 7501 state=clear on thread surfaces
      const managedPrimary = h.surfaceManager.registerSurface({
        id: "main-thread",
        kind: "thread",
        primary: true,
      });
      managedPrimary.tty = primary.tty;
      const managedSidebar = h.surfaceManager.registerSurface({
        id: "sidebar",
        kind: "sidebar",
        primary: true,
      });
      managedSidebar.tty = sidebar.tty;

      await h.surfaceManager.detachAll();

      expect(primary.rawWrites).toContain("\x1b]7501;state=clear\x1b\\");
      expect(sidebar.rawWrites).not.toContain("\x1b]7501;state=clear\x1b\\");
    } finally {
      await h.cleanup();
    }
  });
});
