import { describe, expect, test } from "bun:test";
import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/contracts/settings";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type ThreadPullRequestLink,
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
  MAX_TIMER_DELAY_MS,
  computeNextSnoozeWakeDelayMs,
  partitionSidebarThreads,
  resolveArchiveActionState,
  resolveNextSnoozeWakeAt,
  resolveSidebarRowTimeDescriptor,
  resolveSnoozeActionState,
  resolveThreadPullRequestSummary,
  sortBoringFolderThreads,
  sortListedThreadsForSidebar,
} from "../src/state/sidebarThreads.ts";
import {
  buildThreadStatusContext,
  presentThreadForStatus,
  resolveThreadStatusKind,
} from "../src/state/threadStatus.ts";
import { formatRelativeTime } from "../src/ui/context.tsx";
import { mountSurface } from "../src/ui/mountSurface.tsx";

const ENV_LOCAL = EnvironmentId.make("env-local");
const PROJ_1 = ProjectId.make("proj-1");
const NOW_ISO = "2026-12-20T12:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);

function makeThread(
  id: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  const threadId = ThreadId.make(id);
  const createdAt = DateTime.makeUnsafe("2026-12-20T10:00:00.000Z");
  const updatedAt = DateTime.makeUnsafe("2026-12-20T10:30:00.000Z");
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId: PROJ_1,
    title: `Thread ${id}`,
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
      rootThreadId: threadId,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: RunId.make(`run-${id}`),
    latestRunRequestedAt: createdAt,
    latestRunStartedAt: createdAt,
    latestRunCompletedAt: updatedAt,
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
    updatedAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: updatedAt,
    deletedAt: null,
    ...overrides,
  };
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

function dumpRenderer(renderer: {
  currentRenderBuffer: { getSpanLines(): Array<{ spans: Array<{ text: string }> }> };
}): string {
  return renderer.currentRenderBuffer
    .getSpanLines()
    .map((line) => line.spans.map((s) => s.text).join(""))
    .join("\n");
}

describe("sidebar shelf sorting & listedThreads parity", () => {
  test("sorts each shelf using T3 Code's exact comparators instead of raw updatedAt", () => {
    const entries = [
      // Pinned: pinOrderKey "b" should sort after "a" even though "b" has newer updatedAt
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("pin-b", {
          pinnedAt: DateTime.makeUnsafe("2026-12-20T09:00:00.000Z"),
          pinOrderKey: "b",
          updatedAt: DateTime.makeUnsafe("2026-12-20T11:59:00.000Z"),
        }),
      },
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("pin-a", {
          pinnedAt: DateTime.makeUnsafe("2026-12-20T08:00:00.000Z"),
          pinOrderKey: "a",
          updatedAt: DateTime.makeUnsafe("2026-12-20T08:05:00.000Z"),
        }),
      },
      // Active: latestRunCompletedAt newer beats a thread with newer updatedAt from a rename
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("active-renamed", {
          createdAt: DateTime.makeUnsafe("2026-12-20T09:00:00.000Z"),
          latestRunRequestedAt: DateTime.makeUnsafe("2026-12-20T09:00:00.000Z"),
          latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T09:05:00.000Z"),
          updatedAt: DateTime.makeUnsafe("2026-12-20T11:59:00.000Z"),
        }),
      },
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("active-returned", {
          createdAt: DateTime.makeUnsafe("2026-12-20T09:00:00.000Z"),
          latestRunRequestedAt: DateTime.makeUnsafe("2026-12-20T11:30:00.000Z"),
          latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:40:00.000Z"),
          updatedAt: DateTime.makeUnsafe("2026-12-20T11:40:00.000Z"),
        }),
      },
      // Working: sorted by send time (latestRunRequestedAt desc)
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("work-older", {
          status: "running",
          activeRunId: RunId.make("run-work-older"),
          activityRunStatus: "running",
          latestRunRequestedAt: DateTime.makeUnsafe("2026-12-20T11:10:00.000Z"),
          latestRunCompletedAt: null,
          updatedAt: DateTime.makeUnsafe("2026-12-20T11:58:00.000Z"),
        }),
      },
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("work-newer", {
          status: "running",
          activeRunId: RunId.make("run-work-newer"),
          activityRunStatus: "running",
          latestRunRequestedAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
          latestRunCompletedAt: null,
          updatedAt: DateTime.makeUnsafe("2026-12-20T11:51:00.000Z"),
        }),
      },
      // Snoozed: soonest snoozedUntil ascending
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("snooze-later", {
          snoozedAt: DateTime.makeUnsafe("2026-12-20T11:00:00.000Z"),
          snoozedUntil: DateTime.makeUnsafe("2026-12-20T16:00:00.000Z"),
        }),
      },
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("snooze-soon", {
          snoozedAt: DateTime.makeUnsafe("2026-12-20T11:00:00.000Z"),
          snoozedUntil: DateTime.makeUnsafe("2026-12-20T12:30:00.000Z"),
        }),
      },
      // Settled: settledAt descending
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("settled-older", {
          settledOverride: "settled",
          settledAt: DateTime.makeUnsafe("2026-12-20T09:00:00.000Z"),
          updatedAt: DateTime.makeUnsafe("2026-12-20T11:55:00.000Z"),
        }),
      },
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("settled-newer", {
          settledOverride: "settled",
          settledAt: DateTime.makeUnsafe("2026-12-20T11:20:00.000Z"),
          updatedAt: DateTime.makeUnsafe("2026-12-20T11:20:00.000Z"),
        }),
      },
    ];

    const part = partitionSidebarThreads(entries, { nowMs: NOW_MS });
    expect(part.pinned.map((e) => e.item.thread.id)).toEqual([
      ThreadId.make("pin-a"),
      ThreadId.make("pin-b"),
    ]);
    expect(part.active.map((e) => e.item.thread.id)).toEqual([
      ThreadId.make("active-returned"),
      ThreadId.make("active-renamed"),
    ]);
    expect(part.working.map((e) => e.item.thread.id)).toEqual([
      ThreadId.make("work-newer"),
      ThreadId.make("work-older"),
    ]);
    expect(part.snoozed.map((e) => e.item.thread.id)).toEqual([
      ThreadId.make("snooze-soon"),
      ThreadId.make("snooze-later"),
    ]);
    expect(part.settled.map((e) => e.item.thread.id)).toEqual([
      ThreadId.make("settled-newer"),
      ThreadId.make("settled-older"),
    ]);
    expect(part.nextSnoozeWakeAt).toBe("2026-12-20T12:30:00.000Z");

    // listedThreads order matches Pinned -> Active -> Working -> Snoozed -> Settled
    expect(sortListedThreadsForSidebar(entries, { nowMs: NOW_MS }).map((e) => e.thread.id)).toEqual(
      [
        ThreadId.make("pin-a"),
        ThreadId.make("pin-b"),
        ThreadId.make("active-returned"),
        ThreadId.make("active-renamed"),
        ThreadId.make("work-newer"),
        ThreadId.make("work-older"),
        ThreadId.make("snooze-soon"),
        ThreadId.make("snooze-later"),
        ThreadId.make("settled-newer"),
        ThreadId.make("settled-older"),
      ],
    );
  });

  test("sorts boring-mode project folders by send time (sortWorkingThreadsBySend)", () => {
    const entries = [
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
          latestRunRequestedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
          updatedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
        }),
      },
    ];
    expect(sortBoringFolderThreads(entries).map((e) => e.item.thread.id)).toEqual([
      ThreadId.make("newer-send"),
      ThreadId.make("older-send"),
    ]);
  });

  test("pulls unpinned active group siblings into Pinned via placePinnedGroups while keeping settled/snoozed per-thread", () => {
    const group = { id: "grp-launch", name: "Launch" };
    const entries = [
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("grp-pinned", {
          group,
          pinnedAt: DateTime.makeUnsafe("2026-12-20T10:00:00.000Z"),
          pinOrderKey: "a",
        }),
      },
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("grp-unpinned-active", {
          group,
          pinnedAt: null,
        }),
      },
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("grp-settled", {
          group,
          settledOverride: "settled",
          settledAt: DateTime.makeUnsafe("2026-12-20T10:30:00.000Z"),
        }),
      },
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("other-active"),
      },
    ];

    const part = partitionSidebarThreads(entries, { nowMs: NOW_MS });
    expect(part.pinned.map((e) => e.item.thread.id)).toEqual([
      ThreadId.make("grp-pinned"),
      ThreadId.make("grp-unpinned-active"),
    ]);
    expect(part.active.map((e) => e.item.thread.id)).toEqual([ThreadId.make("other-active")]);
    expect(part.settled.map((e) => e.item.thread.id)).toEqual([ThreadId.make("grp-settled")]);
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

  test("highlights the current open PR over merged/closed PRs instead of raw pullRequests[0]", () => {
    const mergedFirst = makePrLink(11, {
      snapshot: {
        title: "Old merged PR",
        state: "merged",
        isDraft: false,
        updatedAt: "2026-12-20T09:00:00.000Z",
        syncedAt: "2026-12-20T09:00:00.000Z",
        mergedAt: "2026-12-20T09:00:00.000Z",
        closedAt: null,
        headBranch: "feat/old",
        baseBranch: "main",
        checksState: "passing",
        reviewDecision: "approved",
        mergeability: "mergeable",
      },
    });
    const openSecond = makePrLink(42);
    const dismissedThird = makePrLink(99, { source: "stack-dismissed" });

    const thread = makeThread("pr-multi", {
      pullRequests: [mergedFirst, openSecond, dismissedThird],
    });
    const summary = resolveThreadPullRequestSummary(presentThreadForStatus(thread));
    expect(summary.count).toBe(2);
    expect(summary.current?.number).toBe(42);
    expect(summary.current?.url).toBe(openSecond.url);
  });

  test("highlights the top-of-stack open PR in a stacked PR chain", () => {
    const basePr = makePrLink(20, {
      snapshot: {
        title: "Base PR",
        state: "open",
        isDraft: false,
        updatedAt: "2026-12-20T10:00:00.000Z",
        syncedAt: "2026-12-20T10:00:00.000Z",
        mergedAt: null,
        closedAt: null,
        headBranch: "feat/base",
        baseBranch: "main",
        checksState: "passing",
        reviewDecision: "approved",
        mergeability: "mergeable",
      },
    });
    const topPr = makePrLink(21, {
      snapshot: {
        title: "Top PR",
        state: "open",
        isDraft: false,
        updatedAt: "2026-12-20T11:00:00.000Z",
        syncedAt: "2026-12-20T11:00:00.000Z",
        mergedAt: null,
        closedAt: null,
        headBranch: "feat/top",
        baseBranch: "feat/base",
        checksState: "passing",
        reviewDecision: "approved",
        mergeability: "mergeable",
      },
    });
    const thread = makeThread("pr-stack", {
      pullRequests: [basePr, topPr],
    });
    const summary = resolveThreadPullRequestSummary(presentThreadForStatus(thread));
    expect(summary.count).toBe(2);
    expect(summary.current?.number).toBe(21);
  });
});

describe("snooze/archive action guards & wake clock", () => {
  test("treats early-woken snoozed threads as not effectively snoozed and blocks unsnoozeable states", () => {
    const earlyWoken = makeThread("early-woken", {
      snoozedAt: DateTime.makeUnsafe("2026-12-20T11:00:00.000Z"),
      snoozedUntil: DateTime.makeUnsafe("2026-12-20T15:00:00.000Z"),
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-1"),
        kind: "command",
        blocking: true,
        createdAt: DateTime.makeUnsafe("2026-12-20T11:30:00.000Z"),
      },
    });
    const state = resolveSnoozeActionState(presentThreadForStatus(earlyWoken), NOW_MS);
    expect(state.snoozed).toBe(false);
    expect(state.canSnooze).toBe(false);
    expect(state.blockedReason).toContain("approval");

    // Normal snoozed thread
    const activelySnoozed = makeThread("actively-snoozed", {
      snoozedAt: DateTime.makeUnsafe("2026-12-20T11:00:00.000Z"),
      snoozedUntil: DateTime.makeUnsafe("2026-12-20T15:00:00.000Z"),
    });
    const snoozedState = resolveSnoozeActionState(presentThreadForStatus(activelySnoozed), NOW_MS);
    expect(snoozedState.snoozed).toBe(true);
    expect(snoozedState.canSnooze).toBe(true);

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
    expect(parentSnooze.blockedReason).toContain("subagent");
  });

  test("guards archive against actively running threads via threadRuntimeCanArchive", () => {
    const running = makeThread("running", {
      status: "running",
      activeRunId: RunId.make("run-active"),
      activityRunStatus: "running",
    });
    const runningState = resolveArchiveActionState(presentThreadForStatus(running));
    expect(runningState.canArchive).toBe(false);
    expect(runningState.blockedReason).toContain("running");

    const completed = makeThread("completed", { status: "completed", activeRunId: null });
    expect(resolveArchiveActionState(presentThreadForStatus(completed)).canArchive).toBe(true);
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
    // Spinning without activityRunStartedAt falls back to latestRun.startedAt
    const spinning = makeThread("spin", {
      status: "running",
      activeRunId: RunId.make("run-spin"),
      latestRunId: RunId.make("run-spin"),
      activityRunStartedAt: null,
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
    expect(formatRelativeTime(settledDesc.kind === "relative" ? settledDesc.timestampIso : null, NOW_MS)).toBe("2h");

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
    expect(formatRelativeTime(renamedDesc.kind === "relative" ? renamedDesc.timestampIso : null, NOW_MS)).toBe("3h");
  });
});

describe("SidebarSurface parity rendering", () => {
  test("renders pinned groups together, filters dismissed PR badges, highlights open PR, and wakes expired snoozes", async () => {
    const registry = AtomRegistry.make();
    const nowMs = Date.now();
    const wakeSoonIso = new Date(nowMs + 220).toISOString();
    const group = { id: "grp-1", name: "Release" };

    const catalogAtom = Atom.make({
      isReady: true,
      entries: new Map([
        [ENV_LOCAL, { enabled: true, target: { environmentId: ENV_LOCAL, label: "Local" } }],
      ]),
    });

    const snapshotsAtom = Atom.make(
      new Map([
        [
          ENV_LOCAL,
          {
            projects: [{ id: PROJ_1, title: "t3pane", workspaceRoot: "/repo", scripts: [] }],
            threads: [
              makeThread("t-pin", {
                title: "Pinned leader",
                group,
                pinnedAt: DateTime.makeUnsafe(new Date(nowMs - 60_000).toISOString()),
                pinOrderKey: "a",
                pullRequests: [
                  makePrLink(12, {
                    snapshot: {
                      title: "Merged PR",
                      state: "merged",
                      isDraft: false,
                      updatedAt: new Date(nowMs - 3600_000).toISOString(),
                      syncedAt: new Date(nowMs - 3600_000).toISOString(),
                      mergedAt: new Date(nowMs - 3600_000).toISOString(),
                      closedAt: null,
                      headBranch: "feat/old",
                      baseBranch: "main",
                      checksState: "passing",
                      reviewDecision: "approved",
                      mergeability: "mergeable",
                    },
                  }),
                  makePrLink(77),
                  makePrLink(88, { source: "stack-dismissed" }),
                ],
              }),
              makeThread("t-sibling", {
                title: "Group sibling",
                group,
                pinnedAt: null,
                pullRequests: [makePrLink(99, { source: "stack-dismissed" })],
              }),
              makeThread("t-snooze", {
                title: "Waking soon",
                snoozedAt: DateTime.makeUnsafe(new Date(nowMs - 60_000).toISOString()),
                snoozedUntil: DateTime.makeUnsafe(wakeSoonIso),
              }),
            ],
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
    const tty = await createSocketRenderer(fakeSocket, {
      surfaceId: "sidebar",
      cols: 44,
      rows: 26,
      pid: process.pid,
      env: {},
    });

    const surface: SurfaceRecord = {
      id: "sidebar",
      kind: "sidebar",
      primary: true,
      floating: false,
      params: {},
      paneId: null,
      socket: null,
      tty,
      title: "Sidebar",
    };

    try {
      await mountSurface(tty.renderer, surface, {
        runtime: stubRuntime,
        appState,
        mux,
        surfaceManager,
      });
      await Bun.sleep(80);
      tty.renderer.requestRender();
      await Bun.sleep(30);

      const beforeWake = dumpRenderer(tty.renderer);
      // Pinned shelf should hold both members of the Release group (count = 2)
      expect(beforeWake).toMatch(/Pinned\s+2\b/);
      expect(beforeWake).toContain("Release");
      expect(beforeWake).toContain("Pinned leader");
      expect(beforeWake).toContain("Group sibling");
      // Multi-PR thread highlights open #77 (+1 for merged #12), excluding dismissed #88
      expect(beforeWake).toContain("#77+1");
      expect(beforeWake).not.toContain("#88");
      expect(beforeWake).not.toContain("#99");
      // Snoozed shelf is initially shown
      expect(beforeWake).toMatch(/Snoozed\s+1\b/);

      // Wait for the one-shot snooze wake timer to fire without any snapshot update
      await Bun.sleep(260);
      tty.renderer.requestRender();
      await Bun.sleep(40);

      const afterWake = dumpRenderer(tty.renderer);
      expect(afterWake).not.toMatch(/Snoozed\s+1\b/);
      expect(afterWake).toContain("Waking soon");
    } finally {
      await tty.destroy();
      await stubRuntime.dispose();
    }
  });
});
