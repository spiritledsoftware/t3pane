import { describe, expect, test } from "bun:test";
import type { VisitThreadInput } from "@t3tools/client-runtime/operations";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
  type ServerConfig,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import type net from "node:net";
import { createSocketRenderer } from "../src/daemon/virtualTty.ts";
import { SurfaceManager, type SurfaceRecord } from "../src/daemon/surfaceManager.ts";
import { NoneMuxProvider } from "../src/mux/providers/none.ts";
import type { T3ClientRuntime } from "../src/runtime/clientRuntime.ts";
import { createAppState } from "../src/state/appState.ts";
import {
  buildThreadStatusContext,
  presentThreadForStatus,
} from "../src/state/threadStatus.ts";
import {
  createTuiThreadVisitTracker,
  resolveToggleReadAction,
  toVisitedThreadShell,
  type TuiThreadVisitRuntimeLike,
} from "../src/state/threadVisits.ts";
import { mountSurface } from "../src/ui/mountSurface.tsx";
import { getIcons } from "../src/ui/theme/icons.ts";
import type { KeyEvent } from "@opentui/core";
import { createComponent } from "solid-js";
import { render } from "@opentui/solid";
import { T3UiProvider, useT3Ui, type T3UiContextValue } from "../src/ui/context.tsx";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");

function makeThreadShell(
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  const id = overrides.id ?? ThreadId.make("thread-1");
  const createdAt = DateTime.makeUnsafe("2026-12-20T11:00:00.000Z");
  const updatedAt = DateTime.makeUnsafe("2026-12-20T11:30:00.000Z");
  return {
    createdBy: "user",
    creationSource: "web",
    id,
    projectId: ProjectId.make("proj-1"),
    title: "Visit tracking test",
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
    latestRunCompletedAt: null,
    activeRunId: null,
    activityRunStartedAt: null,
    activityRunStatus: null,
    blockedOnThreadWait: false,
    status: "idle",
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
    updatedAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:15:00.000Z"),
    deletedAt: null,
    ...overrides,
  };
}

function makeSnapshot(threads: ReadonlyArray<OrchestrationV2ThreadShell>): OrchestrationV2ShellSnapshot {
  return {
    projects: [],
    threads,
  } as unknown as OrchestrationV2ShellSnapshot;
}

function setupTracker(initialThreads: ReadonlyArray<OrchestrationV2ThreadShell>, nowMs: number) {
  const registry = AtomRegistry.make();
  const snapshotsAtom = Atom.make<ReadonlyMap<EnvironmentId, OrchestrationV2ShellSnapshot>>(
    new Map([[ENV_LOCAL, makeSnapshot(initialThreads)]]),
  );
  const sessionGenerationAtom = Atom.make(1);
  const visits: Array<{ readonly environmentId: EnvironmentId; readonly input: VisitThreadInput }> =
    [];

  const runtime: TuiThreadVisitRuntimeLike = {
    atoms: {
      allShellSnapshotsAtom: snapshotsAtom,
      catalog: {
        sessionGenerationAtom: () => sessionGenerationAtom,
      },
      threadCommands: {
        visit: {
          label: "test:thread:visit",
          run: (_reg, value) =>
            Effect.sync(() => {
              visits.push(value);
            }),
        },
      },
    },
  };

  let currentNowMs = nowMs;
  const tracker = createTuiThreadVisitTracker(runtime, { now: () => currentNowMs });
  if (!tracker) throw new Error("Expected tracker to be created");

  return {
    registry,
    visits,
    tracker,
    setNow: (nextMs: number) => {
      currentNowMs = nextMs;
    },
    setThreads: (threads: ReadonlyArray<OrchestrationV2ThreadShell>) => {
      registry.set(snapshotsAtom, new Map([[ENV_LOCAL, makeSnapshot(threads)]]));
    },
  };
}

describe("resolveToggleReadAction", () => {
  test("marks unread completed threads read with server max(completedAt, updatedAt)", () => {
    const completedNewer = makeThreadShell({
      status: "completed",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
      updatedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:30:00.000Z"),
    });
    expect(resolveToggleReadAction(presentThreadForStatus(completedNewer, { environmentId: ENV_LOCAL }))).toEqual({
      kind: "mark-read",
      visitedAt: "2026-12-20T11:50:00.000Z",
    });

    const updatedNewer = makeThreadShell({
      status: "completed",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
      updatedAt: DateTime.makeUnsafe("2026-12-20T11:52:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:30:00.000Z"),
    });
    expect(resolveToggleReadAction(presentThreadForStatus(updatedNewer, { environmentId: ENV_LOCAL }))).toEqual({
      kind: "mark-read",
      visitedAt: "2026-12-20T11:52:00.000Z",
    });
  });

  test("marks read completed and unvisited completed threads unread", () => {
    const readCompleted = makeThreadShell({
      status: "completed",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
    });
    expect(resolveToggleReadAction(presentThreadForStatus(readCompleted, { environmentId: ENV_LOCAL }))).toEqual({
      kind: "mark-unread",
    });

    const unvisitedCompleted = makeThreadShell({
      status: "completed",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
      lastVisitedAt: null,
    });
    expect(resolveToggleReadAction(presentThreadForStatus(unvisitedCompleted, { environmentId: ENV_LOCAL }))).toEqual({
      kind: "mark-unread",
    });
  });

  test("refuses to mark interrupted, cancelled, quiet, uncompleted, or running threads unread", () => {
    const cases: Array<Partial<OrchestrationV2ThreadShell>> = [
      {
        status: "interrupted",
        latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
      },
      {
        status: "cancelled",
        latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
      },
      {
        status: "completed",
        latestRunQuiet: true,
        latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
      },
      {
        status: "idle",
        latestRunCompletedAt: null,
      },
      {
        status: "running",
        activeRunId: RunId.make("run-live"),
        activityRunStatus: "running",
        latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
        lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
      },
    ];

    for (const overrides of cases) {
      const shell = makeThreadShell(overrides);
      expect(
        resolveToggleReadAction(presentThreadForStatus(shell, { environmentId: ENV_LOCAL })).kind,
      ).toBe("unavailable");
    }
  });
});

describe("toVisitedThreadShell", () => {
  test("projects updatedAt, lastVisitedAt, latestRun.completedAt, and wokeAt for elapsed snoozes", () => {
    const snoozedUntil = DateTime.makeUnsafe("2026-12-20T11:50:00.000Z");
    const thread = makeThreadShell({
      snoozedAt: DateTime.makeUnsafe("2026-12-20T11:20:00.000Z"),
      snoozedUntil,
      latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
      updatedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
    });

    const beforeWake = toVisitedThreadShell(ENV_LOCAL, thread, Date.parse("2026-12-20T11:49:00.000Z"));
    expect(beforeWake.wokeAt).toBeNull();
    expect(beforeWake.latestRun?.completedAt).toBe("2026-12-20T11:45:00.000Z");

    const afterWake = toVisitedThreadShell(ENV_LOCAL, thread, Date.parse("2026-12-20T12:00:00.000Z"));
    expect(afterWake.wokeAt).toBe("2026-12-20T11:50:00.000Z");
  });
});

describe("createTuiThreadVisitTracker", () => {
  test("returns null when runtime omits visit command", () => {
    expect(createTuiThreadVisitTracker({ atoms: {} })).toBeNull();
  });

  test("dispatches opened visit on mount, throttles streaming ticks, and bypasses throttle on completion/failure/wake", async () => {
    const threadId = ThreadId.make("thread-view");
    const t0 = Date.parse("2026-12-20T12:00:00.000Z");
    const initial = makeThreadShell({
      id: threadId,
      status: "running",
      activeRunId: RunId.make("run-2"),
      activityRunStatus: "running",
      updatedAt: DateTime.makeUnsafe("2026-12-20T12:00:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:55:00.000Z"),
    });

    const ctx = setupTracker([initial], t0);
    const unmount = ctx.registry.mount(ctx.tracker({ environmentId: ENV_LOCAL, threadId }));

    try {
      // Initial mount records open + current updatedAt watermark
      expect(ctx.visits).toEqual([
        {
          environmentId: ENV_LOCAL,
          input: {
            threadId,
            visitedAt: "2026-12-20T12:00:00.000Z",
            opened: true,
          },
        },
      ]);

      // Streaming tick 1s later is throttled (no immediate visit)
      ctx.setNow(t0 + 1_000);
      ctx.setThreads([
        makeThreadShell({
          ...initial,
          updatedAt: DateTime.makeUnsafe("2026-12-20T12:00:01.000Z"),
          lastVisitedAt: DateTime.makeUnsafe("2026-12-20T12:00:00.000Z"),
        }),
      ]);
      expect(ctx.visits).toHaveLength(1);

      // Unseen completion bypasses the 60s throttle immediately
      ctx.setNow(t0 + 2_000);
      ctx.setThreads([
        makeThreadShell({
          ...initial,
          status: "completed",
          activeRunId: null,
          activityRunStatus: null,
          latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T12:00:02.000Z"),
          updatedAt: DateTime.makeUnsafe("2026-12-20T12:00:02.000Z"),
          lastVisitedAt: DateTime.makeUnsafe("2026-12-20T12:00:00.000Z"),
        }),
      ]);
      expect(ctx.visits).toHaveLength(2);
      expect(ctx.visits[1]).toEqual({
        environmentId: ENV_LOCAL,
        input: {
          threadId,
          visitedAt: "2026-12-20T12:00:02.000Z",
        },
      });

      // Unseen failure also bypasses throttle immediately
      ctx.setNow(t0 + 3_000);
      ctx.setThreads([
        makeThreadShell({
          ...initial,
          status: "failed",
          lastError: "boom",
          activeRunId: null,
          activityRunStatus: null,
          latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T12:00:03.000Z"),
          updatedAt: DateTime.makeUnsafe("2026-12-20T12:00:03.000Z"),
          lastVisitedAt: DateTime.makeUnsafe("2026-12-20T12:00:02.000Z"),
        }),
      ]);
      expect(ctx.visits).toHaveLength(3);
      expect(ctx.visits[2]?.input.visitedAt).toBe("2026-12-20T12:00:03.000Z");

      // Unseen wake advances watermark to wokeAt immediately even when updatedAt is older
      ctx.setNow(t0 + 5_000);
      ctx.setThreads([
        makeThreadShell({
          ...initial,
          status: "completed",
          activeRunId: null,
          activityRunStatus: null,
          latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T12:00:03.000Z"),
          updatedAt: DateTime.makeUnsafe("2026-12-20T12:00:03.000Z"),
          lastVisitedAt: DateTime.makeUnsafe("2026-12-20T12:00:03.000Z"),
          snoozedAt: DateTime.makeUnsafe("2026-12-20T12:00:03.000Z"),
          snoozedUntil: DateTime.makeUnsafe("2026-12-20T12:00:04.000Z"),
        }),
      ]);
      expect(ctx.visits).toHaveLength(4);
      expect(ctx.visits[3]?.input.visitedAt).toBe("2026-12-20T12:00:04.000Z");
    } finally {
      unmount();
      await ctx.registry.dispose();
    }
  });

  test("bypasses throttle when a snoozed parent wakes early from a child subagent request", async () => {
    const parentId = ThreadId.make("snoozed-parent");
    const childId = ThreadId.make("child-approval-wake");
    const t0 = Date.parse("2026-12-20T12:00:00.000Z");
    const parentSnoozed = makeThreadShell({
      id: parentId,
      status: "completed",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:55:00.000Z"),
      updatedAt: DateTime.makeUnsafe("2026-12-20T12:00:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:58:00.000Z"),
      snoozedAt: DateTime.makeUnsafe("2026-12-20T12:00:00.000Z"),
      snoozedUntil: DateTime.makeUnsafe("2026-12-20T13:00:00.000Z"),
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent", childThreadId: childId }],
      runningSubagentCount: 1,
    });
    const childQuiet = makeThreadShell({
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

    const ctx = setupTracker([parentSnoozed, childQuiet], t0);
    const unmount = ctx.registry.mount(ctx.tracker({ environmentId: ENV_LOCAL, threadId: parentId }));
    try {
      expect(ctx.visits).toHaveLength(1);

      // 2s later (inside 60s throttle), child raises an approval request -> parent wakes early
      ctx.setNow(t0 + 2_000);
      const childWithApproval = makeThreadShell({
        ...childQuiet,
        updatedAt: DateTime.makeUnsafe("2026-12-20T12:00:02.000Z"),
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-wake"),
          kind: "command",
          blocking: true,
          createdAt: DateTime.makeUnsafe("2026-12-20T12:00:02.000Z"),
        },
      });
      const updatedParent = makeThreadShell({
        ...parentSnoozed,
        updatedAt: DateTime.makeUnsafe("2026-12-20T12:00:02.000Z"),
        lastVisitedAt: DateTime.makeUnsafe("2026-12-20T12:00:00.000Z"),
      });

      const statusCtx = buildThreadStatusContext([
        { environmentId: ENV_LOCAL, thread: updatedParent },
        { environmentId: ENV_LOCAL, thread: childWithApproval },
      ]);
      expect(toVisitedThreadShell(ENV_LOCAL, updatedParent, t0 + 2_000, statusCtx).wokeAt).toBe(
        "2026-12-20T12:00:02.000Z",
      );

      ctx.setThreads([updatedParent, childWithApproval]);
      expect(ctx.visits).toHaveLength(2);
      expect(ctx.visits[1]?.input.visitedAt).toBe("2026-12-20T12:00:02.000Z");
    } finally {
      unmount();
      await ctx.registry.dispose();
    }
  });
});

function dumpRenderer(renderer: {
  currentRenderBuffer: { getSpanLines(): Array<{ spans: Array<{ text: string }> }> };
}): string {
  return renderer.currentRenderBuffer
    .getSpanLines()
    .map((line) => line.spans.map((s) => s.text).join(""))
    .join("\n");
}

describe("Surface integration for visit tracking, shared status context, and multi-env scoping", () => {
  test("ThreadSurface automatically dispatches visit on view and DetailsSurface uses bound env serverConfig + shared status context", async () => {
    const registry = AtomRegistry.make();
    const projectId = ProjectId.make("proj-1");
    const parentId = ThreadId.make("thread-parent");
    const childId = ThreadId.make("thread-child");
    const visits: Array<{ readonly environmentId: EnvironmentId; readonly input: VisitThreadInput }> =
      [];

    const parentThread = makeThreadShell({
      id: parentId,
      projectId,
      title: "Remote parent thread",
      status: "completed",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
      updatedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:30:00.000Z"),
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent", childThreadId: childId }],
      runningSubagentCount: 1,
    });

    const childApproval = makeThreadShell({
      id: childId,
      projectId,
      creationSource: "mcp",
      title: "Remote child worker",
      status: "running",
      activeRunId: RunId.make("run-child"),
      activityRunStatus: "running",
      lineage: {
        parentThreadId: parentId,
        relationshipToParent: "subagent",
        rootThreadId: parentId,
      },
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-child"),
        kind: "command",
        blocking: true,
        createdAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
      },
    });

    const catalogAtom = Atom.make({
      entries: new Map([
        [ENV_LOCAL, { enabled: true, target: { label: "Local" }, unsupportedReason: undefined }],
        [ENV_REMOTE, { enabled: true, target: { label: "Remote" }, unsupportedReason: undefined }],
      ]),
    });

    const snapshotsAtom = Atom.make<ReadonlyMap<EnvironmentId, OrchestrationV2ShellSnapshot>>(
      new Map([
        [ENV_LOCAL, makeSnapshot([])],
        [
          ENV_REMOTE,
          {
            projects: [{ id: projectId, title: "remote-repo", workspaceRoot: "/remote", scripts: [] }],
            threads: [parentThread, childApproval],
          } as unknown as OrchestrationV2ShellSnapshot,
        ],
      ]),
    );

    const serverConfigsAtom = Atom.make<ReadonlyMap<EnvironmentId, ServerConfig>>(
      new Map([
        [
          ENV_LOCAL,
          {
            environment: { serverVersion: "1.0.0-local" },
            providers: [
              {
                instanceId: ProviderInstanceId.make("local-prov"),
                driver: "codex",
                displayName: "Local Quota",
                models: [],
                usageLimits: {
                  windows: [{ label: "Local5h", usedPercent: 10 }],
                },
              },
            ],
            availableEditors: ["zed"],
          } as unknown as ServerConfig,
        ],
        [
          ENV_REMOTE,
          {
            environment: { serverVersion: "2.5.0-remote" },
            providers: [
              {
                instanceId: ProviderInstanceId.make("remote-prov"),
                driver: "claudeAgent",
                displayName: "Remote Quota",
                models: [],
                usageLimits: {
                  windows: [{ label: "Remote5h", usedPercent: 75 }],
                },
              },
            ],
            availableEditors: ["code"],
          } as unknown as ServerConfig,
        ],
      ]),
    );

    const stubRuntime = {
      discovered: null,
      hasAuth: false,
      registry,
      atoms: {
        catalog: {
          catalogValueAtom: catalogAtom,
          sessionGenerationAtom: () => Atom.make(1),
        },
        allShellSnapshotsAtom: snapshotsAtom,
        allServerConfigsAtom: serverConfigsAtom,
        server: { configValueAtom: () => Atom.make(null) },
        shell: { stateValueAtom: () => Atom.make(null) },
        vcs: { status: () => Atom.make({ _tag: "Initial" }) },
        threadCommands: {
          visit: {
            label: "test:thread:visit",
            run: (_reg: unknown, value: { environmentId: EnvironmentId; input: VisitThreadInput }) =>
              Effect.sync(() => {
                visits.push(value);
              }),
          },
        },
        threadDetails: {
          threadAtom: () => Atom.make(null),
          isolatedTimelineVisibleTurnItemsAtom: () => Atom.make([]),
          pendingRequestsAtom: () => Atom.make(null),
          queueWorkflowAtom: () => Atom.make(null),
          checkpointSummariesAtom: () => Atom.make([]),
          turnSubagentsAtom: () => Atom.make(null),
        },
      },
      notifyWakeup() {},
      async dispose() {
        await registry.dispose();
      },
    } as unknown as T3ClientRuntime;

    const appState = createAppState();
    appState.setActiveEnvironmentId(ENV_LOCAL);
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

    const fakeSocket = {
      destroyed: false,
      writable: true,
      write: () => true,
    } as unknown as net.Socket;

    const threadTty = await createSocketRenderer(fakeSocket, {
      surfaceId: "thread-remote",
      cols: 80,
      rows: 24,
      pid: process.pid,
      env: {},
    });
    const detailsTty = await createSocketRenderer(fakeSocket, {
      surfaceId: "details-remote",
      cols: 42,
      rows: 38,
      pid: process.pid,
      env: {},
    });

    const threadSurface: SurfaceRecord = {
      id: "thread-remote",
      kind: "thread",
      primary: false,
      floating: false,
      params: { environmentId: ENV_REMOTE, threadId: parentId },
      paneId: null,
      socket: null,
      tty: threadTty,
      title: "Thread",
    };
    const detailsSurface: SurfaceRecord = {
      id: "details-remote",
      kind: "details",
      primary: false,
      floating: false,
      params: { environmentId: ENV_REMOTE, threadId: parentId },
      paneId: null,
      socket: null,
      tty: detailsTty,
      title: "Thread Info",
    };

    try {
      await mountSurface(threadTty.renderer, threadSurface, {
        runtime: stubRuntime,
        appState,
        mux,
        surfaceManager,
      });
      await mountSurface(detailsTty.renderer, detailsSurface, {
        runtime: stubRuntime,
        appState,
        mux,
        surfaceManager,
      });
      await Bun.sleep(150);
      detailsTty.renderer.requestRender();
      await Bun.sleep(50);

      // ThreadSurface automatically dispatched an opened visit to ENV_REMOTE
      expect(visits).toEqual([
        {
          environmentId: ENV_REMOTE,
          input: {
            threadId: parentId,
            visitedAt: "2026-12-20T11:45:00.000Z",
            opened: true,
          },
        },
      ]);

      // DetailsSurface uses ENV_REMOTE's serverConfig (version + providers/usageLimits, not ENV_LOCAL)
      // and renders the rolled-up subagent Approval status from shared threadStatusContext
      const renderedDetails = dumpRenderer(detailsTty.renderer);
      expect(renderedDetails).toContain("Server v2.5.0-remote");
      expect(renderedDetails).not.toContain("1.0.0-local");
      expect(renderedDetails).toContain("Remote Quota");
      expect(renderedDetails).not.toContain("Local Quota");
      expect(renderedDetails).toContain("Approval");
    } finally {
      await threadTty.destroy();
      await detailsTty.destroy();
      await stubRuntime.dispose();
    }
  });

  test("excludes unsupported environments, handles thread.toggleRead commands, and scopes Sidebar inline rename to row env", async () => {
    const ENV_UNSUPPORTED = EnvironmentId.make("env-unsupported");
    const registry = AtomRegistry.make();
    const projectId = ProjectId.make("proj-1");
    const localThreadId = ThreadId.make("thread-local");
    const remoteThreadId = ThreadId.make("thread-remote");

    const visits: Array<{ readonly environmentId: EnvironmentId; readonly input: VisitThreadInput }> =
      [];
    const markUnreads: Array<{
      readonly environmentId: EnvironmentId;
      readonly input: { readonly threadId: ThreadId };
    }> = [];
    const metadataUpdates: Array<{
      readonly environmentId: EnvironmentId;
      readonly input: { readonly threadId: ThreadId; readonly title?: string };
    }> = [];

    const localUnread = makeThreadShell({
      id: localThreadId,
      projectId,
      title: "Local unread thread",
      status: "completed",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
      updatedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:30:00.000Z"),
    });
    const remoteThread = makeThreadShell({
      id: remoteThreadId,
      projectId,
      title: "Remote rename target",
      status: "interrupted",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
      updatedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
    });

    const catalogAtom = Atom.make({
      entries: new Map<
        EnvironmentId,
        { enabled: boolean; target: { label: string }; unsupportedReason: string | undefined }
      >([
        [ENV_LOCAL, { enabled: true, target: { label: "Local" }, unsupportedReason: undefined }],
        [ENV_REMOTE, { enabled: true, target: { label: "Remote" }, unsupportedReason: undefined }],
        [
          ENV_UNSUPPORTED,
          { enabled: true, target: { label: "Outdated" }, unsupportedReason: "protocol_mismatch" },
        ],
      ]),
    });

    const snapshotsAtom = Atom.make<ReadonlyMap<EnvironmentId, OrchestrationV2ShellSnapshot>>(
      new Map([
        [
          ENV_LOCAL,
          {
            projects: [{ id: projectId, title: "local", workspaceRoot: "/local", scripts: [] }],
            threads: [localUnread],
          } as unknown as OrchestrationV2ShellSnapshot,
        ],
        [
          ENV_REMOTE,
          {
            projects: [{ id: projectId, title: "remote", workspaceRoot: "/remote", scripts: [] }],
            threads: [remoteThread],
          } as unknown as OrchestrationV2ShellSnapshot,
        ],
      ]),
    );

    const stubRuntime = {
      discovered: null,
      hasAuth: false,
      registry,
      atoms: {
        catalog: {
          catalogValueAtom: catalogAtom,
          sessionGenerationAtom: () => Atom.make(1),
        },
        allShellSnapshotsAtom: snapshotsAtom,
        allServerConfigsAtom: Atom.make(new Map()),
        server: { configValueAtom: () => Atom.make(null) },
        shell: { stateValueAtom: () => Atom.make(null) },
        threadCommands: {
          visit: {
            label: "test:visit",
            run: (_reg: unknown, value: { environmentId: EnvironmentId; input: VisitThreadInput }) =>
              Effect.sync(() => {
                visits.push(value);
              }),
          },
          markUnread: {
            label: "test:markUnread",
            run: (
              _reg: unknown,
              value: { environmentId: EnvironmentId; input: { readonly threadId: ThreadId } },
            ) =>
              Effect.sync(() => {
                markUnreads.push(value);
              }),
          },
          updateMetadata: {
            label: "test:updateMetadata",
            run: (
              _reg: unknown,
              value: {
                environmentId: EnvironmentId;
                input: { readonly threadId: ThreadId; readonly title?: string };
              },
            ) =>
              Effect.sync(() => {
                metadataUpdates.push(value);
              }),
          },
        },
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
    appState.selectThread(ENV_LOCAL, localThreadId, false);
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

    const fakeSocket = {
      destroyed: false,
      writable: true,
      write: () => true,
    } as unknown as net.Socket;
    const probeTty = await createSocketRenderer(fakeSocket, {
      surfaceId: "probe",
      cols: 60,
      rows: 20,
      pid: process.pid,
      env: {},
    });
    const sidebarTty = await createSocketRenderer(fakeSocket, {
      surfaceId: "sidebar-rename",
      cols: 44,
      rows: 24,
      pid: process.pid,
      env: {},
    });

    const probeSurface: SurfaceRecord = {
      id: "probe",
      kind: "sidebar",
      primary: false,
      floating: false,
      params: {},
      paneId: null,
      socket: null,
      tty: probeTty,
      title: "Probe",
    };
    const sidebarSurface: SurfaceRecord = {
      id: "sidebar-rename",
      kind: "sidebar",
      primary: true,
      floating: false,
      params: {},
      paneId: null,
      socket: null,
      tty: sidebarTty,
      title: "Sidebar",
    };

    let capturedUi: T3UiContextValue | null = null;
    try {
      await render(
        () =>
          createComponent(T3UiProvider, {
            managerContext: { runtime: stubRuntime, appState, mux, surfaceManager },
            surface: probeSurface,
            get children() {
              capturedUi = useT3Ui();
              return null;
            },
          }),
        probeTty.renderer,
      );

      // enabledEnvironmentIds excludes ENV_UNSUPPORTED even though enabled: true
      expect(capturedUi!.environmentIds()).toEqual([ENV_LOCAL, ENV_REMOTE]);

      // thread.toggleRead on unread completed thread sends visit with server timestamp
      await capturedUi!.dispatchCommand("thread.toggleRead");
      expect(visits).toEqual([
        {
          environmentId: ENV_LOCAL,
          input: { threadId: localThreadId, visitedAt: "2026-12-20T11:50:00.000Z" },
        },
      ]);

      // thread.toggleRead on interrupted thread refuses to call markUnread
      appState.selectThread(ENV_REMOTE, remoteThreadId, false);
      await capturedUi!.dispatchCommand("thread.toggleRead");
      expect(markUnreads).toHaveLength(0);

      // Reset active thread to ENV_LOCAL so primaryEnvId() === ENV_LOCAL, then rename ENV_REMOTE row in Sidebar
      appState.selectThread(ENV_LOCAL, localThreadId, false);
      await mountSurface(sidebarTty.renderer, sidebarSurface, {
        runtime: stubRuntime,
        appState,
        mux,
        surfaceManager,
      });
      await Bun.sleep(100);

      const makeKey = (name: string, sequence: string): KeyEvent => {
        let prevented = false;
        return {
          name,
          sequence,
          ctrl: false,
          meta: false,
          shift: false,
          option: false,
          get defaultPrevented() {
            return prevented;
          },
          preventDefault() {
            prevented = true;
          },
        } as unknown as KeyEvent;
      };

      // Move cursor to the second thread row (Remote rename target) and press F2 + Return
      sidebarTty.renderer.keyInput.emit("keypress", makeKey("down", "\x1b[B"));
      await Bun.sleep(30);
      sidebarTty.renderer.keyInput.emit("keypress", makeKey("f2", "\x1bOQ"));
      await Bun.sleep(30);
      sidebarTty.renderer.keyInput.emit("keypress", makeKey("return", "\r"));
      await Bun.sleep(50);

      expect(metadataUpdates).toEqual([
        {
          environmentId: ENV_REMOTE,
          input: { threadId: remoteThreadId, title: "Remote rename target" },
        },
      ]);
    } finally {
      await probeTty.destroy();
      await sidebarTty.destroy();
      await stubRuntime.dispose();
    }
  });

  test("shares threadStatusContext across ThreadSurface header, Recent threads, and OverlaySurface switcher preview", async () => {
    const registry = AtomRegistry.make();
    const projectId = ProjectId.make("proj-1");
    const approvalParentId = ThreadId.make("parent-running-approval");
    const approvalChildId = ThreadId.make("child-needs-approval");
    const remoteParentId = ThreadId.make("parent-remote-working");
    const remoteChildId = ThreadId.make("child-remote-running");

    // Running parent whose hidden subagent needs approval -> header must show `!` (not spinner)
    const approvalParent = makeThreadShell({
      id: approvalParentId,
      projectId,
      title: "Parent with child approval",
      status: "running",
      activeRunId: RunId.make("run-parent"),
      activityRunStatus: "running",
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent", childThreadId: approvalChildId }],
      runningSubagentCount: 1,
    });
    const approvalChild = makeThreadShell({
      id: approvalChildId,
      projectId,
      creationSource: "mcp",
      title: "Child approval worker",
      status: "running",
      activeRunId: RunId.make("run-child"),
      activityRunStatus: "running",
      lineage: {
        parentThreadId: approvalParentId,
        relationshipToParent: "subagent",
        rootThreadId: approvalParentId,
      },
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-approval"),
        kind: "command",
        blocking: true,
        createdAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
      },
    });

    // Completed local parent with a remote delegated child actively running -> header must spin
    const remoteParent = makeThreadShell({
      id: remoteParentId,
      projectId,
      title: "Parent with remote child",
      status: "completed",
      activeRunId: null,
      activityRunStatus: null,
      latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:40:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
    });
    const remoteChild = makeThreadShell({
      id: remoteChildId,
      projectId,
      title: "Remote delegated child",
      status: "running",
      activeRunId: RunId.make("run-remote"),
      activityRunStatus: "running",
      delegatedFrom: {
        environmentId: ENV_LOCAL,
        threadId: remoteParentId,
        title: remoteParent.title,
      },
    });

    const catalogAtom = Atom.make({
      entries: new Map([
        [ENV_LOCAL, { enabled: true, target: { label: "Local" }, unsupportedReason: undefined }],
        [ENV_REMOTE, { enabled: true, target: { label: "Remote" }, unsupportedReason: undefined }],
      ]),
    });

    const snapshotsAtom = Atom.make<ReadonlyMap<EnvironmentId, OrchestrationV2ShellSnapshot>>(
      new Map([
        [
          ENV_LOCAL,
          {
            projects: [{ id: projectId, title: "t3pane", workspaceRoot: "/t3pane", scripts: [] }],
            threads: [approvalParent, approvalChild, remoteParent],
          } as unknown as OrchestrationV2ShellSnapshot,
        ],
        [
          ENV_REMOTE,
          {
            projects: [{ id: projectId, title: "remote", workspaceRoot: "/remote", scripts: [] }],
            threads: [remoteChild],
          } as unknown as OrchestrationV2ShellSnapshot,
        ],
      ]),
    );

    const stubRuntime = {
      discovered: null,
      hasAuth: false,
      registry,
      atoms: {
        catalog: { catalogValueAtom: catalogAtom, sessionGenerationAtom: () => Atom.make(1) },
        allShellSnapshotsAtom: snapshotsAtom,
        allServerConfigsAtom: Atom.make(new Map()),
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

    const fakeSocket = {
      destroyed: false,
      writable: true,
      write: () => true,
    } as unknown as net.Socket;

    const headerApprovalTty = await createSocketRenderer(fakeSocket, {
      surfaceId: "thread-approval",
      cols: 100,
      rows: 24,
      pid: process.pid,
      env: {},
    });
    const headerRemoteTty = await createSocketRenderer(fakeSocket, {
      surfaceId: "thread-remote-working",
      cols: 100,
      rows: 24,
      pid: process.pid,
      env: {},
    });
    const overlayTty = await createSocketRenderer(fakeSocket, {
      surfaceId: "overlay-switcher",
      cols: 100,
      rows: 26,
      pid: process.pid,
      env: {},
    });

    const icons = getIcons(appState.tuiSettings().nerdFontIcons);
    try {
      await mountSurface(
        headerApprovalTty.renderer,
        {
          id: "thread-approval",
          kind: "thread",
          primary: false,
          floating: false,
          params: { environmentId: ENV_LOCAL, threadId: approvalParentId },
          paneId: null,
          socket: null,
          tty: headerApprovalTty,
          title: "Thread",
        },
        { runtime: stubRuntime, appState, mux, surfaceManager },
      );
      await mountSurface(
        headerRemoteTty.renderer,
        {
          id: "thread-remote-working",
          kind: "thread",
          primary: false,
          floating: false,
          params: { environmentId: ENV_LOCAL, threadId: remoteParentId },
          paneId: null,
          socket: null,
          tty: headerRemoteTty,
          title: "Thread",
        },
        { runtime: stubRuntime, appState, mux, surfaceManager },
      );
      appState.setOverlay({ kind: "thread-switcher" });
      await mountSurface(
        overlayTty.renderer,
        {
          id: "overlay-switcher",
          kind: "overlay",
          primary: false,
          floating: true,
          params: {},
          paneId: null,
          socket: null,
          tty: overlayTty,
          title: "Overlay",
        },
        { runtime: stubRuntime, appState, mux, surfaceManager },
      );

      await Bun.sleep(150);
      headerApprovalTty.renderer.requestRender();
      headerRemoteTty.renderer.requestRender();
      overlayTty.renderer.requestRender();
      await Bun.sleep(50);

      // 1. Running parent with child subagent approval shows warning icon `!` in header (not spinner)
      const approvalHeaderLine = dumpRenderer(headerApprovalTty.renderer).split("\n")[0] ?? "";
      expect(approvalHeaderLine).toContain("Parent with child approval");
      expect(approvalHeaderLine).toContain(icons.warning);

      // 2. Completed parent with remote delegated child running spins in header (Braille spinner frame)
      const remoteHeaderLine = dumpRenderer(headerRemoteTty.renderer).split("\n")[0] ?? "";
      expect(remoteHeaderLine).toContain("Parent with remote child");
      expect(remoteHeaderLine).toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/);

      // 3. OverlaySurface thread-switcher preview shows rolled-up Approval badge
      const renderedOverlay = dumpRenderer(overlayTty.renderer);
      expect(renderedOverlay).toContain("Parent with child approval");
      expect(renderedOverlay).toContain("Approval");
    } finally {
      await headerApprovalTty.destroy();
      await headerRemoteTty.destroy();
      await overlayTty.destroy();
      await stubRuntime.dispose();
    }
  });
});
