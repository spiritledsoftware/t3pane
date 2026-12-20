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
  createTuiThreadVisitTracker,
  toVisitedThreadShell,
  type TuiThreadVisitRuntimeLike,
} from "../src/state/threadVisits.ts";
import { mountSurface } from "../src/ui/mountSurface.tsx";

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
            providers: [],
            availableEditors: ["zed"],
          } as unknown as ServerConfig,
        ],
        [
          ENV_REMOTE,
          {
            environment: { serverVersion: "2.5.0-remote" },
            providers: [],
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
      rows: 28,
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

      // DetailsSurface uses ENV_REMOTE's serverConfig (2.5.0-remote, not 1.0.0-local)
      // and renders the rolled-up subagent Approval status from shared threadStatusContext
      const renderedDetails = dumpRenderer(detailsTty.renderer);
      expect(renderedDetails).toContain("Server v2.5.0-remote");
      expect(renderedDetails).not.toContain("1.0.0-local");
      expect(renderedDetails).toContain("Approval");
    } finally {
      await threadTty.destroy();
      await detailsTty.destroy();
      await stubRuntime.dispose();
    }
  });
});
