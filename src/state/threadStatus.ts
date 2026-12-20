import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import {
  backgroundWorkHoldsCompletion,
  backgroundWorkNeedsUserAction,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import { UNICODE_ICONS, type TuiIcons } from "../ui/theme/icons.ts";

export interface ThreadStatusBadge {
  readonly icon: string;
  readonly label: string;
  readonly tone: "info" | "warning" | "indigo" | "error" | "success" | "guest" | "muted";
  readonly urgent: boolean;
}

/**
 * Whether a thread has running subagents or awaited background work that holds
 * completion, matching T3 Code's `backgroundWorkHoldsCompletion` plus live
 * `runningSubagentCount`.
 */
export function isThreadWaitingOnBackgroundWork(
  thread: Pick<OrchestrationV2ThreadShell, "pendingBackgroundTasks" | "runningSubagentCount">,
): boolean {
  return (
    backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? []) ||
    (thread.runningSubagentCount ?? 0) > 0
  );
}

function isThreadRunActive(
  thread: Pick<OrchestrationV2ThreadShell, "activeRunId" | "activityRunStatus" | "status">,
): boolean {
  const effectiveStatus = thread.activityRunStatus ?? thread.status;
  return Boolean(
    thread.activeRunId ||
      effectiveStatus === "running" ||
      effectiveStatus === "starting" ||
      effectiveStatus === "preparing" ||
      effectiveStatus === "queued",
  );
}

/**
 * Resolve the sidebar/header status badge for a thread shell, matching T3 Code
 * GUI precedence: pending requests/user actions > active run (or blocked wait)
 * > failed/limited > waiting on subagents/background work > snoozed/woke >
 * settled > actionable proposed plan > unread completion > idle.
 */
export function resolveThreadStatusBadge(
  thread: OrchestrationV2ThreadShell,
  icons: TuiIcons = UNICODE_ICONS,
  nowMs: number = Date.now(),
): ThreadStatusBadge {
  const request = thread.pendingRuntimeRequest;
  if (request && request.kind !== "auth_refresh") {
    if (request.kind === "user_input") {
      return { icon: icons.question, label: "Input", tone: "indigo", urgent: true };
    }
    return { icon: icons.warning, label: "Approval", tone: "warning", urgent: true };
  }
  if (backgroundWorkNeedsUserAction(thread.pendingBackgroundTasks ?? [])) {
    return { icon: icons.question, label: "Needs you", tone: "indigo", urgent: true };
  }
  if ((thread.pendingGuestMessageCount ?? 0) > 0) {
    return { icon: icons.guest, label: "Request", tone: "guest", urgent: true };
  }
  if (isThreadRunActive(thread)) {
    if (thread.blockedOnThreadWait) {
      return { icon: icons.queued, label: "Waiting", tone: "muted", urgent: false };
    }
    const effectiveStatus = thread.activityRunStatus ?? thread.status;
    const label = thread.goal
      ? "Goal"
      : effectiveStatus === "preparing"
        ? "Setting up"
        : "Working";
    return { icon: thread.goal ? icons.goal : icons.running, label, tone: "info", urgent: false };
  }
  if (thread.status === "failed" || thread.lastError) {
    if (thread.usageLimitResetAt || thread.lastErrorClass === "usage_limit") {
      return { icon: icons.warning, label: "Limited", tone: "warning", urgent: true };
    }
    return { icon: icons.error, label: "Failed", tone: "error", urgent: true };
  }
  if (
    thread.status === "waiting" ||
    thread.blockedOnThreadWait ||
    isThreadWaitingOnBackgroundWork(thread)
  ) {
    return { icon: icons.queued, label: "Waiting", tone: "muted", urgent: false };
  }
  if (thread.snoozedUntil) {
    const wakeMs = DateTime.toEpochMillis(thread.snoozedUntil);
    if (wakeMs > nowMs) {
      return { icon: icons.snoozed, label: "Snoozed", tone: "muted", urgent: false };
    }
    return { icon: icons.schedule, label: "Woke", tone: "info", urgent: true };
  }
  if (thread.settledAt || thread.settledOverride === "settled") {
    return { icon: icons.done, label: "Settled", tone: "muted", urgent: false };
  }
  if (thread.hasActionableProposedPlan) {
    return { icon: icons.plan, label: "Needs you", tone: "indigo", urgent: true };
  }
  // Check unread completion
  const lastVisitMs = thread.lastVisitedAt ? DateTime.toEpochMillis(thread.lastVisitedAt) : 0;
  const completedMs = thread.latestRunCompletedAt
    ? DateTime.toEpochMillis(thread.latestRunCompletedAt)
    : 0;
  if (completedMs > lastVisitMs && completedMs > 0) {
    return { icon: icons.done, label: "Done", tone: "success", urgent: false };
  }
  return { icon: icons.idle, label: "Idle", tone: "muted", urgent: false };
}

/** Whether a resolved status badge represents an actively spinning turn. */
export function isThreadBadgeSpinning(badge: Pick<ThreadStatusBadge, "label">): boolean {
  return badge.label === "Working" || badge.label === "Goal" || badge.label === "Setting up";
}

/** Whether a thread is actively running a turn that should render with a live spinner. */
export function isThreadActivelySpinning(
  thread: OrchestrationV2ThreadShell,
  nowMs?: number,
): boolean {
  return isThreadBadgeSpinning(resolveThreadStatusBadge(thread, UNICODE_ICONS, nowMs));
}

/** Whether a thread's status label should be rendered on Line 2 of a sidebar row. */
export function shouldShowSidebarStatusLabel(
  badge: Pick<ThreadStatusBadge, "label" | "urgent">,
): boolean {
  return (
    badge.urgent ||
    badge.label === "Working" ||
    badge.label === "Goal" ||
    badge.label === "Setting up" ||
    badge.label === "Waiting"
  );
}

/**
 * Whether a thread belongs in the sidebar Working shelf (matching T3 Code's
 * `isThreadWorking`): actively executing or waiting on subagents / awaited
 * background work, and not needing user attention or failed.
 */
export function isThreadInWorkingShelf(
  thread: OrchestrationV2ThreadShell,
  nowMs?: number,
): boolean {
  const badge = resolveThreadStatusBadge(thread, UNICODE_ICONS, nowMs);
  return isThreadBadgeSpinning(badge) || badge.label === "Waiting";
}
