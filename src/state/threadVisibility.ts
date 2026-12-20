import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  isListedThreadLineage,
  type EnvironmentId,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";

export interface ListedThreadScope {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly projectId?: ProjectId | null | undefined;
}

export interface ListedThreadCandidate {
  readonly environmentId: EnvironmentId;
  readonly thread: Pick<OrchestrationV2ThreadShell, "id"> & {
    readonly projectId?: ProjectId | null | undefined;
    readonly deletedAt?: OrchestrationV2ThreadShell["deletedAt"] | undefined;
    readonly archivedAt?: OrchestrationV2ThreadShell["archivedAt"] | undefined;
    readonly lineage?: OrchestrationV2ThreadShell["lineage"] | null | undefined;
    readonly delegatedFrom?: OrchestrationV2ThreadShell["delegatedFrom"] | null | undefined;
    readonly handoff?: OrchestrationV2ThreadShell["handoff"] | null | undefined;
  };
}

export function isThreadLineageListed(
  lineage: OrchestrationV2ThreadShell["lineage"] | null | undefined,
): boolean {
  return lineage == null ? true : isListedThreadLineage(lineage);
}

function matchesScope(
  entry: ListedThreadCandidate,
  scope?: ListedThreadScope,
): boolean {
  if (scope?.environmentId && entry.environmentId !== scope.environmentId) return false;
  if (scope?.projectId && entry.thread.projectId !== scope.projectId) return false;
  return true;
}

function isDelegatedUnderLiveParent(
  entry: ListedThreadCandidate,
  liveKeys: ReadonlySet<string>,
): boolean {
  const delegatedFrom = entry.thread.delegatedFrom;
  return delegatedFrom != null && liveKeys.has(threadKey(delegatedFrom));
}

/**
 * Filter a multi-environment thread list to top-level threads that belong in the
 * sidebar and pickers: excludes deleted/archived threads, subagents, side chats,
 * workflow steps, remote delegated tasks whose parent is live in a connected
 * environment, and departed handoff copies whose continuation is also listed
 * within the same scope.
 */
export function filterListedThreads<T extends ListedThreadCandidate>(
  threads: ReadonlyArray<T>,
  scope?: ListedThreadScope,
): T[] {
  const live: T[] = [];
  const liveKeys = new Set<string>();
  for (const entry of threads) {
    if (entry.thread.deletedAt != null || entry.thread.archivedAt != null) continue;
    live.push(entry);
    liveKeys.add(threadKey({ environmentId: entry.environmentId, threadId: entry.thread.id }));
  }

  const listed: T[] = [];
  const listedKeys = new Set<string>();
  for (const entry of live) {
    if (!isThreadLineageListed(entry.thread.lineage)) continue;
    if (isDelegatedUnderLiveParent(entry, liveKeys)) continue;
    if (!matchesScope(entry, scope)) continue;
    listed.push(entry);
    listedKeys.add(threadKey({ environmentId: entry.environmentId, threadId: entry.thread.id }));
  }

  // Only hide a departed handoff copy when its continuation is also listed in this scope.
  return listed.filter((entry) => {
    const handoff = entry.thread.handoff;
    if (handoff?.state !== "departed") return true;
    return !listedKeys.has(threadKey(handoff));
  });
}

/**
 * Resolve an unlisted thread (subagent, side chat, workflow step, delegated
 * child whose parent is live, or departed handoff copy whose continuation is
 * listed in scope) to its nearest listed ancestor/continuation so the sidebar
 * highlights the owning row when a child or departed thread is open.
 */
export function resolveListedAncestorRef(
  ref: ScopedThreadRef,
  threads: ReadonlyArray<ListedThreadCandidate>,
  scope?: ListedThreadScope,
): ScopedThreadRef {
  const byKey = new Map<string, ListedThreadCandidate>();
  const liveKeys = new Set<string>();
  for (const entry of threads) {
    if (entry.thread.deletedAt != null || entry.thread.archivedAt != null) continue;
    const key = threadKey({ environmentId: entry.environmentId, threadId: entry.thread.id });
    byKey.set(key, entry);
    liveKeys.add(key);
  }

  const visited = new Set<string>();
  let current: ScopedThreadRef = ref;
  let entry = byKey.get(threadKey(current));

  while (entry !== undefined) {
    let next: ScopedThreadRef;
    if (!isThreadLineageListed(entry.thread.lineage)) {
      const parentThreadId = entry.thread.lineage?.parentThreadId ?? null;
      if (parentThreadId === null) return ref;
      next = { environmentId: entry.environmentId, threadId: parentThreadId };
    } else if (entry.thread.delegatedFrom != null) {
      const parent: ScopedThreadRef = {
        environmentId: entry.thread.delegatedFrom.environmentId,
        threadId: entry.thread.delegatedFrom.threadId,
      };
      if (!byKey.has(threadKey(parent))) return current;
      next = parent;
    } else if (entry.thread.handoff?.state === "departed") {
      const continuation: ScopedThreadRef = {
        environmentId: entry.thread.handoff.environmentId,
        threadId: entry.thread.handoff.threadId,
      };
      const target = byKey.get(threadKey(continuation));
      if (
        !target ||
        !matchesScope(target, scope) ||
        !isThreadLineageListed(target.thread.lineage) ||
        isDelegatedUnderLiveParent(target, liveKeys)
      ) {
        return current;
      }
      next = continuation;
    } else {
      return current;
    }

    const currentKey = threadKey(current);
    if (visited.has(currentKey)) return ref;
    visited.add(currentKey);
    current = next;
    entry = byKey.get(threadKey(current));
  }

  return ref;
}

/**
 * Step to the next (+1) or previous (-1) listed thread relative to `current`.
 * When `current` is an unlisted child or departed copy, resolves its listed
 * ancestor first so navigation continues smoothly from the highlighted row.
 */
export function stepListedThread<T extends ListedThreadCandidate>(
  list: ReadonlyArray<T>,
  current: ScopedThreadRef | null,
  delta: 1 | -1,
  allThreads: ReadonlyArray<ListedThreadCandidate> = list,
): T | null {
  if (list.length === 0) return null;
  if (!current) return delta === 1 ? list[0]! : list[list.length - 1]!;
  const resolved = resolveListedAncestorRef(current, allThreads);
  const idx = list.findIndex(
    (entry) =>
      entry.environmentId === resolved.environmentId && entry.thread.id === resolved.threadId,
  );
  if (idx < 0) return delta === 1 ? list[0]! : list[list.length - 1]!;
  return list[(idx + delta + list.length) % list.length] ?? null;
}
