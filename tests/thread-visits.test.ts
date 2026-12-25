import { describe, expect, test } from "bun:test";
import type { VisitThreadInput } from "@t3tools/client-runtime/operations";
import {
  EnvironmentId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { Atom, AtomRegistry } from "effect/reactivity";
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
import {
  makeRuntimeCommand,
  makeShellSnapshot,
  makeThreadShell as makeSharedThreadShell,
} from "./helpers/mockRuntime.ts";

const ENV_LOCAL = EnvironmentId.make("env-local");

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

    const interrupted = makeThreadShell({
      status: "interrupted",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
    });
    expect(
      resolveToggleReadAction(presentThreadForStatus(interrupted, { environmentId: ENV_LOCAL })).kind,
    ).toBe("unavailable");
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
  test("dispatches opened visit on mount and advances watermark to wokeAt on wake", async () => {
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
      expect(ctx.visits).toHaveLength(2);
      expect(ctx.visits[1]?.input.visitedAt).toBe("2026-12-20T12:00:04.000Z");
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
