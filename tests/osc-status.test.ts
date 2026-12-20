import { describe, expect, test } from "bun:test";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { Atom, AtomRegistry } from "effect/reactivity";
import type net from "node:net";
import { createSocketRenderer } from "../src/daemon/virtualTty.ts";
import { SurfaceManager, type SurfaceRecord } from "../src/daemon/surfaceManager.ts";
import { NoneMuxProvider } from "../src/mux/providers/none.ts";
import type { T3ClientRuntime } from "../src/runtime/clientRuntime.ts";
import { createAppState } from "../src/state/appState.ts";
import {
  createOscTrackerState,
  deriveThreadOscStatus,
  formatThreadOscTitle,
  stepOscTrackerBatch,
} from "../src/state/oscStatus.ts";
import {
  buildThreadStatusContext,
  presentThreadForStatus,
  resolveThreadStatusBadge,
} from "../src/state/threadStatus.ts";
import { mountSurface } from "../src/ui/mountSurface.tsx";
import { UNICODE_ICONS } from "../src/ui/theme/icons.ts";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");
const NOW_ISO = "2026-12-20T12:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);

function makeThreadShell(
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  const id = overrides.id ?? ThreadId.make("thread-1");
  const createdAt = DateTime.makeUnsafe("2026-12-20T11:00:00.000Z");
  const visitedAt = DateTime.makeUnsafe("2026-12-20T11:30:00.000Z");
  const completedAt = DateTime.makeUnsafe("2026-12-20T11:45:00.000Z");
  return {
    createdBy: "user",
    creationSource: "web",
    id,
    projectId: ProjectId.make("proj-1"),
    title: "Fix auth",
    providerInstanceId: ProviderInstanceId.make("antigravity"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "gemini-4-neon",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    pullRequests: [],
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: id,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: RunId.make("run-1"),
    latestRunRequestedAt: createdAt,
    latestRunStartedAt: createdAt,
    latestRunCompletedAt: completedAt,
    activeRunId: null,
    activityRunStartedAt: null,
    activityRunStatus: null,
    blockedOnThreadWait: false,
    status: "completed",
    lastError: null,
    pendingRuntimeRequest: null,
    pendingGuestMessageCount: 0,
    latestVisibleMessage: null,
    latestUserMessageAt: createdAt,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 2,
    visibleItemCount: 2,
    createdAt,
    updatedAt: completedAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: visitedAt,
    deletedAt: null,
    ...overrides,
  };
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
    const registry = AtomRegistry.make();
    const projectId = ProjectId.make("proj-1");
    const runningId = ThreadId.make("thread-running-osc");
    const idleId = ThreadId.make("thread-idle-osc");

    const catalogAtom = Atom.make({
      entries: new Map([
        [ENV_LOCAL, { enabled: true, target: { label: "Local" }, unsupportedReason: undefined }],
      ]),
    });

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

    const snapshotsAtom = Atom.make(
      new Map([
        [
          ENV_LOCAL,
          {
            projects: [{ id: projectId, title: "t3pane", workspaceRoot: "/t3pane", scripts: [] }],
            threads: [runningThread, idleThread],
          },
        ],
      ]),
    );
    const snapshotStatusesAtom = Atom.make(new Map([[ENV_LOCAL, "live" as const]]));

    const stubRuntime = {
      discovered: null,
      hasAuth: false,
      registry,
      atoms: {
        catalog: { catalogValueAtom: catalogAtom },
        allShellSnapshotsAtom: snapshotsAtom,
        allShellSnapshotStatusesAtom: snapshotStatusesAtom,
        allServerConfigsAtom: Atom.make(new Map()),
        allConnectionStatesAtom: Atom.make(new Map()),
        server: { configValueAtom: () => Atom.make(null) },
        shell: { stateValueAtom: () => Atom.make(null) },
        threadDetails: {
          threadAtom: () => Atom.make(null),
          isolatedTimelineVisibleTurnItemsAtom: () => Atom.make([]),
          pendingRequestsAtom: () => Atom.make(null),
          queueWorkflowAtom: () => Atom.make(null),
          checkpointSummariesAtom: () => Atom.make([]),
        },
      },
      notifyWakeup() {},
      async dispose() {
        await registry.dispose();
      },
    } as unknown as T3ClientRuntime;

    const appState = createAppState();
    appState.selectThread(ENV_LOCAL, runningId, false);
    const mux = new NoneMuxProvider();
    const surfaceManager = new SurfaceManager({
      runtime: stubRuntime,
      appState,
      mux,
      socketPath: "/tmp/unused.sock",
      cliEntryPath: "/unused",
      mountFn: mountSurface,
      onQuit: async () => {},
    });

    const primaryWrites: string[] = [];
    const secondaryWrites: string[] = [];
    const fakeSocket = {
      destroyed: false,
      writable: true,
      write: () => true,
    } as unknown as net.Socket;

    const primaryTty = await createSocketRenderer(fakeSocket, {
      surfaceId: "thread-primary",
      cols: 60,
      rows: 20,
      pid: process.pid,
      env: {},
    });
    const secondaryTty = await createSocketRenderer(fakeSocket, {
      surfaceId: "thread-pinned",
      cols: 60,
      rows: 20,
      pid: process.pid,
      env: {},
    });

    const trackedPrimaryTty = {
      ...primaryTty,
      writeRaw(data: string | Buffer) {
        primaryWrites.push(typeof data === "string" ? data : data.toString("utf8"));
        primaryTty.writeRaw(data);
      },
    };
    const trackedSecondaryTty = {
      ...secondaryTty,
      writeRaw(data: string | Buffer) {
        secondaryWrites.push(typeof data === "string" ? data : data.toString("utf8"));
        secondaryTty.writeRaw(data);
      },
    };

    const primarySurface: SurfaceRecord = {
      id: "thread-primary",
      kind: "thread",
      primary: true,
      floating: false,
      params: {},
      paneId: null,
      socket: null,
      tty: trackedPrimaryTty,
      title: "Thread",
    };
    const secondaryPinnedSurface: SurfaceRecord = {
      id: "thread-pinned",
      kind: "thread",
      primary: false,
      floating: false,
      params: { environmentId: ENV_LOCAL, threadId: runningId },
      paneId: null,
      socket: null,
      tty: trackedSecondaryTty,
      title: "Pinned Thread",
    };

    try {
      await mountSurface(primaryTty.renderer, primarySurface, {
        runtime: stubRuntime,
        appState,
        mux,
        surfaceManager,
      });
      await mountSurface(secondaryTty.renderer, secondaryPinnedSurface, {
        runtime: stubRuntime,
        appState,
        mux,
        surfaceManager,
      });
      await Bun.sleep(100);

      expect(primaryWrites.some((w) => w.includes("⠋ Active build — t3pane"))).toBe(true);
      expect(secondaryWrites.some((w) => w.includes("⠋ Active build — t3pane"))).toBe(true);

      // Switch primary pane from running thread to idle thread: updates title, zero Turn completed
      appState.selectThread(ENV_LOCAL, idleId, false);
      await Bun.sleep(100);

      expect(primaryWrites.some((w) => w.includes("Idle notes — t3pane"))).toBe(true);
      expect(primaryWrites.some((w) => w.includes("Turn completed"))).toBe(false);
      expect(secondaryWrites.some((w) => w.includes("Turn completed"))).toBe(false);

      // Now the unselected background thread completes: primary pane notifies ONCE, secondary emits ZERO notifications
      const completedRunningThread = makeThreadShell({
        id: runningId,
        projectId,
        title: "Active build",
        status: "completed",
        activeRunId: null,
        activityRunStatus: null,
      });
      registry.set(
        snapshotsAtom,
        new Map([
          [
            ENV_LOCAL,
            {
              projects: [{ id: projectId, title: "t3pane", workspaceRoot: "/t3pane", scripts: [] }],
              threads: [completedRunningThread, idleThread],
            },
          ],
        ]),
      );
      await Bun.sleep(120);

      const primaryCompletionNotifs = primaryWrites.filter((w) =>
        w.includes("Turn completed: Active build"),
      );
      const secondaryCompletionNotifs = secondaryWrites.filter((w) =>
        w.includes("Turn completed"),
      );
      expect(primaryCompletionNotifs).toHaveLength(1);
      expect(secondaryCompletionNotifs).toHaveLength(0);
      // Secondary pinned pane still updated its own OSC 2 title to ✓
      expect(secondaryWrites.some((w) => w.includes("✓ Active build — t3pane"))).toBe(true);
    } finally {
      await primaryTty.destroy();
      await secondaryTty.destroy();
      await stubRuntime.dispose();
    }
  });
});
