import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import { formatSurfacePaneTitle } from "../runtime/osc.ts";
import {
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
  readonly waiting: boolean;
  readonly completedKey: string | null;
}

export interface PerThreadOscState {
  readonly inProgress: boolean;
  readonly attentionKind: OscAttentionKind | null;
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

export function createOscTrackerState(): OscTrackerState {
  return { byThreadKey: new Map() };
}

function isInProgressKind(kind: ThreadStatusKind): boolean {
  return (
    isThreadStatusSpinning(kind) ||
    kind === "waiting" ||
    kind === "connecting" ||
    kind === "reconnecting" ||
    kind === "offline"
  );
}

/**
 * Derive OSC pane-title and notification flags from a presented thread shell,
 * excluding non-interactive runtime requests (`auth_refresh`, `dynamic_tool_call`)
 * from approval prompts while honoring rolled-up subagent approvals/input,
 * `needsUserAction` waits, and `hasUnseenCompletion` suppression rules.
 */
export function deriveThreadOscStatus(
  shell: EnvironmentThreadShell,
  nowMs: number = Date.now(),
): ThreadOscStatus {
  const ownRequestKind = shell.source.pendingRuntimeRequest?.kind;
  const ownApproval =
    shell.hasPendingApprovals &&
    ownRequestKind !== "auth_refresh" &&
    ownRequestKind !== "dynamic_tool_call";
  const effectiveShell: EnvironmentThreadShell =
    shell.hasPendingApprovals === ownApproval
      ? shell
      : { ...shell, hasPendingApprovals: ownApproval };

  const kind = resolveThreadStatusKind(effectiveShell, nowMs);
  const approvalNeeded = kind === "approval";
  const userInputNeeded = kind === "input" || kind === "action";
  const running = isThreadStatusSpinning(kind);
  const waiting = kind === "waiting";
  const doneUnread = kind === "done";
  const completedKey =
    effectiveShell.latestRun?.completedAt != null
      ? `${effectiveShell.latestRun.runId}:${effectiveShell.latestRun.completedAt}`
      : null;

  return {
    kind,
    running,
    approvalNeeded,
    userInputNeeded,
    doneUnread,
    waiting,
    completedKey,
  };
}

/**
 * Pure per-thread OSC title & notification state transition.
 *
 * State is keyed by `threadKey({ environmentId, threadId })` so switching from
 * a running thread to an idle thread never fires a bogus `"Turn completed"`
 * notification, while a thread transitioning `Working -> Waiting -> Done`
 * preserves its in-progress flag and notifies once when done.
 */
export function stepOscTracker(input: StepOscTrackerInput): StepOscTrackerResult {
  const { state, thread, fallbackTitle, nowMs } = input;
  if (!thread) {
    return {
      nextState: state,
      title: formatSurfacePaneTitle({
        running: false,
        approvalNeeded: false,
        userInputNeeded: false,
        doneUnread: false,
        threadTitle: null,
        fallbackTitle,
      }),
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
  const nextAttentionKind: OscAttentionKind | null = status.approvalNeeded
    ? "approval"
    : status.userInputNeeded
      ? "input"
      : null;

  const threadLabel = thread.title || "thread";
  let notification: OscNotificationEvent | null = null;
  let nextLastNotifiedCompletedKey = prev?.lastNotifiedCompletedKey ?? null;
  let nextInProgress: boolean;

  if (nextAttentionKind !== null) {
    // Preserve inProgress while awaiting approval/input so the turn still notifies once it finishes.
    nextInProgress = prev?.inProgress ?? false;
    if (prev?.attentionKind !== nextAttentionKind) {
      notification = {
        kind: nextAttentionKind,
        message: `${nextAttentionKind === "approval" ? "Approval" : "Input"} needed: ${threadLabel}`,
      };
    }
  } else if (isInProgressKind(status.kind)) {
    nextInProgress = true;
  } else {
    const canNotifyCompleted =
      (status.kind === "done" || (status.kind === "plan" && hasUnseenCompletion(thread))) &&
      prev?.inProgress === true &&
      (status.completedKey === null || status.completedKey !== prev.lastNotifiedCompletedKey);
    if (canNotifyCompleted) {
      notification = {
        kind: "completed",
        message: `Turn completed: ${threadLabel}`,
      };
      nextLastNotifiedCompletedKey = status.completedKey;
    } else if (status.kind === "done" && prev === undefined && status.completedKey !== null) {
      // First observation is already done: record its completion key without notifying.
      nextLastNotifiedCompletedKey = status.completedKey;
    }
    nextInProgress = false;
  }

  const unchanged =
    prev !== undefined &&
    prev.inProgress === nextInProgress &&
    prev.attentionKind === nextAttentionKind &&
    prev.lastNotifiedCompletedKey === nextLastNotifiedCompletedKey;

  if (unchanged) {
    return { nextState: state, title, notification, status };
  }

  const nextMap = new Map(state.byThreadKey);
  nextMap.set(key, {
    inProgress: nextInProgress,
    attentionKind: nextAttentionKind,
    lastNotifiedCompletedKey: nextLastNotifiedCompletedKey,
  });
  return {
    nextState: { byThreadKey: nextMap },
    title,
    notification,
    status,
  };
}
