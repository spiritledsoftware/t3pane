import { describe, expect, test } from "bun:test";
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
  stepOscTracker,
} from "../src/state/oscStatus.ts";
import {
  buildThreadStatusContext,
  presentThreadForStatus,
} from "../src/state/threadStatus.ts";
import { mountSurface } from "../src/ui/mountSurface.tsx";

const ENV_LOCAL = EnvironmentId.make("env-local");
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

describe("deriveThreadOscStatus & stepOscTracker", () => {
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

    // Observe running thread A
    const r1 = stepOscTracker({
      state,
      thread: runningThread,
      fallbackTitle: "Thread",
      nowMs: NOW_MS,
    });
    state = r1.nextState;
    expect(r1.title).toBe("⠋ Build pipeline — t3pane");
    expect(r1.notification).toBeNull();

    // Switch to idle thread B: must NOT fire Turn completed
    const r2 = stepOscTracker({
      state,
      thread: idleThread,
      fallbackTitle: "Thread",
      nowMs: NOW_MS,
    });
    state = r2.nextState;
    expect(r2.title).toBe("Docs cleanup — t3pane");
    expect(r2.notification).toBeNull();

    // Switch to already-done thread C: shows ✓ title, must NOT fire Turn completed
    const r3 = stepOscTracker({
      state,
      thread: alreadyDoneThread,
      fallbackTitle: "Thread",
      nowMs: NOW_MS,
    });
    state = r3.nextState;
    expect(r3.title).toBe("✓ Already finished — t3pane");
    expect(r3.notification).toBeNull();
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
    const s1 = stepOscTracker({ state, thread: working, fallbackTitle: "Thread", nowMs: NOW_MS });
    state = s1.nextState;
    expect(s1.title).toBe("⠋ Refactor tests — t3pane");
    expect(s1.notification).toBeNull();

    // Waiting (subagent still running): no ✓ title, no premature Turn completed
    const s2 = stepOscTracker({ state, thread: waiting, fallbackTitle: "Thread", nowMs: NOW_MS });
    state = s2.nextState;
    expect(s2.title).toBe("Refactor tests — t3pane");
    expect(s2.notification).toBeNull();

    // Done (subagent cleared): shows ✓ title and fires Turn completed once
    const s3 = stepOscTracker({ state, thread: done, fallbackTitle: "Thread", nowMs: NOW_MS });
    state = s3.nextState;
    expect(s3.title).toBe("✓ Refactor tests — t3pane");
    expect(s3.notification).toEqual({
      kind: "completed",
      message: "Turn completed: Refactor tests",
    });

    // Repeated Done snapshot: deduplicated, no second notification
    const s4 = stepOscTracker({ state, thread: done, fallbackTitle: "Thread", nowMs: NOW_MS });
    state = s4.nextState;
    expect(s4.notification).toBeNull();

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
    state = stepOscTracker({ state, thread: run2Working, fallbackTitle: "Thread", nowMs: NOW_MS }).nextState;
    const s5 = stepOscTracker({ state, thread: run2Done, fallbackTitle: "Thread", nowMs: NOW_MS });
    expect(s5.notification).toEqual({
      kind: "completed",
      message: "Turn completed: Refactor tests",
    });
  });

  test("excludes auth_refresh and dynamic_tool_call from Approval needed titles and notifications", () => {
    for (const kind of ["auth_refresh", "dynamic_tool_call"] as const) {
      const thread = presentThreadForStatus(
        makeThreadShell({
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
        }),
        { environmentId: ENV_LOCAL },
      );

      const status = deriveThreadOscStatus(thread, NOW_MS);
      expect(status.approvalNeeded).toBe(false);
      expect(status.running).toBe(true);

      const res = stepOscTracker({
        state: createOscTrackerState(),
        thread,
        fallbackTitle: "Thread",
        nowMs: NOW_MS,
      });
      expect(res.title).toBe("⠋ Background auth — t3pane");
      expect(res.notification).toBeNull();
    }

    // Subagent dynamic_tool_call also does not roll up as an approval
    const parentId = ThreadId.make("parent-dtc");
    const childId = ThreadId.make("child-dtc");
    const parent = makeThreadShell({
      id: parentId,
      title: "Coordinator",
      status: "completed",
      pendingBackgroundTasks: [{ taskId: "sub-dtc", kind: "subagent", childThreadId: childId }],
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
        id: RuntimeRequestId.make("req-child-dtc"),
        kind: "dynamic_tool_call",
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
    const res = stepOscTracker({
      state: createOscTrackerState(),
      thread: presentedParent,
      fallbackTitle: "Thread",
      nowMs: NOW_MS,
    });
    expect(res.status?.approvalNeeded).toBe(false);
    expect(res.title).toBe("Coordinator — t3pane");
    expect(res.notification).toBeNull();
  });

  test("triggers Approval/Input needed titles and notifications for rolled-up subagent requests and needsUserAction waits", () => {
    const parentId = ThreadId.make("parent-rollup");
    const childId = ThreadId.make("child-rollup");
    const parent = makeThreadShell({
      id: parentId,
      title: "Deploy service",
      status: "completed",
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent", childThreadId: childId }],
      runningSubagentCount: 1,
    });
    const childApproval = makeThreadShell({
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
        id: RuntimeRequestId.make("req-sub-approval"),
        kind: "command",
        blocking: true,
        createdAt: DateTime.makeUnsafe(NOW_ISO),
      },
    });

    const approvalCtx = buildThreadStatusContext([
      { environmentId: ENV_LOCAL, thread: parent },
      { environmentId: ENV_LOCAL, thread: childApproval },
    ]);
    const presentedApproval = presentThreadForStatus(parent, {
      environmentId: ENV_LOCAL,
      context: approvalCtx,
    });

    let state = createOscTrackerState();
    const r1 = stepOscTracker({
      state,
      thread: presentedApproval,
      fallbackTitle: "Thread",
      nowMs: NOW_MS,
    });
    state = r1.nextState;
    expect(r1.title).toBe("? Approval needed — Deploy service · t3pane");
    expect(r1.notification).toEqual({
      kind: "approval",
      message: "Approval needed: Deploy service",
    });

    // Deduplicates repeated snapshots for the same pending approval
    const r2 = stepOscTracker({
      state,
      thread: presentedApproval,
      fallbackTitle: "Thread",
      nowMs: NOW_MS,
    });
    expect(r2.notification).toBeNull();

    // needsUserAction background wait triggers Input needed
    const userActionThread = presentThreadForStatus(
      makeThreadShell({
        id: ThreadId.make("thread-user-action"),
        title: "Complete OAuth",
        status: "completed",
        pendingBackgroundTasks: [
          { taskId: "oauth", kind: "command", awaited: true, needsUserAction: true },
        ],
      }),
      { environmentId: ENV_LOCAL },
    );
    const r3 = stepOscTracker({
      state,
      thread: userActionThread,
      fallbackTitle: "Thread",
      nowMs: NOW_MS,
    });
    expect(r3.title).toBe("? Input needed — Complete OAuth · t3pane");
    expect(r3.notification).toEqual({
      kind: "input",
      message: "Input needed: Complete OAuth",
    });
  });

  test("suppresses unread checkmark titles and Turn completed notifications on unvisited, interrupted, cancelled, quiet, snoozed, and background-waiting threads", () => {
    const cases: Array<{
      readonly name: string;
      readonly overrides: Partial<OrchestrationV2ThreadShell>;
    }> = [
      { name: "unvisited", overrides: { status: "completed", lastVisitedAt: null } },
      { name: "interrupted", overrides: { status: "interrupted" } },
      { name: "cancelled", overrides: { status: "cancelled" } },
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
      state = stepOscTracker({ state, thread: running, fallbackTitle: "Thread", nowMs: NOW_MS }).nextState;
      const res = stepOscTracker({ state, thread: settled, fallbackTitle: "Thread", nowMs: NOW_MS });
      expect(res.title).toBe(`Task ${c.name} — t3pane`);
      expect(res.title.startsWith("✓")).toBe(false);
      expect(res.notification).toBeNull();
    }
  });
});

describe("T3UiProvider OSC emission integration", () => {
  test("tracks OSC notifications per thread on thread switch and does not double-fire on secondary panes", async () => {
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

    const stubRuntime = {
      discovered: null,
      hasAuth: false,
      registry,
      atoms: {
        catalog: { catalogValueAtom: catalogAtom },
        allShellSnapshotsAtom: snapshotsAtom,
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

    const rawWrites: string[] = [];
    const fakeSocket = {
      destroyed: false,
      writable: true,
      write: () => true,
    } as unknown as net.Socket;
    const tty = await createSocketRenderer(fakeSocket, {
      surfaceId: "thread",
      cols: 60,
      rows: 20,
      pid: process.pid,
      env: {},
    });
    const trackedTty = {
      ...tty,
      writeRaw(data: string | Buffer) {
        rawWrites.push(typeof data === "string" ? data : data.toString("utf8"));
        tty.writeRaw(data);
      },
    };

    const surface: SurfaceRecord = {
      id: "thread",
      kind: "thread",
      primary: true,
      floating: false,
      params: {},
      paneId: null,
      socket: null,
      tty: trackedTty,
      title: "Thread",
    };

    try {
      await mountSurface(tty.renderer, surface, {
        runtime: stubRuntime,
        appState,
        mux,
        surfaceManager,
      });
      await Bun.sleep(100);

      expect(rawWrites.some((w) => w.includes("⠋ Active build — t3pane"))).toBe(true);

      // Switch from running thread to idle thread: must update title without firing Turn completed
      appState.selectThread(ENV_LOCAL, idleId, false);
      await Bun.sleep(100);

      expect(rawWrites.some((w) => w.includes("Idle notes — t3pane"))).toBe(true);
      expect(rawWrites.some((w) => w.includes("Turn completed"))).toBe(false);
    } finally {
      await tty.destroy();
      await stubRuntime.dispose();
    }
  });
});
