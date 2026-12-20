import {
  isListedThreadLineage,
  type EnvironmentId,
  type OrchestrationV2ThreadShell,
  type ThreadId,
} from "@t3tools/contracts";

export interface ScopedThreadRef {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export interface ListedThreadCandidate {
  readonly environmentId: EnvironmentId;
  readonly thread: Pick<OrchestrationV2ThreadShell, "id"> & {
    readonly deletedAt?: OrchestrationV2ThreadShell["deletedAt"] | undefined;
    readonly archivedAt?: OrchestrationV2ThreadShell["archivedAt"] | undefined;
    readonly lineage?: OrchestrationV2ThreadShell["lineage"] | null | undefined;
    readonly delegatedFrom?: OrchestrationV2ThreadShell["delegatedFrom"] | null | undefined;
    readonly handoff?: OrchestrationV2ThreadShell["handoff"] | null | undefined;
  };
}

export function scopedThreadKey(environmentId: EnvironmentId, threadId: ThreadId): string {
  return `${environmentId}\u001f${threadId}`;
}

export function isThreadLineageListed(
  lineage: OrchestrationV2ThreadShell["lineage"] | null | undefined,
): boolean {
  return lineage == null ? true : isListedThreadLineage(lineage);
}

/**
 * Filter a multi-environment thread list to top-level threads that belong in the
 * sidebar and pickers: excludes deleted/archived threads, subagents, side chats,
 * workflow steps, remote delegated tasks whose parent is live in a connected
 * environment, and departed handoff copies whose continuation is also listed.
 */
export function filterListedThreads<T extends ListedThreadCandidate>(
  threads: ReadonlyArray<T>,
): T[] {
  const live: T[] = [];
  const liveKeys = new Set<string>();
  for (const entry of threads) {
    if (entry.thread.deletedAt != null || entry.thread.archivedAt != null) continue;
    live.push(entry);
    liveKeys.add(scopedThreadKey(entry.environmentId, entry.thread.id));
  }

  const listed: T[] = [];
  const listedKeys = new Set<string>();
  for (const entry of live) {
    if (!isThreadLineageListed(entry.thread.lineage)) continue;
    const delegatedFrom = entry.thread.delegatedFrom;
    if (
      delegatedFrom != null &&
      liveKeys.has(scopedThreadKey(delegatedFrom.environmentId, delegatedFrom.threadId))
    ) {
      continue;
    }
    listed.push(entry);
    listedKeys.add(scopedThreadKey(entry.environmentId, entry.thread.id));
  }

  // Only hide a departed handoff copy when its continuation is also listed.
  return listed.filter((entry) => {
    const handoff = entry.thread.handoff;
    if (handoff?.state !== "departed") return true;
    return !listedKeys.has(scopedThreadKey(handoff.environmentId, handoff.threadId));
  });
}

/**
 * Resolve an unlisted thread (subagent, side chat, workflow step, or delegated
 * child whose parent is live) to its nearest listed ancestor so the sidebar can
 * highlight the owning row when a child thread is open.
 */
export function resolveListedAncestorRef(
  ref: ScopedThreadRef,
  threads: ReadonlyArray<ListedThreadCandidate>,
): ScopedThreadRef {
  const byKey = new Map<string, ListedThreadCandidate>();
  for (const entry of threads) {
    if (entry.thread.deletedAt != null || entry.thread.archivedAt != null) continue;
    byKey.set(scopedThreadKey(entry.environmentId, entry.thread.id), entry);
  }

  const visited = new Set<string>();
  let current: ScopedThreadRef = ref;
  let entry = byKey.get(scopedThreadKey(current.environmentId, current.threadId));

  while (entry !== undefined) {
    let parent: ScopedThreadRef;
    if (!isThreadLineageListed(entry.thread.lineage)) {
      const parentThreadId = entry.thread.lineage?.parentThreadId ?? null;
      if (parentThreadId === null) return ref;
      parent = { environmentId: entry.environmentId, threadId: parentThreadId };
    } else if (entry.thread.delegatedFrom != null) {
      parent = {
        environmentId: entry.thread.delegatedFrom.environmentId,
        threadId: entry.thread.delegatedFrom.threadId,
      };
      if (!byKey.has(scopedThreadKey(parent.environmentId, parent.threadId))) {
        return current;
      }
    } else {
      return current;
    }

    const currentKey = scopedThreadKey(current.environmentId, current.threadId);
    if (visited.has(currentKey)) return ref;
    visited.add(currentKey);
    current = parent;
    entry = byKey.get(scopedThreadKey(current.environmentId, current.threadId));
  }

  return ref;
}
