import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  resolveThreadWorkingStartedAt,
  threadRuntimeCanArchive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  adjacentGroupMembers,
  threadGroupCollapsed,
  toggleThreadGroupCollapse,
} from "@t3tools/client-runtime/state/thread-groups";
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
  visibleThreadPullRequests,
} from "@t3tools/client-runtime/thread-pull-requests";
import type {
  EnvironmentId,
  OrchestrationV2ThreadShell,
  ScopedThreadRef,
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

/**
 * Present a list of raw thread entries once so downstream memos (filters,
 * shelf partitioning, wake clock, row badges) reuse the same presented shells.
 */
export function presentSidebarThreads<T extends SidebarThreadEntry>(
  entries: ReadonlyArray<T>,
  context?: ThreadStatusContext,
): PresentedSidebarThread<T>[] {
  return entries.map((item) => ({
    item,
    presented: presentThreadForStatus(item.thread, {
      environmentId: item.environmentId,
      context,
    }),
  }));
}

function indexPresentedThreads<T extends SidebarThreadEntry>(
  entries: ReadonlyArray<PresentedSidebarThread<T>>,
): {
  readonly shells: EnvironmentThreadShell[];
  readonly byKey: Map<string, PresentedSidebarThread<T>>;
} {
  const shells: EnvironmentThreadShell[] = [];
  const byKey = new Map<string, PresentedSidebarThread<T>>();
  for (const entry of entries) {
    shells.push(entry.presented);
    byKey.set(
      threadKey({ environmentId: entry.item.environmentId, threadId: entry.item.thread.id }),
      entry,
    );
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
 * Partition and sort already-presented sidebar threads using `@t3tools/client-runtime`'s
 * `partitionThreadList`:
 * - Pinned: `placePinnedGroups` + `sortPinnedThreadsByOrderKey` + `adjacentGroupMembers`
 * - Active: `sortInboxThreadsByReturn` (shelves mode, groups first) / `sortWorkingThreadsBySend` (boring mode)
 * - Working: `sortWorkingThreadsBySend` (shelves mode only)
 * - Snoozed: soonest `snoozedUntil` ascending
 * - Settled: `sortSettledThreads` (`settledAt` desc with activity-timestamp fallback)
 */
export function partitionPresentedSidebarThreads<T extends SidebarThreadEntry>(
  entries: ReadonlyArray<PresentedSidebarThread<T>>,
  options?: Pick<PartitionSidebarThreadsOptions, "nowMs" | "boringSidebar">,
): SidebarThreadPartition<T> {
  const nowIso = new Date(options?.nowMs ?? Date.now()).toISOString();
  const boring = options?.boringSidebar === true;
  const { shells, byKey } = indexPresentedThreads(entries);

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
 * Convenience wrapper that presents and partitions raw thread entries.
 */
export function partitionSidebarThreads<T extends SidebarThreadEntry>(
  entries: ReadonlyArray<T>,
  options?: PartitionSidebarThreadsOptions,
): SidebarThreadPartition<T> {
  return partitionPresentedSidebarThreads(
    presentSidebarThreads(entries, options?.context),
    options,
  );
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
 * Page the Settled shelf and gather each page's grouped threads adjacent to one
 * another (mirroring `deriveThreadListShelves` in `@t3tools/client-runtime`).
 */
export function pageSettledThreads<T extends SidebarThreadEntry>(
  settled: ReadonlyArray<PresentedSidebarThread<T>>,
  limit: number,
): ReadonlyArray<PresentedSidebarThread<T>> {
  const sliced = settled.length > limit ? settled.slice(0, limit) : settled;
  const { shells, byKey } = indexPresentedThreads(sliced);
  return mapPartitioned(adjacentGroupMembers(shells), byKey);
}

/**
 * Toggle a thread group's collapsed state using `@t3tools/client-runtime`'s
 * `toggleThreadGroupCollapse` (sharing bare IDs across Pinned/Active and
 * section-scoping Snoozed/Settled).
 */
export function toggleSidebarGroupCollapsed(
  prev: ReadonlySet<string>,
  section: ThreadListSection,
  groupId: string,
): ReadonlySet<string> {
  return new Set(toggleThreadGroupCollapse([...prev], section, groupId));
}

/**
 * Resolve the soonest non-indefinite snooze wake ISO timestamp across already-presented
 * effectively snoozed threads, or `null` when nothing is snoozed.
 */
export function resolveNextSnoozeWakeAtFromPresented<T extends SidebarThreadEntry>(
  entries: ReadonlyArray<PresentedSidebarThread<T>>,
  nowMs: number = Date.now(),
): string | null {
  const nowIso = new Date(nowMs).toISOString();
  let earliestMs = Number.POSITIVE_INFINITY;
  let earliestIso: string | null = null;
  for (const { presented } of entries) {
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
 * Resolve the soonest non-indefinite snooze wake ISO timestamp across all
 * effectively snoozed threads, or `null` when nothing is snoozed.
 */
export function resolveNextSnoozeWakeAt(
  entries: ReadonlyArray<SidebarThreadEntry>,
  options?: { readonly context?: ThreadStatusContext; readonly nowMs?: number },
): string | null {
  return resolveNextSnoozeWakeAtFromPresented(
    presentSidebarThreads(entries, options?.context),
    options?.nowMs,
  );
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

export interface ThreadCurrentPullRequestInfo {
  readonly number: number;
  readonly url: string;
  readonly repository: string;
}

export interface ThreadPullRequestSummary {
  readonly visibleLinks: ReadonlyArray<ThreadPullRequestLink>;
  readonly current: ThreadCurrentPullRequestInfo | null;
  readonly count: number;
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
    };
  }
  return {
    visibleLinks: [],
    current: null,
    count: 0,
  };
}

export type SnoozeActionState =
  | { readonly snoozed: boolean; readonly canSnooze: true }
  | { readonly snoozed: boolean; readonly canSnooze: false; readonly blockedReason: string };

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
  if (canSnooze(presented, { now: nowIso })) {
    return { snoozed, canSnooze: true };
  }
  let blockedReason = "Cannot snooze while a turn is starting";
  if (presented.hasPendingApprovals) {
    blockedReason = "Cannot snooze while approval is pending";
  } else if (presented.source.pendingRuntimeRequest?.kind === "auth_refresh") {
    blockedReason = "Cannot snooze while authentication refresh is pending";
  } else if (presented.pendingSubagentRequest != null) {
    blockedReason = "Cannot snooze while a subagent needs attention";
  } else if ((presented.pendingGuestMessageCount ?? 0) > 0) {
    blockedReason = "Cannot snooze with pending guest messages";
  }
  return { snoozed, canSnooze: false, blockedReason };
}

export type ArchiveActionState =
  | { readonly canArchive: true }
  | { readonly canArchive: false; readonly blockedReason: string };

/**
 * Guard thread archival against actively running turns (`threadRuntimeCanArchive`).
 */
export function resolveArchiveActionState(
  presented: Pick<EnvironmentThreadShell, "runtime">,
): ArchiveActionState {
  if (threadRuntimeCanArchive(presented.runtime)) {
    return { canArchive: true };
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
 * - Spinning (`working` / `goal` / `preparing`): live duration strictly from
 *   `resolveThreadWorkingStartedAt(presented)` (falling back to relative activity
 *   time when no active work start exists, e.g. `preparing` or `remoteWorking`)
 * - Waiting (`waiting`): live duration from `presented.latestRun?.completedAt`
 * - Settled: relative time from `resolveSettledThreadTimestamp(presented)` (`settledAt`)
 * - Active / idle / other: relative time from `resolveThreadActivityTimestamp(presented)`
 */
export function resolveSidebarRowTimeDescriptor(
  presented: EnvironmentThreadShell,
  statusKind: ThreadStatusKind,
): SidebarRowTimeDescriptor {
  if (isThreadStatusSpinning(statusKind)) {
    const startedAt = resolveThreadWorkingStartedAt(presented);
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

export interface SinglePaneSidebarState {
  readonly sidebarVisible: boolean;
  readonly focusedRegion: "sidebar" | "main" | "right";
  readonly rightPanelMaximized: boolean;
}

/**
 * Pure routing helper for toggling or focusing the Sidebar in single-pane mode:
 * - Opening a hidden (or maximized-right-obscured) Sidebar immediately focuses it.
 * - Toggling a visible Sidebar hides it and returns focus to `main` if Sidebar was focused.
 * - Focusing the Sidebar guarantees it is visible and focused.
 */
export function resolveSinglePaneSidebarAction(
  state: SinglePaneSidebarState,
  action: "toggle" | "focus",
): SinglePaneSidebarState {
  if (action === "focus" || !state.sidebarVisible || state.rightPanelMaximized) {
    return {
      sidebarVisible: true,
      focusedRegion: "sidebar",
      rightPanelMaximized: false,
    };
  }
  return {
    sidebarVisible: false,
    focusedRegion: state.focusedRegion === "sidebar" ? "main" : state.focusedRegion,
    rightPanelMaximized: false,
  };
}

export interface ThreadModeBadgeDescriptor {
  readonly label: string;
  readonly tone: "approve" | "insert" | "normal" | "unfocused";
}

/**
 * Resolve the Thread Surface statusline mode badge label and semantic tone.
 * When unfocused (e.g. while navigating the Sidebar), never show an active green
 * `INSERT` badge; render a muted `NORMAL` badge unless an approval is pending.
 */
export function resolveThreadModeBadge(options: {
  readonly focused: boolean;
  readonly composerFocused: boolean;
  readonly hasPendingApproval: boolean;
  readonly pendingMotion: string | null;
}): ThreadModeBadgeDescriptor {
  if (options.hasPendingApproval) {
    return { label: " APPROVE ", tone: "approve" };
  }
  if (!options.focused) {
    return { label: " NORMAL ", tone: "unfocused" };
  }
  if (options.composerFocused) {
    return { label: " INSERT ", tone: "insert" };
  }
  const m = options.pendingMotion;
  return { label: m ? ` NORMAL ${m} ` : " NORMAL ", tone: "normal" };
}

export type GroupedSectionItem<T extends SidebarThreadEntry> =
  | {
      readonly kind: "group";
      readonly id: string;
      readonly groupId: string;
      readonly name: string;
      readonly count: number;
      readonly expanded: boolean;
    }
  | {
      readonly kind: "separator";
      readonly id: string;
      readonly label: string;
    }
  | {
      readonly kind: "thread";
      readonly entry: PresentedSidebarThread<T>;
      readonly indent: 0 | 1;
    };

/**
 * Build grouped section rows for a sidebar shelf, inserting a visual separator
 * whenever ungrouped threads immediately follow a thread group so group
 * membership is unambiguous.
 */
export function buildGroupedSectionItems<T extends SidebarThreadEntry>(
  section: ThreadListSection,
  entries: ReadonlyArray<PresentedSidebarThread<T>>,
  collapsedGroups: ReadonlySet<string>,
): GroupedSectionItem<T>[] {
  const out: GroupedSectionItem<T>[] = [];
  let prevWasGroup = false;
  let i = 0;

  while (i < entries.length) {
    const entry = entries[i]!;
    const group = entry.item.thread.group;
    if (!group) {
      if (prevWasGroup) {
        out.push({
          kind: "separator",
          id: `sep:${section}:ungrouped:${i}`,
          label: section === "active" ? "Threads" : "Ungrouped",
        });
        prevWasGroup = false;
      }
      out.push({
        kind: "thread",
        entry,
        indent: 0,
      });
      i += 1;
      continue;
    }

    let end = i + 1;
    while (end < entries.length && entries[end]!.item.thread.group?.id === group.id) {
      end += 1;
    }
    const members = entries.slice(i, end);
    const expanded = !threadGroupCollapsed(section, group.id, collapsedGroups);
    out.push({
      kind: "group",
      id: `grp:${section}:${group.id}`,
      groupId: group.id,
      name: group.name,
      count: members.length,
      expanded,
    });
    if (expanded) {
      for (const member of members) {
        out.push({
          kind: "thread",
          entry: member,
          indent: 1,
        });
      }
    }
    prevWasGroup = true;
    i = end;
  }

  return out;
}

export function isSelectableSidebarRow(row: { readonly kind: string } | undefined): boolean {
  return row !== undefined && row.kind !== "separator";
}

export function findFirstSelectableRowIndex(
  rows: ReadonlyArray<{ readonly kind: string }>,
): number {
  const idx = rows.findIndex((r) => isSelectableSidebarRow(r));
  return idx >= 0 ? idx : 0;
}

export function findLastSelectableRowIndex(
  rows: ReadonlyArray<{ readonly kind: string }>,
): number {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (isSelectableSidebarRow(rows[i])) return i;
  }
  return 0;
}

/**
 * Step the Sidebar cursor by `delta` (+1 or -1), skipping non-interactive
 * separator rows.
 */
export function stepSelectableRowIndex(
  rows: ReadonlyArray<{ readonly kind: string }>,
  currentIndex: number,
  delta: 1 | -1,
): number {
  if (rows.length === 0) return 0;
  let next = currentIndex + delta;
  while (next >= 0 && next < rows.length) {
    if (isSelectableSidebarRow(rows[next])) return next;
    next += delta;
  }
  return Math.max(0, Math.min(rows.length - 1, currentIndex));
}

/**
 * Resolve the next thread to select after archiving `archived`: prefers the next
 * thread after it in `orderedThreads`, falls back to the immediately preceding
 * thread when archiving the last entry, or returns `null` if no others remain.
 */
export function resolveNextThreadAfterArchive(
  orderedThreads: ReadonlyArray<ScopedThreadRef>,
  archived: ScopedThreadRef,
): ScopedThreadRef | null {
  const idx = orderedThreads.findIndex(
    (t) => t.environmentId === archived.environmentId && t.threadId === archived.threadId,
  );
  if (idx < 0) {
    return (
      orderedThreads.find(
        (t) => !(t.environmentId === archived.environmentId && t.threadId === archived.threadId),
      ) ?? null
    );
  }
  return orderedThreads[idx + 1] ?? orderedThreads[idx - 1] ?? null;
}

export type SidebarUtilityBarMode = "spaced-labels" | "compact-labels" | "icons-only";

/**
 * Choose label density for the Sidebar bottom utility rail given the outer
 * sidebar width and whether it is standalone (no right border), always reserving
 * 1ch left + 1ch right horizontal padding so items never sit flush against the border.
 */
export function resolveSidebarUtilityBarMode(
  width: number,
  standalone: boolean,
): SidebarUtilityBarMode {
  const borderCells = standalone ? 0 : 1;
  const horizontalPadding = 2; // 1ch left + 1ch right
  const innerWidth = width - borderCells - horizontalPadding;
  if (innerWidth >= 28) return "spaced-labels";
  if (innerWidth >= 27) return "compact-labels";
  return "icons-only";
}
