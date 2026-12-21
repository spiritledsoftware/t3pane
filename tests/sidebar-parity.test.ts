import { describe, expect, test } from "bun:test";
import { threadGroupCollapsed } from "@t3tools/client-runtime/state/thread-groups";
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
import { createAppState } from "../src/state/appState.ts";
import {
  MAX_TIMER_DELAY_MS,
  computeNextSnoozeWakeDelayMs,
  pageSettledThreads,
  partitionSidebarThreads,
  presentSidebarThreads,
  resolveArchiveActionState,
  resolveNextSnoozeWakeAt,
  resolveSidebarRowTimeDescriptor,
  resolveSnoozeActionState,
  resolveThreadPullRequestSummary,
  sortListedThreadsForSidebar,
  toggleSidebarGroupCollapsed,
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

  test("toggleSidebarGroupCollapsed shares keys across Pinned/Active, scopes Snoozed/Settled, and pageSettledThreads groups paged members", () => {
    let toggled: ReadonlySet<string> = new Set();
    // Active/Pinned start expanded; Snoozed/Settled start collapsed
    expect(threadGroupCollapsed("active", "g1", toggled)).toBe(false);
    expect(threadGroupCollapsed("pinned", "g1", toggled)).toBe(false);
    expect(threadGroupCollapsed("settled", "g1", toggled)).toBe(true);

    // Collapsing g1 in active also collapses it in pinned, without expanding settled
    toggled = toggleSidebarGroupCollapsed(toggled, "active", "g1");
    expect(threadGroupCollapsed("active", "g1", toggled)).toBe(true);
    expect(threadGroupCollapsed("pinned", "g1", toggled)).toBe(true);
    expect(threadGroupCollapsed("settled", "g1", toggled)).toBe(true);

    // Expanding g1 in settled does not affect active/pinned
    toggled = toggleSidebarGroupCollapsed(toggled, "settled", "g1");
    expect(threadGroupCollapsed("settled", "g1", toggled)).toBe(false);
    expect(threadGroupCollapsed("active", "g1", toggled)).toBe(true);

    // pageSettledThreads gathers non-adjacent group members within the page
    const grp = { id: "g-set", name: "Archived Group" };
    const settled = presentSidebarThreads([
      { environmentId: ENV_LOCAL, thread: makeThread("s1", { group: grp, settledOverride: "settled" }) },
      { environmentId: ENV_LOCAL, thread: makeThread("s2", { settledOverride: "settled" }) },
      { environmentId: ENV_LOCAL, thread: makeThread("s3", { group: grp, settledOverride: "settled" }) },
      { environmentId: ENV_LOCAL, thread: makeThread("s4", { group: grp, settledOverride: "settled" }) },
    ]);
    expect(pageSettledThreads(settled, 3).map((e) => e.item.thread.id)).toEqual([
      ThreadId.make("s1"),
      ThreadId.make("s3"),
      ThreadId.make("s2"),
    ]);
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

  test("guards archive against actively running threads via threadRuntimeCanArchive", () => {
    const running = makeThread("running", {
      status: "running",
      activeRunId: RunId.make("run-active"),
      activityRunStatus: "running",
    });
    const runningState = resolveArchiveActionState(presentThreadForStatus(running));
    expect(runningState.canArchive).toBe(false);
    if (!runningState.canArchive) {
      expect(runningState.blockedReason).toContain("running");
    }

    const completed = makeThread("completed", { status: "completed", activeRunId: null });
    expect(resolveArchiveActionState(presentThreadForStatus(completed))).toEqual({
      canArchive: true,
    });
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
  test("renders pinned groups together, filters dismissed PR badges, highlights open PR, and wakes expired snoozes", async () => {
    const nowMs = Date.now();
    const wakeSoonIso = new Date(nowMs + 600).toISOString();
    const group = { id: "grp-1", name: "Release" };

    const runtime = createSidebarTestRuntime([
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
    ]);

    const h = await createVirtualTtyHarness({ runtime, isolateHome: true });

    try {
      const sidebar = await h.mountSurface({
        id: "sidebar",
        kind: "sidebar",
        primary: true,
        cols: 44,
        rows: 26,
        title: "Sidebar",
      });

      await sidebar.waitFor(
        () =>
          /Pinned\s+2\b/.test(sidebar.getScreen()) &&
          sidebar.getScreen().includes("Pinned leader") &&
          sidebar.getScreen().includes("Group sibling"),
        { description: "pinned group and snoozed shelf to render" },
      );

      const beforeWake = sidebar.getScreen();
      expect(beforeWake).toMatch(/Pinned\s+2\b/);
      expect(beforeWake).toContain("Release");
      expect(beforeWake).toContain("Pinned leader");
      expect(beforeWake).toContain("Group sibling");
      expect(beforeWake).toContain("#77+1");
      expect(beforeWake).not.toContain("#88");
      expect(beforeWake).not.toContain("#99");
      expect(beforeWake).toMatch(/Snoozed\s+1\b/);

      // Wait for the hoisted one-shot snooze wake timer to fire without any snapshot update
      await sidebar.waitFor(
        () => !/Snoozed\s+1\b/.test(sidebar.getScreen()) && sidebar.getScreen().includes("Waking soon"),
        { description: "snoozed thread to wake automatically" },
      );

      const afterWake = sidebar.getScreen();
      expect(afterWake).not.toMatch(/Snoozed\s+1\b/);
      expect(afterWake).toContain("Waking soon");
    } finally {
      await h.cleanup();
    }
  });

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

    const h = await createVirtualTtyHarness({ runtime, isolateHome: true });
    h.appState.updatePreferences({ settledExpanded: true });

    try {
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

      // snoozeWakeClock() must advance with wall-clock Date.now() even when no snooze wake timer fired
      const mountClock = ui.snoozeWakeClock();
      await Bun.sleep(25);
      const afterDriftNow = Date.now();
      expect(ui.snoozeWakeClock()).toBeGreaterThanOrEqual(afterDriftNow);
      expect(ui.snoozeWakeClock()).toBeGreaterThan(mountClock);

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

      // Boring mode keeps Pinned and Settled shelves while grouping Active under project folders (Alpha / Beta)
      h.appState.updatePreferences({ boringSidebar: true });
      await sidebar.waitFor(
        () =>
          /Pinned\s+1\b/.test(sidebar.getScreen()) &&
          sidebar.getScreen().includes("Alpha") &&
          sidebar.getScreen().includes("Beta") &&
          /Settled\s+1\b/.test(sidebar.getScreen()),
        { description: "boring sidebar shelves and project folders to render" },
      );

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

  test("DetailsSurface excludes stack-dismissed tombstones and highlights the current open PR", async () => {
    const runtime = createSidebarTestRuntime([
      makeThread("t-details", {
        title: "Details PR test",
        pullRequests: [
          makePrLink(14, { source: "stack-dismissed" }),
          makePrLink(42),
          makePrLink(11, {
            snapshot: {
              title: "Merged PR",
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
          }),
        ],
      }),
    ]);

    const appState = createAppState();
    appState.selectThread(ENV_LOCAL, ThreadId.make("t-details"));
    const h = await createVirtualTtyHarness({ runtime, appState, isolateHome: true });

    try {
      const details = await h.mountSurface({
        id: "details",
        kind: "details",
        floating: true,
        cols: 44,
        rows: 26,
        params: { environmentId: ENV_LOCAL, threadId: ThreadId.make("t-details") },
        title: "Thread Info",
      });

      await details.waitForText("#42");
      const rendered = details.getScreen();
      expect(rendered).toContain("#42");
      expect(rendered).toContain("(+1)");
      expect(rendered).not.toContain("#14");
    } finally {
      await h.cleanup();
    }
  });
});
