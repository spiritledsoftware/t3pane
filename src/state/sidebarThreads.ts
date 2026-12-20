import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  resolveThreadWorkingStartedAt,
  threadRuntimeCanArchive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { sortWorkingThreadsBySend } from "@t3tools/client-runtime/state/thread-inbox";
import {
  partitionThreadList,
  type ThreadListSection,
} from "@t3tools/client-runtime/state/thread-list";
import {
  canSnooze,
  effectiveSnoozed,
  isIndefiniteSnooze,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  resolveSettledThreadTimestamp,
  resolveThreadActivityTimestamp,
} from "@t3tools/client-runtime/state/thread-sort";
import {
  resolveThreadCurrentPullRequestLink,
  resolveThreadPullRequestBadge,
  visibleThreadPullRequests,
  type ThreadPullRequestBadge,
} from "@t3tools/client-runtime/thread-pull-requests";
import type {
  EnvironmentId,
  OrchestrationV2ThreadShell,
  ThreadPullRequestLink,
} from "@t3tools/contracts";
import {
  isThreadSettled,
  isThreadStatusSpinning,
  presentThreadForStatus,
  type ThreadStatusContext,
  type ThreadStatusKind,
} from "./threadStatus.ts";

/** Standard 32-bit signed int clamp for JS `setTimeout` (~24.8 days). */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;

export interface SidebarThreadEntry {
  readonly environmentId: EnvironmentId;
  readonly thread: OrchestrationV2ThreadShell;
}

export interface PresentedSidebarThread<T extends SidebarThreadEntry> {
  readonly item: T;
  readonly presented: EnvironmentThreadShell;
}

export interface SidebarThreadPartition<T extends SidebarThreadEntry> {
  readonly pinned: ReadonlyArray<PresentedSidebarThread<T>>;
  readonly active: ReadonlyArray<PresentedSidebarThread<T>>;
  readonly working: ReadonlyArray<PresentedSidebarThread<T>>;
  readonly snoozed: ReadonlyArray<PresentedSidebarThread<T>>;
  readonly settled: ReadonlyArray<PresentedSidebarThread<T>>;
  readonly ordered: ReadonlyArray<PresentedSidebarThread<T>>;
  readonly nextSnoozeWakeAt: string | null;
}

export interface PartitionSidebarThreadsOptions {
  readonly context?: ThreadStatusContext;
  readonly nowMs?: number;
  readonly boringSidebar?: boolean;
}

function presentEntries<T extends SidebarThreadEntry>(
  entries: ReadonlyArray<T>,
  context?: ThreadStatusContext,
): {
  readonly shells: EnvironmentThreadShell[];
  readonly byKey: Map<string, PresentedSidebarThread<T>>;
} {
  const shells: EnvironmentThreadShell[] = [];
  const byKey = new Map<string, PresentedSidebarThread<T>>();
  for (const item of entries) {
    const presented = presentThreadForStatus(item.thread, {
      environmentId: item.environmentId,
      context,
    });
    shells.push(presented);
    byKey.set(threadKey({ environmentId: item.environmentId, threadId: item.thread.id }), {
      item,
      presented,
    });
  }
  return { shells, byKey };
}

function mapPartitioned<T extends SidebarThreadEntry>(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  byKey: ReadonlyMap<string, PresentedSidebarThread<T>>,
): PresentedSidebarThread<T>[] {
  const out: PresentedSidebarThread<T>[] = [];
  for (const shell of shells) {
    const entry = byKey.get(threadKey({ environmentId: shell.environmentId, threadId: shell.id }));
    if (entry) out.push(entry);
  }
  return out;
}

/**
 * Partition and sort listed sidebar threads using `@t3tools/client-runtime`'s
 * `partitionThreadList`:
 * - Pinned: `placePinnedGroups` + `sortPinnedThreadsByOrderKey` + `adjacentGroupMembers`
 * - Active: `sortInboxThreadsByReturn` (shelves mode, groups first) / `sortWorkingThreadsBySend` (boring mode)
 * - Working: `sortWorkingThreadsBySend`
 * - Snoozed: soonest `snoozedUntil` ascending
 * - Settled: `sortSettledThreads` (`settledAt` desc with activity-timestamp fallback)
 */
export function partitionSidebarThreads<T extends SidebarThreadEntry>(
  entries: ReadonlyArray<T>,
  options?: PartitionSidebarThreadsOptions,
): SidebarThreadPartition<T> {
  const nowIso = new Date(options?.nowMs ?? Date.now()).toISOString();
  const boring = options?.boringSidebar === true;
  const { shells, byKey } = presentEntries(entries, options?.context);
  const partitioned = partitionThreadList({
    threads: shells,
    now: nowIso,
    workingShelfEnabled: !boring,
    sortActiveBySend: boring,
  });

  const pinned = mapPartitioned(partitioned.pinnedThreads, byKey);
  const active = mapPartitioned(partitioned.activeThreads, byKey);
  const working = mapPartitioned(partitioned.workingThreads, byKey);
  const snoozed = mapPartitioned(partitioned.snoozedThreads, byKey);
  const settled = mapPartitioned(partitioned.settledThreads, byKey);
  const ordered = mapPartitioned(partitioned.searchableThreads, byKey);

  return {
    pinned,
    active,
    working,
    snoozed,
    settled,
    ordered,
    nextSnoozeWakeAt: partitioned.nextSnoozeWakeAt,
  };
}

/**
 * Sort a flat list of threads for `listedThreads` in `T3UiProvider` so
 * `thread.jump.1..9`, switchers, and sidebar jump hints stay aligned.
 */
export function sortListedThreadsForSidebar<T extends SidebarThreadEntry>(
  entries: ReadonlyArray<T>,
  options?: PartitionSidebarThreadsOptions,
): T[] {
  return partitionSidebarThreads(entries, options).ordered.map((entry) => entry.item);
}

/**
 * Sort threads within a boring-mode project folder by send order
 * (`sortWorkingThreadsBySend`, matching T3 Code's boring mode).
 */
export function sortBoringFolderThreads<T extends SidebarThreadEntry>(
  entries: ReadonlyArray<T>,
  context?: ThreadStatusContext,
): PresentedSidebarThread<T>[] {
  const { shells, byKey } = presentEntries(entries, context);
  return mapPartitioned(sortWorkingThreadsBySend(shells), byKey);
}

/**
 * Resolve the soonest non-indefinite snooze wake ISO timestamp across all
 * effectively snoozed threads, or `null` when nothing is snoozed.
 */
export function resolveNextSnoozeWakeAt(
  entries: ReadonlyArray<SidebarThreadEntry>,
  options?: { readonly context?: ThreadStatusContext; readonly nowMs?: number },
): string | null {
  const nowMs = options?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  let earliestMs = Number.POSITIVE_INFINITY;
  let earliestIso: string | null = null;
  for (const entry of entries) {
    const presented = presentThreadForStatus(entry.thread, {
      environmentId: entry.environmentId,
      context: options?.context,
    });
    if (!effectiveSnoozed(presented, { now: nowIso })) continue;
    const wakeIso = presented.snoozedUntil;
    if (!wakeIso || isIndefiniteSnooze(wakeIso)) continue;
    const wakeMs = Date.parse(wakeIso);
    if (Number.isFinite(wakeMs) && wakeMs > nowMs && wakeMs < earliestMs) {
      earliestMs = wakeMs;
      earliestIso = wakeIso;
    }
  }
  return earliestIso;
}

/**
 * Compute the one-shot `setTimeout` delay in milliseconds until the next snooze
 * wake, clamped to `MAX_TIMER_DELAY_MS`. Returns `null` when nothing is snoozed
 * so callers schedule zero idle timers.
 */
export function computeNextSnoozeWakeDelayMs(
  nextSnoozeWakeAt: string | null,
  nowMs: number = Date.now(),
): number | null {
  if (!nextSnoozeWakeAt || isIndefiniteSnooze(nextSnoozeWakeAt)) return null;
  const wakeMs = Date.parse(nextSnoozeWakeAt);
  if (!Number.isFinite(wakeMs)) return null;
  const remaining = Math.max(0, wakeMs - nowMs);
  return Math.min(remaining, MAX_TIMER_DELAY_MS);
}

/** Collapse key matching `@t3tools/client-runtime/state/thread-groups`'s section scoping. */
export function sidebarGroupCollapseKey(section: ThreadListSection, groupId: string): string {
  return section === "snoozed" || section === "settled" ? `${section}:${groupId}` : groupId;
}

export interface ThreadCurrentPullRequestInfo {
  readonly number: number;
  readonly url: string;
  readonly repository: string;
}

export interface ThreadPullRequestSummary {
  readonly visibleLinks: ReadonlyArray<ThreadPullRequestLink>;
  readonly current: ThreadCurrentPullRequestInfo | null;
  readonly count: number;
  readonly badge: ThreadPullRequestBadge | null;
}

/**
 * Resolve visible PRs and the highlighted current open/top-of-stack PR for a
 * presented thread shell, excluding `stack-dismissed` tombstones.
 */
export function resolveThreadPullRequestSummary(
  presented: Pick<EnvironmentThreadShell, "pullRequests" | "branchPullRequest">,
): ThreadPullRequestSummary {
  const visibleLinks = visibleThreadPullRequests(presented.pullRequests);
  const currentLink = resolveThreadCurrentPullRequestLink(presented.pullRequests);
  if (currentLink !== null) {
    return {
      visibleLinks,
      current: {
        number: currentLink.number,
        url: currentLink.url,
        repository: currentLink.repository,
      },
      count: visibleLinks.length,
      badge: resolveThreadPullRequestBadge(presented.pullRequests),
    };
  }
  const branchPr = presented.branchPullRequest ?? null;
  if (branchPr !== null) {
    return {
      visibleLinks: [],
      current: {
        number: branchPr.number,
        url: branchPr.url,
        repository: branchPr.repository,
      },
      count: 1,
      badge: null,
    };
  }
  return {
    visibleLinks: [],
    current: null,
    count: 0,
    badge: null,
  };
}

export interface SnoozeActionState {
  readonly snoozed: boolean;
  readonly canSnooze: boolean;
  readonly blockedReason: string | null;
}

/**
 * Evaluate whether a thread is currently effectively snoozed (false if woken
 * early by approval/question/failure) and whether it is eligible to be snoozed.
 */
export function resolveSnoozeActionState(
  presented: EnvironmentThreadShell,
  nowMs: number = Date.now(),
): SnoozeActionState {
  const nowIso = new Date(nowMs).toISOString();
  const snoozed = effectiveSnoozed(presented, { now: nowIso });
  const allowed = canSnooze(presented, { now: nowIso });
  if (allowed) {
    return { snoozed, canSnooze: true, blockedReason: null };
  }
  let blockedReason = "Cannot snooze while a turn is starting";
  const req = presented.source.pendingRuntimeRequest;
  if (presented.hasPendingApprovals || (req != null && req.kind !== "user_input")) {
    blockedReason = "Cannot snooze while approval is pending";
  } else if (presented.pendingSubagentRequest != null) {
    blockedReason = "Cannot snooze while a subagent needs attention";
  } else if ((presented.pendingGuestMessageCount ?? 0) > 0) {
    blockedReason = "Cannot snooze with pending guest messages";
  }
  return { snoozed, canSnooze: false, blockedReason };
}

export interface ArchiveActionState {
  readonly canArchive: boolean;
  readonly blockedReason: string | null;
}

/**
 * Guard thread archival against actively running turns (`threadRuntimeCanArchive`).
 */
export function resolveArchiveActionState(
  presented: Pick<EnvironmentThreadShell, "runtime">,
): ArchiveActionState {
  if (threadRuntimeCanArchive(presented.runtime)) {
    return { canArchive: true, blockedReason: null };
  }
  return {
    canArchive: false,
    blockedReason: "Cannot archive while thread is actively running",
  };
}

export type SidebarRowTimeDescriptor =
  | { readonly kind: "duration"; readonly startedAtMs: number }
  | { readonly kind: "relative"; readonly timestampIso: string | null };

/**
 * Resolve the timestamp/duration backing a sidebar row's right-aligned time cell:
 * - Spinning (`working` / `goal` / `preparing`): live duration from
 *   `resolveThreadWorkingStartedAt(presented)` (falling back to `latestRun.startedAt ?? latestRun.requestedAt`)
 * - Waiting (`waiting`): live duration from `presented.latestRun?.completedAt`
 * - Settled: relative time from `resolveSettledThreadTimestamp(presented)` (`settledAt`)
 * - Active / idle / other: relative time from `resolveThreadActivityTimestamp(presented)`
 */
export function resolveSidebarRowTimeDescriptor(
  presented: EnvironmentThreadShell,
  statusKind: ThreadStatusKind,
): SidebarRowTimeDescriptor {
  if (isThreadStatusSpinning(statusKind)) {
    const startedAt =
      resolveThreadWorkingStartedAt(presented) ??
      presented.latestRun?.startedAt ??
      presented.latestRun?.requestedAt ??
      null;
    const startedMs = startedAt ? Date.parse(startedAt) : Number.NaN;
    if (Number.isFinite(startedMs)) {
      return { kind: "duration", startedAtMs: startedMs };
    }
  } else if (statusKind === "waiting") {
    const completedAt = presented.latestRun?.completedAt ?? null;
    const completedMs = completedAt ? Date.parse(completedAt) : Number.NaN;
    if (Number.isFinite(completedMs)) {
      return { kind: "duration", startedAtMs: completedMs };
    }
  }

  if (statusKind === "settled" || isThreadSettled(presented)) {
    return {
      kind: "relative",
      timestampIso: resolveSettledThreadTimestamp(presented),
    };
  }

  return {
    kind: "relative",
    timestampIso: resolveThreadActivityTimestamp(presented),
  };
}
