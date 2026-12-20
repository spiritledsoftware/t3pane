import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import { formatSurfacePaneTitle } from "../runtime/osc.ts";
import {
  isThreadStatusConnectionPhase,
  isThreadStatusSpinning,
  resolveThreadStatusKind,
  type ThreadStatusKind,
} from "./threadStatus.ts";

export type OscAttentionKind = "approval" | "input";

export interface ThreadOscStatus {
  readonly kind: ThreadStatusKind;
  readonly running: boolean;
  readonly approvalNeeded: boolean;
  readonly userInputNeeded: boolean;
  readonly doneUnread: boolean;
  readonly completedKey: string | null;
}

export interface PerThreadOscState {
  readonly inProgress: boolean;
  readonly attentionKey: string | null;
  readonly lastNotifiedCompletedKey: string | null;
}

export interface OscTrackerState {
  readonly byThreadKey: ReadonlyMap<string, PerThreadOscState>;
}

export interface OscNotificationEvent {
  readonly kind: "approval" | "input" | "completed";
  readonly message: string;
}

export interface StepOscTrackerInput {
  readonly state: OscTrackerState;
  readonly thread: EnvironmentThreadShell | null;
  readonly fallbackTitle: string;
  readonly nowMs?: number;
}

export interface StepOscTrackerResult {
  readonly nextState: OscTrackerState;
  readonly title: string;
  readonly notification: OscNotificationEvent | null;
  readonly status: ThreadOscStatus | null;
}

export interface StepOscTrackerBatchInput {
  readonly state: OscTrackerState;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly nowMs?: number;
  /**
   * When provided, entries belonging to these live environments that are no longer
   * present in `threads` are pruned from `byThreadKey`, while entries for non-live
   * environments are preserved across reconnects.
   */
  readonly pruneEnvironmentIds?: ReadonlySet<string>;
}

export interface StepOscTrackerBatchResult {
  readonly nextState: OscTrackerState;
  readonly notifications: ReadonlyArray<OscNotificationEvent>;
}

export function createOscTrackerState(): OscTrackerState {
  return { byThreadKey: new Map() };
}

function isInProgressKind(kind: ThreadStatusKind): boolean {
  return (
    isThreadStatusSpinning(kind) ||
    kind === "waiting" ||
    isThreadStatusConnectionPhase(kind)
  );
}

function resolveAttentionKey(
  shell: EnvironmentThreadShell,
  attentionKind: OscAttentionKind,
): string {
  const req = shell.source.pendingRuntimeRequest;
  if (req && req.kind !== "auth_refresh" && req.kind !== "dynamic_tool_call") {
    return `${attentionKind}:${req.id}`;
  }
  if (shell.pendingUserInputAt) {
    return `${attentionKind}:user-action:${shell.pendingUserInputAt}`;
  }
  const userActionTask = shell.pendingBackgroundTasks.find((t) => t.needsUserAction === true);
  if (userActionTask) {
    return `${attentionKind}:task:${userActionTask.taskId}`;
  }
  if (shell.pendingSubagentRequest !== null) {
    return `${attentionKind}:subagent:${shell.pendingSubagentRequest}`;
  }
  return `${attentionKind}:`;
}

/**
 * Derive OSC pane-title and notification flags from a presented thread shell,
 * honoring rolled-up subagent approvals/input, `needsUserAction` waits, and
 * `hasUnseenCompletion` suppression rules.
 */
export function deriveThreadOscStatus(
  shell: EnvironmentThreadShell,
  nowMs: number = Date.now(),
): ThreadOscStatus {
  const kind = resolveThreadStatusKind(shell, nowMs);
  const approvalNeeded = kind === "approval";
  const userInputNeeded = kind === "input" || kind === "action";
  const running = isThreadStatusSpinning(kind);
  const stopRequested = shell.source.latestRunStopRequested === true;
  const doneUnread = kind === "done" && !stopRequested;
  const completedKey =
    shell.latestRun?.completedAt != null
      ? `${shell.latestRun.runId}:${shell.latestRun.completedAt}`
      : null;

  return {
    kind,
    running,
    approvalNeeded,
    userInputNeeded,
    doneUnread,
    completedKey,
  };
}

/**
 * Format the OSC 2 pane title for a thread surface (active or pinned).
 */
export function formatThreadOscTitle(
  thread: EnvironmentThreadShell | null,
  fallbackTitle: string,
  nowMs?: number,
): string {
  if (!thread) {
    return formatSurfacePaneTitle({
      running: false,
      approvalNeeded: false,
      userInputNeeded: false,
      doneUnread: false,
      threadTitle: null,
      fallbackTitle,
    });
  }
  const status = deriveThreadOscStatus(thread, nowMs);
  return formatSurfacePaneTitle({
    running: status.running,
    approvalNeeded: status.approvalNeeded,
    userInputNeeded: status.userInputNeeded,
    doneUnread: status.doneUnread,
    threadTitle: thread.title,
    fallbackTitle,
  });
}

function transitionThreadOscState(
  prev: PerThreadOscState | undefined,
  thread: EnvironmentThreadShell,
  status: ThreadOscStatus,
): {
  readonly next: PerThreadOscState;
  readonly notification: OscNotificationEvent | null;
} {
  const nextAttentionKind: OscAttentionKind | null = status.approvalNeeded
    ? "approval"
    : status.userInputNeeded
      ? "input"
      : null;
  const nextAttentionKey =
    nextAttentionKind !== null ? resolveAttentionKey(thread, nextAttentionKind) : null;
  const stopRequested = thread.source.latestRunStopRequested === true;
  const threadLabel = thread.title || "thread";

  // First sighting establishes baseline without firing notifications (matching
  // ThreadNotificationCoordinator.logic.ts:95-99). Record inProgress for both active
  // work and pending attention so answering a request and completing still notifies.
  if (prev === undefined) {
    const baselineInProgress = isInProgressKind(status.kind) || nextAttentionKind !== null;
    const baselineCompletedKey =
      status.kind === "done" && status.completedKey !== null ? status.completedKey : null;
    return {
      next: {
        inProgress: baselineInProgress,
        attentionKey: nextAttentionKey,
        lastNotifiedCompletedKey: baselineCompletedKey,
      },
      notification: null,
    };
  }

  let notification: OscNotificationEvent | null = null;
  let nextLastNotifiedCompletedKey = prev.lastNotifiedCompletedKey;
  let nextInProgress: boolean;

  if (nextAttentionKind !== null) {
    // Preserve/set inProgress while awaiting approval/input so completion still notifies.
    nextInProgress = true;
    if (prev.attentionKey !== nextAttentionKey) {
      notification = {
        kind: nextAttentionKind,
        message: `${nextAttentionKind === "approval" ? "Approval" : "Input"} needed: ${threadLabel}`,
      };
    }
  } else if (isInProgressKind(status.kind)) {
    nextInProgress = true;
  } else {
    const canNotifyCompleted =
      !stopRequested &&
      (status.kind === "done" || (status.kind === "plan" && hasUnseenCompletion(thread))) &&
      prev.inProgress &&
      (status.completedKey === null || status.completedKey !== prev.lastNotifiedCompletedKey);
    if (canNotifyCompleted) {
      notification = {
        kind: "completed",
        message: `Turn completed: ${threadLabel}`,
      };
      nextLastNotifiedCompletedKey = status.completedKey;
    }
    nextInProgress = false;
  }

  return {
    next: {
      inProgress: nextInProgress,
      attentionKey: nextAttentionKey,
      lastNotifiedCompletedKey: nextLastNotifiedCompletedKey,
    },
    notification,
  };
}

/**
 * Pure per-thread OSC title & notification state transition for a single thread.
 */
export function stepOscTracker(input: StepOscTrackerInput): StepOscTrackerResult {
  const { state, thread, fallbackTitle, nowMs } = input;
  if (!thread) {
    return {
      nextState: state,
      title: formatThreadOscTitle(null, fallbackTitle, nowMs),
      notification: null,
      status: null,
    };
  }

  const status = deriveThreadOscStatus(thread, nowMs);
  const title = formatSurfacePaneTitle({
    running: status.running,
    approvalNeeded: status.approvalNeeded,
    userInputNeeded: status.userInputNeeded,
    doneUnread: status.doneUnread,
    threadTitle: thread.title,
    fallbackTitle,
  });

  const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
  const prev = state.byThreadKey.get(key);
  const { next, notification } = transitionThreadOscState(prev, thread, status);

  const unchanged =
    prev !== undefined &&
    prev.inProgress === next.inProgress &&
    prev.attentionKey === next.attentionKey &&
    prev.lastNotifiedCompletedKey === next.lastNotifiedCompletedKey;

  if (unchanged) {
    return { nextState: state, title, notification, status };
  }

  const nextMap = new Map(state.byThreadKey);
  nextMap.set(key, next);
  return {
    nextState: { byThreadKey: nextMap },
    title,
    notification,
    status,
  };
}

/**
 * Step the OSC notification state machine across all listed threads in one pass.
 * Enables background (unselected) threads to notify immediately on completion or
 * attention requests, and avoids stale notifications when switching threads.
 */
export function stepOscTrackerBatch(input: StepOscTrackerBatchInput): StepOscTrackerBatchResult {
  const { state, threads, nowMs, pruneEnvironmentIds } = input;
  let nextMap: Map<string, PerThreadOscState> | null = null;
  const notifications: OscNotificationEvent[] = [];
  const seenKeys = pruneEnvironmentIds ? new Set<string>() : null;

  for (const thread of threads) {
    const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
    seenKeys?.add(key);
    const prev = (nextMap ?? state.byThreadKey).get(key);
    const status = deriveThreadOscStatus(thread, nowMs);
    const { next, notification } = transitionThreadOscState(prev, thread, status);
    if (notification !== null) {
      notifications.push(notification);
    }
    const unchanged =
      prev !== undefined &&
      prev.inProgress === next.inProgress &&
      prev.attentionKey === next.attentionKey &&
      prev.lastNotifiedCompletedKey === next.lastNotifiedCompletedKey;
    if (!unchanged) {
      nextMap ??= new Map(state.byThreadKey);
      nextMap.set(key, next);
    }
  }

  if (pruneEnvironmentIds && seenKeys) {
    for (const key of state.byThreadKey.keys()) {
      if (seenKeys.has(key)) continue;
      const sep = key.indexOf(":");
      const envId = sep >= 0 ? key.slice(0, sep) : "";
      if (pruneEnvironmentIds.has(envId)) {
        nextMap ??= new Map(state.byThreadKey);
        nextMap.delete(key);
      }
    }
  }

  return {
    nextState: nextMap ? { byThreadKey: nextMap } : state,
    notifications,
  };
}
