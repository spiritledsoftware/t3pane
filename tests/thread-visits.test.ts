import { describe, expect, test } from "bun:test";
import type { VisitThreadInput } from "@t3tools/client-runtime/operations";
import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { Atom, AtomRegistry } from "effect/reactivity";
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
import { getIcons } from "../src/ui/theme/icons.ts";
import { createVirtualTtyHarness } from "./helpers/liveTuiHarness.ts";
import {
  createStubRuntime,
  makeProjectShell,
  makeRuntimeCommand,
  makeServerConfig,
  makeServerProvider,
  makeShellSnapshot,
  makeThreadShell as makeSharedThreadShell,
} from "./helpers/mockRuntime.ts";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");

function makeThreadShell(
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  const createdAt = DateTime.makeUnsafe("2026-12-20T11:00:00.000Z");
  const updatedAt = DateTime.makeUnsafe("2026-12-20T11:30:00.000Z");
  return makeSharedThreadShell({
    title: "Visit tracking test",
    latestRunId: RunId.make("run-1"),
    latestRunRequestedAt: createdAt,
    latestRunStartedAt: createdAt,
    latestRunCompletedAt: null,
    status: "idle",
    itemCount: 2,
    visibleItemCount: 2,
    createdAt,
    updatedAt,
    lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:15:00.000Z"),
    ...overrides,
  });
}

function makeSnapshot(
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
): OrchestrationV2ShellSnapshot {
  return makeShellSnapshot({ projects: [], threads });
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
        visit: makeRuntimeCommand<
          { readonly environmentId: EnvironmentId; readonly input: VisitThreadInput },
          undefined
        >("test:thread:visit", (value) => {
          visits.push(value);
          return undefined;
        }),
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

describe("Surface integration for visit tracking, shared status context, and multi-env scoping", () => {
  test("ThreadSurface automatically dispatches visit on view and DetailsSurface uses bound env serverConfig + shared status context", async () => {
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

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          snapshot: makeShellSnapshot(),
          serverConfig: makeServerConfig({
            environment: { environmentId: ENV_LOCAL, label: "Local", serverVersion: "1.0.0-local" },
            providers: [
              makeServerProvider({
                instanceId: ProviderInstanceId.make("local-prov"),
                driver: ProviderDriverKind.make("codex"),
                displayName: "Local Quota",
                models: [],
                usageLimits: {
                  checkedAt: "2026-12-20T11:55:00.000Z",
                  windows: [
                    {
                      id: "local-5h",
                      kind: "session",
                      label: "Local5h",
                      usedPercent: 10,
                    },
                  ],
                },
              }),
            ],
            availableEditors: ["zed"],
          }),
        },
        {
          environmentId: ENV_REMOTE,
          label: "Remote",
          snapshot: makeShellSnapshot({
            projects: [makeProjectShell({ id: projectId, title: "remote-repo", workspaceRoot: "/remote" })],
            threads: [parentThread, childApproval],
          }),
          serverConfig: makeServerConfig({
            environment: { environmentId: ENV_REMOTE, label: "Remote", serverVersion: "2.5.0-remote" },
            providers: [
              makeServerProvider({
                instanceId: ProviderInstanceId.make("remote-prov"),
                driver: ProviderDriverKind.make("claudeAgent"),
                displayName: "Remote Quota",
                models: [],
                usageLimits: {
                  checkedAt: "2026-12-20T11:55:00.000Z",
                  windows: [
                    {
                      id: "remote-5h",
                      kind: "session",
                      label: "Remote5h",
                      usedPercent: 75,
                    },
                  ],
                },
              }),
            ],
            availableEditors: ["vscode"],
          }),
        },
      ],
      threadCommands: {
        visit: makeRuntimeCommand<
          { readonly environmentId: EnvironmentId; readonly input: VisitThreadInput },
          undefined
        >("test:thread:visit", (value) => {
          visits.push(value);
          return undefined;
        }),
      },
    });

    const appState = createAppState();
    appState.setActiveEnvironmentId(ENV_LOCAL);
    const h = await createVirtualTtyHarness({ runtime, appState });

    try {
      await h.mountSurface({
        id: "thread-remote",
        kind: "thread",
        cols: 80,
        rows: 24,
        params: { environmentId: ENV_REMOTE, threadId: parentId },
        title: "Thread",
      });
      const details = await h.mountSurface({
        id: "details-remote",
        kind: "details",
        cols: 42,
        rows: 38,
        params: { environmentId: ENV_REMOTE, threadId: parentId },
        title: "Thread Info",
      });

      await details.waitFor(
        () =>
          visits.length === 1 &&
          details.getScreen().includes("Server v2.5.0-remote") &&
          details.getScreen().includes("Remote Quota") &&
          details.getScreen().includes("Approval"),
        { description: "ThreadSurface visit dispatch and DetailsSurface remote config render" },
      );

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
      const renderedDetails = details.getScreen();
      expect(renderedDetails).toContain("Server v2.5.0-remote");
      expect(renderedDetails).not.toContain("1.0.0-local");
      expect(renderedDetails).toContain("Remote Quota");
      expect(renderedDetails).not.toContain("Local Quota");
      expect(renderedDetails).toContain("Approval");
    } finally {
      await h.cleanup();
    }
  });

  test("excludes unsupported environments, handles thread.toggleRead commands, and scopes Sidebar inline rename to row env", async () => {
    const ENV_UNSUPPORTED = EnvironmentId.make("env-unsupported");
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

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          snapshot: makeShellSnapshot({
            projects: [makeProjectShell({ id: projectId, title: "local", workspaceRoot: "/local" })],
            threads: [localUnread],
          }),
        },
        {
          environmentId: ENV_REMOTE,
          label: "Remote",
          snapshot: makeShellSnapshot({
            projects: [makeProjectShell({ id: projectId, title: "remote", workspaceRoot: "/remote" })],
            threads: [remoteThread],
          }),
        },
        {
          environmentId: ENV_UNSUPPORTED,
          label: "Outdated",
          unsupportedReason: "protocol_mismatch",
        },
      ],
      threadCommands: {
        visit: makeRuntimeCommand<
          { readonly environmentId: EnvironmentId; readonly input: VisitThreadInput },
          undefined
        >("test:visit", (value) => {
          visits.push(value);
          return undefined;
        }),
        markUnread: makeRuntimeCommand<
          { readonly environmentId: EnvironmentId; readonly input: { readonly threadId: ThreadId } },
          undefined
        >("test:markUnread", (value) => {
          markUnreads.push(value);
          return undefined;
        }),
        updateMetadata: makeRuntimeCommand<
          {
            readonly environmentId: EnvironmentId;
            readonly input: { readonly threadId: ThreadId; readonly title?: string };
          },
          undefined
        >("test:updateMetadata", (value) => {
          metadataUpdates.push(value);
          return undefined;
        }),
      },
    });

    const appState = createAppState();
    appState.selectThread(ENV_LOCAL, localThreadId, false);
    const h = await createVirtualTtyHarness({ runtime, appState });

    try {
      const probe = await h.mountWithUi({
        id: "probe",
        kind: "sidebar",
        cols: 60,
        rows: 20,
        title: "Probe",
      });

      // enabledEnvironmentIds excludes ENV_UNSUPPORTED even though enabled: true
      expect(probe.ui.environmentIds()).toEqual([ENV_LOCAL, ENV_REMOTE]);

      // thread.toggleRead on unread completed thread sends visit with server timestamp
      await probe.ui.dispatchCommand("thread.toggleRead");
      expect(visits).toEqual([
        {
          environmentId: ENV_LOCAL,
          input: { threadId: localThreadId, visitedAt: "2026-12-20T11:50:00.000Z" },
        },
      ]);

      // thread.toggleRead on interrupted thread refuses to call markUnread
      appState.selectThread(ENV_REMOTE, remoteThreadId, false);
      await probe.ui.dispatchCommand("thread.toggleRead");
      expect(markUnreads).toHaveLength(0);

      // Reset active thread to ENV_LOCAL so primaryEnvId() === ENV_LOCAL, then rename ENV_REMOTE row in Sidebar
      appState.selectThread(ENV_LOCAL, localThreadId, false);
      const sidebar = await h.mountSurface({
        id: "sidebar-rename",
        kind: "sidebar",
        primary: true,
        cols: 44,
        rows: 24,
        title: "Sidebar",
      });
      await sidebar.waitForText("Remote rename target");

      // Move cursor to the second thread row (Remote rename target) and press F2 + Return
      sidebar.emitKey({ name: "down", sequence: "\x1b[B" });
      await Bun.sleep(30);
      sidebar.emitKey({ name: "f2", sequence: "\x1bOQ" });
      await Bun.sleep(30);
      sidebar.emitKey({ name: "return", sequence: "\r" });
      await sidebar.waitFor(() => metadataUpdates.length === 1, {
        description: "inline rename updateMetadata dispatch",
      });

      expect(metadataUpdates).toEqual([
        {
          environmentId: ENV_REMOTE,
          input: { threadId: remoteThreadId, title: "Remote rename target" },
        },
      ]);
    } finally {
      await h.cleanup();
    }
  });

  test("shares threadStatusContext across ThreadSurface header, Recent threads, and OverlaySurface switcher preview", async () => {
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

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          snapshot: makeShellSnapshot({
            projects: [makeProjectShell({ id: projectId, title: "t3pane", workspaceRoot: "/t3pane" })],
            threads: [approvalParent, approvalChild, remoteParent],
          }),
        },
        {
          environmentId: ENV_REMOTE,
          label: "Remote",
          snapshot: makeShellSnapshot({
            projects: [makeProjectShell({ id: projectId, title: "remote", workspaceRoot: "/remote" })],
            threads: [remoteChild],
          }),
        },
      ],
    });

    const h = await createVirtualTtyHarness({ runtime });
    const icons = getIcons(h.appState.tuiSettings().nerdFontIcons);

    try {
      const headerApproval = await h.mountSurface({
        id: "thread-approval",
        kind: "thread",
        cols: 100,
        rows: 24,
        params: { environmentId: ENV_LOCAL, threadId: approvalParentId },
        title: "Thread",
      });
      const headerRemote = await h.mountSurface({
        id: "thread-remote-working",
        kind: "thread",
        cols: 100,
        rows: 24,
        params: { environmentId: ENV_LOCAL, threadId: remoteParentId },
        title: "Thread",
      });
      h.appState.setOverlay({ kind: "thread-switcher" });
      const overlay = await h.mountSurface({
        id: "overlay-switcher",
        kind: "overlay",
        floating: true,
        cols: 100,
        rows: 26,
        title: "Overlay",
      });

      await headerApproval.waitForText("Parent with child approval");
      await headerRemote.waitForText("Parent with remote child");
      await overlay.waitForText("Approval");

      // 1. Running parent with child subagent approval shows warning icon `!` in header (not spinner)
      const approvalHeaderLine = headerApproval.getScreen().split("\n")[0] ?? "";
      expect(approvalHeaderLine).toContain("Parent with child approval");
      expect(approvalHeaderLine).toContain(icons.warning);

      // 2. Completed parent with remote delegated child running spins in header (Braille spinner frame)
      const remoteHeaderLine = headerRemote.getScreen().split("\n")[0] ?? "";
      expect(remoteHeaderLine).toContain("Parent with remote child");
      expect(remoteHeaderLine).toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/);

      // 3. OverlaySurface thread-switcher preview shows rolled-up Approval badge
      const renderedOverlay = overlay.getScreen();
      expect(renderedOverlay).toContain("Parent with child approval");
      expect(renderedOverlay).toContain("Approval");
    } finally {
      await h.cleanup();
    }
  });
});
