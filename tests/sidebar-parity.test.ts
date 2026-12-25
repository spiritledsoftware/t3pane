import { describe, expect, test } from "bun:test";
import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/contracts/settings";
import {
  EnvironmentId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadShell,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import {
  MAX_TIMER_DELAY_MS,
  computeNextSnoozeWakeDelayMs,
  partitionSidebarThreads,
  resolveNextSnoozeWakeAt,
  resolveSidebarRowTimeDescriptor,
  resolveSnoozeActionState,
  resolveThreadPullRequestSummary,
} from "../src/state/sidebarThreads.ts";
import {
  buildThreadStatusContext,
  presentThreadForStatus,
  resolveThreadStatusKind,
} from "../src/state/threadStatus.ts";
import { formatRelativeTime } from "../src/ui/context.tsx";
import { SidebarSurface } from "../src/ui/surfaces/SidebarSurface.tsx";
import { createComponent } from "solid-js";
import { createVirtualTtyHarness } from "./helpers/liveTuiHarness.ts";
import {
  createStubRuntime as createSharedStubRuntime,
  makeProjectShell,
  makeRuntimeCommand,
  makeShellSnapshot,
  makeThreadShell,
} from "./helpers/mockRuntime.ts";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");
const PROJ_1 = ProjectId.make("proj-1");
const PROJ_2 = ProjectId.make("proj-2");
const NOW_ISO = "2026-12-20T12:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);

function makeThread(
  id: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  const threadId = ThreadId.make(id);
  const createdAt = DateTime.makeUnsafe("2026-12-20T10:00:00.000Z");
  const updatedAt = DateTime.makeUnsafe("2026-12-20T10:30:00.000Z");
  return makeThreadShell({
    id: threadId,
    projectId: PROJ_1,
    title: `Thread ${id}`,
    latestRunId: RunId.make(`run-${id}`),
    latestRunRequestedAt: createdAt,
    latestRunStartedAt: createdAt,
    latestRunCompletedAt: updatedAt,
    status: "completed",
    itemCount: 2,
    visibleItemCount: 2,
    createdAt,
    updatedAt,
    lastVisitedAt: updatedAt,
    ...overrides,
  });
}

function makePrLink(
  number: number,
  overrides: Partial<ThreadPullRequestLink> = {},
): ThreadPullRequestLink {
  return {
    host: "github.com",
    repository: "spiritledsoftware/t3pane",
    number,
    url: `https://github.com/spiritledsoftware/t3pane/pull/${number}`,
    source: "manual",
    linkedAt: "2026-12-20T10:00:00.000Z",
    snapshot: {
      title: `PR #${number}`,
      state: "open",
      isDraft: false,
      updatedAt: "2026-12-20T11:00:00.000Z",
      syncedAt: "2026-12-20T11:00:00.000Z",
      mergedAt: null,
      closedAt: null,
      headBranch: `feat/pr-${number}`,
      baseBranch: "main",
      checksState: "passing",
      reviewDecision: "approved",
      mergeability: "mergeable",
    },
    stack: null,
    ...overrides,
  };
}

function createSidebarTestRuntime(
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  projects: ReadonlyArray<OrchestrationProjectShell> = [
    makeProjectShell({ id: PROJ_1, title: "t3pane", workspaceRoot: "/repo" }),
  ],
  recordedCommands?: Array<{ kind: string; input: unknown }>,
) {
  const makeCmd = (kind: string) =>
    makeRuntimeCommand<{ readonly input: unknown }, undefined>(`test:${kind}`, (arg) => {
      recordedCommands?.push({ kind, input: arg.input });
      return undefined;
    });

  return createSharedStubRuntime({
    environments: [
      {
        environmentId: ENV_LOCAL,
        label: "Local",
        snapshot: makeShellSnapshot({ projects, threads }),
      },
    ],
    threadCommands: {
      snooze: makeCmd("snooze"),
      unsnooze: makeCmd("unsnooze"),
      archive: makeCmd("archive"),
    },
  });
}

describe("sidebar shelf sorting & listedThreads parity", () => {
  test("boring mode keeps Pinned (with placePinnedGroups), Snoozed, and Settled shelves while sorting Active by send", () => {
    const group = { id: "grp-pin", name: "Core" };
    const entries = [
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("pin-1", {
          group,
          pinnedAt: DateTime.makeUnsafe("2026-12-20T10:00:00.000Z"),
          pinOrderKey: "a",
        }),
      },
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("pin-sibling", { group, pinnedAt: null }),
      },
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("older-send", {
          latestRunRequestedAt: DateTime.makeUnsafe("2026-12-20T09:00:00.000Z"),
          updatedAt: DateTime.makeUnsafe("2026-12-20T11:59:00.000Z"),
        }),
      },
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("newer-send", {
          status: "running",
          activeRunId: RunId.make("run-newer"),
          activityRunStatus: "running",
          latestRunRequestedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
          latestRunCompletedAt: null,
        }),
      },
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("snoozed-1", {
          snoozedAt: DateTime.makeUnsafe("2026-12-20T11:00:00.000Z"),
          snoozedUntil: DateTime.makeUnsafe("2026-12-20T13:00:00.000Z"),
        }),
      },
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("settled-1", {
          settledOverride: "settled",
          settledAt: DateTime.makeUnsafe("2026-12-20T10:30:00.000Z"),
        }),
      },
    ];

    const part = partitionSidebarThreads(entries, { nowMs: NOW_MS, boringSidebar: true });
    expect(part.pinned.map((e) => e.item.thread.id)).toEqual([
      ThreadId.make("pin-1"),
      ThreadId.make("pin-sibling"),
    ]);
    // In boring mode, Working shelf is disabled; running thread stays in active sorted by send
    expect(part.working).toEqual([]);
    expect(part.active.map((e) => e.item.thread.id)).toEqual([
      ThreadId.make("newer-send"),
      ThreadId.make("older-send"),
    ]);
    expect(part.snoozed.map((e) => e.item.thread.id)).toEqual([ThreadId.make("snoozed-1")]);
    expect(part.settled.map((e) => e.item.thread.id)).toEqual([ThreadId.make("settled-1")]);
  });
});

describe("pull request summary parity", () => {
  test("excludes stack-dismissed tombstones and suppresses dismissed branchPullRequest", () => {
    const dismissed = makePrLink(10, { source: "stack-dismissed" });
    const thread = makeThread("pr-dismissed", {
      pullRequests: [dismissed],
      branchPullRequest: {
        projectId: PROJ_1,
        number: 10,
        repository: "spiritledsoftware/t3pane",
        url: dismissed.url,
      },
    });
    const summary = resolveThreadPullRequestSummary(presentThreadForStatus(thread));
    expect(summary.count).toBe(0);
    expect(summary.current).toBeNull();
    expect(summary.visibleLinks).toEqual([]);
  });
});

describe("snooze/archive action guards & wake clock", () => {
  test("handles early-woken snoozeable threads (fresh failure / user_input) and blocks unsnoozeable states", () => {
    // Early-woken by a fresh failure: snoozed is false, yet canSnooze is true (re-snoozeable!)
    const earlyWokenFailed = makeThread("early-woken-failed", {
      status: "failed",
      lastError: "Transient failure",
      snoozedAt: DateTime.makeUnsafe("2026-12-20T11:00:00.000Z"),
      snoozedUntil: DateTime.makeUnsafe("2026-12-20T15:00:00.000Z"),
      latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:30:00.000Z"),
    });
    expect(resolveSnoozeActionState(presentThreadForStatus(earlyWokenFailed), NOW_MS)).toEqual({
      snoozed: false,
      canSnooze: true,
    });

    // Early-woken by a fresh user_input question: snoozed is false, yet canSnooze is true
    const earlyWokenQuestion = makeThread("early-woken-question", {
      snoozedAt: DateTime.makeUnsafe("2026-12-20T11:00:00.000Z"),
      snoozedUntil: DateTime.makeUnsafe("2026-12-20T15:00:00.000Z"),
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-q"),
        kind: "user_input",
        blocking: true,
        createdAt: DateTime.makeUnsafe("2026-12-20T11:30:00.000Z"),
      },
    });
    expect(resolveSnoozeActionState(presentThreadForStatus(earlyWokenQuestion), NOW_MS)).toEqual({
      snoozed: false,
      canSnooze: true,
    });

    // Early-woken by approval: snoozed is false AND canSnooze is false with approval reason
    const earlyWokenApproval = makeThread("early-woken-approval", {
      snoozedAt: DateTime.makeUnsafe("2026-12-20T11:00:00.000Z"),
      snoozedUntil: DateTime.makeUnsafe("2026-12-20T15:00:00.000Z"),
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-1"),
        kind: "command",
        blocking: true,
        createdAt: DateTime.makeUnsafe("2026-12-20T11:30:00.000Z"),
      },
    });
    const approvalState = resolveSnoozeActionState(
      presentThreadForStatus(earlyWokenApproval),
      NOW_MS,
    );
    expect(approvalState.snoozed).toBe(false);
    expect(approvalState.canSnooze).toBe(false);
    if (!approvalState.canSnooze) {
      expect(approvalState.blockedReason).toContain("approval");
    }

    // auth_refresh request is NOT mislabeled as an approval
    const authRefresh = makeThread("auth-refresh", {
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-auth"),
        kind: "auth_refresh",
        blocking: true,
        createdAt: DateTime.makeUnsafe("2026-12-20T11:30:00.000Z"),
      },
    });
    const authState = resolveSnoozeActionState(presentThreadForStatus(authRefresh), NOW_MS);
    expect(authState.canSnooze).toBe(false);
    if (!authState.canSnooze) {
      expect(authState.blockedReason).toContain("authentication");
      expect(authState.blockedReason).not.toContain("approval");
    }

    // Normal snoozed thread
    const activelySnoozed = makeThread("actively-snoozed", {
      snoozedAt: DateTime.makeUnsafe("2026-12-20T11:00:00.000Z"),
      snoozedUntil: DateTime.makeUnsafe("2026-12-20T15:00:00.000Z"),
    });
    expect(resolveSnoozeActionState(presentThreadForStatus(activelySnoozed), NOW_MS)).toEqual({
      snoozed: true,
      canSnooze: true,
    });

    // Rolled-up subagent approval also blocks snoozing
    const parentId = ThreadId.make("parent-sub");
    const childId = ThreadId.make("child-sub");
    const parent = makeThread("parent-sub", {
      id: parentId,
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent", childThreadId: childId }],
    });
    const child = makeThread("child-sub", {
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
        id: RuntimeRequestId.make("req-child"),
        kind: "command",
        blocking: true,
        createdAt: DateTime.makeUnsafe(NOW_ISO),
      },
    });
    const ctx = buildThreadStatusContext([
      { environmentId: ENV_LOCAL, thread: parent },
      { environmentId: ENV_LOCAL, thread: child },
    ]);
    const parentSnooze = resolveSnoozeActionState(
      presentThreadForStatus(parent, { environmentId: ENV_LOCAL, context: ctx }),
      NOW_MS,
    );
    expect(parentSnooze.canSnooze).toBe(false);
    if (!parentSnooze.canSnooze) {
      expect(parentSnooze.blockedReason).toContain("subagent");
    }
  });

  test("computes one-shot snooze wake delay with MAX_TIMER_DELAY_MS clamp and zero idle timers", () => {
    expect(computeNextSnoozeWakeDelayMs(null, NOW_MS)).toBeNull();
    expect(computeNextSnoozeWakeDelayMs(INDEFINITE_SNOOZE_UNTIL, NOW_MS)).toBeNull();
    expect(computeNextSnoozeWakeDelayMs("2026-12-20T12:05:00.000Z", NOW_MS)).toBe(5 * 60_000);
    expect(computeNextSnoozeWakeDelayMs("2027-12-20T12:00:00.000Z", NOW_MS)).toBe(
      MAX_TIMER_DELAY_MS,
    );

    const nextWake = resolveNextSnoozeWakeAt(
      [
        {
          environmentId: ENV_LOCAL,
          thread: makeThread("indef", {
            snoozedAt: DateTime.makeUnsafe("2026-12-20T11:00:00.000Z"),
            snoozedUntil: DateTime.makeUnsafe(INDEFINITE_SNOOZE_UNTIL),
          }),
        },
        {
          environmentId: ENV_LOCAL,
          thread: makeThread("later", {
            snoozedAt: DateTime.makeUnsafe("2026-12-20T11:00:00.000Z"),
            snoozedUntil: DateTime.makeUnsafe("2026-12-20T14:00:00.000Z"),
          }),
        },
        {
          environmentId: ENV_LOCAL,
          thread: makeThread("soon", {
            snoozedAt: DateTime.makeUnsafe("2026-12-20T11:00:00.000Z"),
            snoozedUntil: DateTime.makeUnsafe("2026-12-20T12:10:00.000Z"),
          }),
        },
      ],
      { nowMs: NOW_MS },
    );
    expect(nextWake).toBe("2026-12-20T12:10:00.000Z");
  });
});

describe("sidebar row timestamps & durations parity", () => {
  test("uses resolveThreadWorkingStartedAt for spinning, latestRun.completedAt for waiting, settledAt for settled, and activity timestamp for active", () => {
    // Legacy spinning thread (activityRunStartedAt omitted) falls back via resolveThreadWorkingStartedAt to latestRun.startedAt
    const spinning = makeThread("spin", {
      status: "running",
      activeRunId: RunId.make("run-spin"),
      latestRunId: RunId.make("run-spin"),
      activityRunStartedAt: undefined,
      latestRunStartedAt: DateTime.makeUnsafe("2026-12-20T11:58:00.000Z"),
      latestRunCompletedAt: null,
    });
    const spinningPresented = presentThreadForStatus(spinning);
    expect(
      resolveSidebarRowTimeDescriptor(
        spinningPresented,
        resolveThreadStatusKind(spinningPresented, NOW_MS),
      ),
    ).toEqual({
      kind: "duration",
      startedAtMs: Date.parse("2026-12-20T11:58:00.000Z"),
    });

    // Preparing thread with an old completed latestRun must NOT show a bogus duration from that old run
    const preparingWithOldRun = makeThread("prep-old", {
      status: "preparing",
      activeRunId: RunId.make("run-new-prep"),
      activityRunStartedAt: null,
      latestRunId: RunId.make("run-old"),
      latestRunStartedAt: DateTime.makeUnsafe("2026-12-20T08:00:00.000Z"),
      latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T08:05:00.000Z"),
    });
    const prepPresented = presentThreadForStatus(preparingWithOldRun);
    expect(
      resolveSidebarRowTimeDescriptor(
        prepPresented,
        resolveThreadStatusKind(prepPresented, NOW_MS),
      ),
    ).toEqual({
      kind: "relative",
      timestampIso: "2026-12-20T10:00:00.000Z",
    });

    // Remote-working parent with an old completed latestRun must NOT show a bogus duration from that old run
    const parentId = ThreadId.make("remote-parent");
    const remoteParent = makeThread("remote-parent", {
      id: parentId,
      status: "completed",
      activeRunId: null,
      activityRunStartedAt: null,
      latestRunStartedAt: DateTime.makeUnsafe("2026-12-20T08:00:00.000Z"),
      latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T08:05:00.000Z"),
    });
    const remoteChild = makeThread("remote-child", {
      status: "running",
      activeRunId: RunId.make("run-remote"),
      activityRunStatus: "running",
      delegatedFrom: { environmentId: ENV_LOCAL, threadId: parentId, title: remoteParent.title },
    });
    const remoteCtx = buildThreadStatusContext([
      { environmentId: ENV_LOCAL, thread: remoteParent },
      { environmentId: ENV_REMOTE, thread: remoteChild },
    ]);
    const remotePresented = presentThreadForStatus(remoteParent, {
      environmentId: ENV_LOCAL,
      context: remoteCtx,
    });
    expect(resolveThreadStatusKind(remotePresented, NOW_MS)).toBe("working");
    expect(resolveSidebarRowTimeDescriptor(remotePresented, "working")).toEqual({
      kind: "relative",
      timestampIso: "2026-12-20T10:00:00.000Z",
    });

    // Waiting uses latestRun.completedAt
    const waiting = makeThread("wait", {
      status: "completed",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:55:00.000Z"),
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
      runningSubagentCount: 1,
    });
    const waitingPresented = presentThreadForStatus(waiting);
    expect(
      resolveSidebarRowTimeDescriptor(
        waitingPresented,
        resolveThreadStatusKind(waitingPresented, NOW_MS),
      ),
    ).toEqual({
      kind: "duration",
      startedAtMs: Date.parse("2026-12-20T11:55:00.000Z"),
    });

    // Settled uses settledAt
    const settled = makeThread("settled", {
      settledOverride: "settled",
      settledAt: DateTime.makeUnsafe("2026-12-20T10:00:00.000Z"),
      updatedAt: DateTime.makeUnsafe("2026-12-20T11:59:50.000Z"),
    });
    const settledPresented = presentThreadForStatus(settled);
    const settledDesc = resolveSidebarRowTimeDescriptor(
      settledPresented,
      resolveThreadStatusKind(settledPresented, NOW_MS),
    );
    expect(settledDesc).toEqual({
      kind: "relative",
      timestampIso: "2026-12-20T10:00:00.000Z",
    });
    expect(
      formatRelativeTime(settledDesc.kind === "relative" ? settledDesc.timestampIso : null, NOW_MS),
    ).toBe("2h");

    // Active uses latest activity timestamp, NOT updatedAt from a rename/visit
    const renamed = makeThread("renamed", {
      latestUserMessageAt: DateTime.makeUnsafe("2026-12-20T09:00:00.000Z"),
      latestRunRequestedAt: DateTime.makeUnsafe("2026-12-20T09:00:00.000Z"),
      latestRunStartedAt: DateTime.makeUnsafe("2026-12-20T09:00:00.000Z"),
      latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T09:00:00.000Z"),
      updatedAt: DateTime.makeUnsafe("2026-12-20T11:59:55.000Z"),
    });
    const renamedPresented = presentThreadForStatus(renamed);
    const renamedDesc = resolveSidebarRowTimeDescriptor(
      renamedPresented,
      resolveThreadStatusKind(renamedPresented, NOW_MS),
    );
    expect(renamedDesc).toEqual({
      kind: "relative",
      timestampIso: "2026-12-20T09:00:00.000Z",
    });
    expect(
      formatRelativeTime(renamedDesc.kind === "relative" ? renamedDesc.timestampIso : null, NOW_MS),
    ).toBe("3h");
  });
});

describe("SidebarSurface, DetailsSurface, and context parity", () => {
  test("aligns thread.jump.1..9 with rendered sidebar rows across collapsed groups, boring mode, and guards snooze/archive/copy commands", async () => {
    const recordedCommands: Array<{ kind: string; input: unknown }> = [];
    const group = { id: "grp-col", name: "Collapsed Group" };
    const nowMs = Date.now();

    const runtime = createSidebarTestRuntime(
      [
        makeThread("t-pin", {
          title: "Pinned One",
          pinnedAt: DateTime.makeUnsafe(new Date(nowMs - 60_000).toISOString()),
          pinOrderKey: "a",
          pullRequests: [makePrLink(55), makePrLink(66, { source: "stack-dismissed" })],
        }),
        makeThread("t-grp-1", {
          title: "Grouped A",
          group,
          latestRunCompletedAt: DateTime.makeUnsafe(new Date(nowMs - 10_000).toISOString()),
        }),
        makeThread("t-active-2", {
          projectId: PROJ_2,
          title: "Second Active",
          latestRunRequestedAt: DateTime.makeUnsafe(new Date(nowMs - 20_000).toISOString()),
          latestRunCompletedAt: DateTime.makeUnsafe(new Date(nowMs - 20_000).toISOString()),
          pullRequests: [makePrLink(99, { source: "stack-dismissed" })],
          branchPullRequest: {
            projectId: PROJ_2,
            number: 99,
            repository: "spiritledsoftware/t3pane",
            url: "https://github.com/spiritledsoftware/t3pane/pull/99",
          },
        }),
        makeThread("t-running", {
          title: "Busy Runner",
          status: "running",
          activeRunId: RunId.make("run-busy"),
          activityRunStatus: "running",
          latestRunCompletedAt: null,
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("req-busy"),
            kind: "command",
            blocking: true,
            createdAt: DateTime.makeUnsafe(new Date(nowMs - 5_000).toISOString()),
          },
        }),
        makeThread("t-settled", {
          title: "Settled Item",
          settledOverride: "settled",
          settledAt: DateTime.makeUnsafe(new Date(nowMs - 30_000).toISOString()),
        }),
      ],
      [
        makeProjectShell({ id: PROJ_1, title: "Alpha", workspaceRoot: "/alpha" }),
        makeProjectShell({ id: PROJ_2, title: "Beta", workspaceRoot: "/beta" }),
      ],
      recordedCommands,
    );

    const h = await createVirtualTtyHarness({ runtime });

    try {
      h.appState.updatePreferences({ settledExpanded: true });
      const sidebar = await h.mountWithUi({
        id: "sidebar",
        kind: "sidebar",
        primary: true,
        cols: 44,
        rows: 30,
        title: "Sidebar",
        renderChild: () => createComponent(SidebarSurface, { standalone: true }),
      });

      await sidebar.waitForText("Pinned One");
      const ui = sidebar.ui;

      // Collapse the active group: jump #2 must skip the hidden Grouped A and land on Busy Runner / Second Active!
      h.appState.setCollapsedGroups(new Set(["grp-col"]));
      await Bun.sleep(50);

      // Mount a separate T3UiProvider (simulating ThreadSurface in native split-pane mode) sharing appState
      const peer = await h.mountWithUi({
        id: "main-thread",
        kind: "thread",
        cols: 80,
        rows: 24,
        title: "Thread",
      });
      try {
        // Dispatching thread.jump.2 from the peer pane must follow the sidebar's rendered rows (skipping collapsed Grouped A)
        await peer.ui.dispatchCommand("thread.jump.2");
        expect(h.appState.activeThread()?.threadId).not.toBe(ThreadId.make("t-grp-1"));

        // Owner-guarded cleanup: clearing a stale/different sidebar owner ID must not clobber the active sidebar's targets
        h.appState.clearSidebarJumpTargets("old-sidebar");
        expect(h.appState.sidebarJumpTargets()).not.toBeNull();
      } finally {
        await peer.destroy();
      }

      await ui.dispatchCommand("thread.jump.1");
      expect(h.appState.activeThread()?.threadId).toBe(ThreadId.make("t-pin"));

      await ui.dispatchCommand("thread.jump.2");
      expect(h.appState.activeThread()?.threadId).not.toBe(ThreadId.make("t-grp-1"));

      // Expanded Settled shelf receives continuous jumpIndex when < 9 rows precede it
      await ui.dispatchCommand("thread.jump.4");
      expect(h.appState.activeThread()?.threadId).toBe(ThreadId.make("t-settled"));

      // Guarded snooze/archive on blocked running+approval thread must NOT dispatch and must warn
      const busyScoped = ui.allThreads().find((t) => t.thread.id === ThreadId.make("t-running"))!;
      const busyPresented = presentThreadForStatus(busyScoped.thread, {
        environmentId: busyScoped.environmentId,
        context: ui.threadStatusContext(),
      });
      expect(ui.snoozeThread(busyPresented, 3600_000, "Snoozed 1h")).toBe(false);
      expect(ui.archiveThread(busyPresented)).toBe(false);
      expect(recordedCommands).toEqual([]);

      // Guarded snooze/archive on idle thread dispatches cleanly
      const pinScoped = ui.allThreads().find((t) => t.thread.id === ThreadId.make("t-pin"))!;
      const pinPresented = presentThreadForStatus(pinScoped.thread, {
        environmentId: pinScoped.environmentId,
        context: ui.threadStatusContext(),
      });
      expect(ui.snoozeThread(pinPresented, 3600_000, "Snoozed 1h")).toBe(true);
      expect(ui.archiveThread(pinPresented)).toBe(true);
      expect(recordedCommands.map((c) => c.kind)).toEqual(["snooze", "archive"]);

      // pullRequest.copyNumber & thread.copyReference exclude dismissed tombstones
      h.appState.selectThread(ENV_LOCAL, ThreadId.make("t-active-2"));
      await Bun.sleep(20);
      await ui.dispatchCommand("pullRequest.copyNumber");
      expect(h.appState.toasts().some((t) => t.message === "No active pull request selected")).toBe(
        true,
      );

      h.appState.selectThread(ENV_LOCAL, ThreadId.make("t-pin"));
      await Bun.sleep(20);
      await ui.dispatchCommand("pullRequest.copyNumber");
      expect(h.appState.toasts().some((t) => t.message === "Copied #55")).toBe(true);
    } finally {
      await h.cleanup();
    }
  });
});
