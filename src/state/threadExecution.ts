import {
  resolveComposerDispatchMode,
  type ActiveTurnComposerAction,
  type ComposerDispatchMode,
} from "@t3tools/client-runtime/state/composer-dispatch";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
  type ThreadStructure,
} from "@t3tools/client-runtime/state/models";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  findRevertCheckpoint,
  type ThreadCheckpointSummary,
} from "@t3tools/client-runtime/state/thread-checkpoints";
import {
  BACKGROUND_WORK_STOP_RETRY_AFTER_MS,
  deriveRunlessWorkStartedAt,
  deriveThreadActivityRun,
  deriveThreadStructureRuntime,
  isBackgroundWorkStopPending,
  presentRunStop,
  type BackgroundWorkStopRequest,
  type RunStopPresentation,
} from "@t3tools/client-runtime/state/thread-execution";
import {
  threadCanSteer,
  type QueuedThreadRun,
  type ThreadQueueWorkflowState,
} from "@t3tools/client-runtime/state/thread-workflows";
import {
  EnvironmentId,
  isCompactionCommandMessage,
  ThreadId,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type ProviderInteractionMode,
  type RunId,
  type ScopedThreadRef,
} from "@t3tools/contracts";

import {
  isThreadStatusConnectionPhase,
  presentThreadForStatus,
  resolveThreadStatusKind,
  type ResolveThreadStatusOptions,
} from "./threadStatus.ts";

export {
  BACKGROUND_WORK_STOP_RETRY_AFTER_MS,
  isBackgroundWorkStopPending,
  presentRunStop,
  type BackgroundWorkStopRequest,
  type RunStopPresentation,
};

export type ToastLevel = "info" | "success" | "warning" | "error";
export type PushToastFn = (message: string, level: ToastLevel) => void;

// ─── Unified Running Predicate ───────────────────────────────────────────────

/**
 * Unified execution running predicate matching T3 Code:
 * - Covers `preparing`, `starting`, `queued`, `running`, checkpoint-settling `waiting`,
 *   and runless `activityRunStatus` via `threadRuntimeIsActive` on the presented shell.
 * - Parks background-work waits at `idle` (non-running) because `presentThreadForStatus`
 *   preserves `shellRuntime`'s `parkAtIdle` behavior.
 * - Falls back to projection runtime / runless work when no shell is available.
 */
export function isThreadExecutionRunning(
  presented: Pick<EnvironmentThreadShell, "runtime"> | null | undefined,
  projection?: ThreadStructure | null,
): boolean {
  if (presented) {
    return threadRuntimeIsActive(presented.runtime);
  }
  if (projection) {
    if (threadRuntimeIsActive(deriveThreadStructureRuntime(projection))) {
      return true;
    }
    return deriveRunlessWorkStartedAt(projection) !== null;
  }
  return false;
}

/** Convenience wrapper that presents a raw thread shell before checking execution state. */
export function isThreadShellExecutionRunning(
  thread: OrchestrationV2ThreadShell | null | undefined,
  options?: Pick<ResolveThreadStatusOptions, "environmentId" | "context">,
  projection?: ThreadStructure | null,
): boolean {
  if (!thread) {
    return isThreadExecutionRunning(null, projection);
  }
  return isThreadExecutionRunning(presentThreadForStatus(thread, options), projection);
}

/**
 * Whether a thread is actively running AND connected (non-disconnected).
 * Keeps `connecting`, `reconnecting`, and `offline` threads non-spinning per #56.
 */
export function isThreadExecutionLiveRunning(input: {
  readonly presented: EnvironmentThreadShell | null | undefined;
  readonly projection?: ThreadStructure | null;
  readonly nowMs?: number;
}): boolean {
  if (!isThreadExecutionRunning(input.presented, input.projection)) {
    return false;
  }
  if (input.presented) {
    const kind = resolveThreadStatusKind(input.presented, input.nowMs);
    if (isThreadStatusConnectionPhase(kind)) {
      return false;
    }
  }
  return true;
}

// ─── Follow-Up Steering & Queue Downgrade ────────────────────────────────────

/**
 * Whether the active turn on this thread can accept steering input.
 * Delegates to upstream `threadCanSteer`, gating out non-steerable providers,
 * active `/compact` commands / running compactions, and runs with a pending Stop.
 */
export function canThreadSteerActiveRun(
  projection: ThreadStructure | null | undefined,
  presented?: Pick<EnvironmentThreadShell, "runtime"> | null,
): boolean {
  const activeRunId =
    presented?.runtime?.activeRunId ??
    (projection ? deriveThreadStructureRuntime(projection)?.activeRunId : null) ??
    null;
  const activeActivityRun = projection ? deriveThreadActivityRun(projection) : null;
  const activeRun =
    projection && activeRunId !== null
      ? projection.runs.find((run) => run.id === activeRunId)
      : undefined;
  const activeRunMessage =
    projection && activeRun !== undefined
      ? projection.messages.find((message) => message.id === activeRun.userMessageId)
      : undefined;
  const compactRequestIsActive =
    activeRunMessage !== undefined && isCompactionCommandMessage(activeRunMessage);
  const compactionSettled =
    projection?.turnItems.some(
      (item) =>
        item.type === "compaction" &&
        item.runId === activeActivityRun?.runId &&
        (item.status === "completed" ||
          item.status === "failed" ||
          item.status === "interrupted" ||
          item.status === "cancelled"),
    ) ?? false;
  const compactionRunning =
    projection?.turnItems.some(
      (item) =>
        item.type === "compaction" &&
        item.runId !== null &&
        item.runId === activeRunId &&
        item.status === "running",
    ) ?? false;

  return threadCanSteer(projection ?? null, {
    compactCommandIsActive: compactRequestIsActive && !compactionSettled,
    compactionRunning,
    activeRunId,
  });
}

/**
 * Resolves the `startTurn` dispatch mode using upstream `resolveComposerDispatchMode`.
 * When `canSteer` is false (non-steerable provider, active compaction, or pending Stop),
 * steering attempts downgrade cleanly to `"queue"`.
 */
export function resolveThreadComposerDispatchMode(input: {
  readonly running: boolean;
  readonly canSteer: boolean;
  readonly followUpBehavior: ActiveTurnComposerAction;
  readonly steer?: boolean;
  readonly queue?: boolean;
}): ComposerDispatchMode {
  if (!input.running) return "auto";
  if (input.queue) return "queue";
  if (input.steer) {
    return resolveComposerDispatchMode({
      running: true,
      alternateModifier: false,
      activeTurnDefault: "steer",
      canSteer: input.canSteer,
    });
  }
  return resolveComposerDispatchMode({
    running: true,
    alternateModifier: false,
    activeTurnDefault: input.followUpBehavior,
    canSteer: input.canSteer,
  });
}

// ─── Queued Follow-Up Bar & Held-Queue Parity ────────────────────────────────

export type QueuedRunPromotionAction =
  | { readonly kind: "resume"; readonly runId: RunId; readonly label: "send" }
  | {
      readonly kind: "promote";
      readonly queuedRunId: RunId;
      readonly targetRunId: RunId;
      readonly label: "send now" | "steer";
    }
  | { readonly kind: "blocked"; readonly reason: string };

export function isQueuedRunEditable(queued: QueuedThreadRun | null | undefined): boolean {
  return queued != null && queued.context?.guest === undefined;
}

export function resolveQueuedRunPromotionAction(
  workflow: ThreadQueueWorkflowState | null | undefined,
  queued: QueuedThreadRun | null | undefined,
): QueuedRunPromotionAction {
  if (!workflow || !queued) {
    return { kind: "blocked", reason: "No queued follow-up message to steer" };
  }
  if (workflow.canSendNow) {
    return { kind: "resume", runId: queued.run.id, label: "send" };
  }
  if (!workflow.activeRun) {
    return { kind: "blocked", reason: "Queued follow-up cannot be sent right now" };
  }
  if (queued.stopBlocksPromotion) {
    return { kind: "blocked", reason: "Stop is pending — cannot steer queued follow-up" };
  }
  if (queued.startsOwnTurn && !workflow.promoteSkipsCompaction) {
    return { kind: "blocked", reason: "This queued follow-up must start its own turn" };
  }
  if (!workflow.canPromoteToSteer) {
    return { kind: "blocked", reason: "Active turn cannot be steered right now" };
  }
  return {
    kind: "promote",
    queuedRunId: queued.run.id,
    targetRunId: workflow.activeRun.id,
    label: workflow.promoteSkipsCompaction ? "send now" : "steer",
  };
}

export interface QueuedFollowUpBarItem {
  readonly queued: QueuedThreadRun;
  readonly text: string;
  readonly editable: boolean;
  readonly promotionAction: QueuedRunPromotionAction;
  readonly canPromote: boolean;
}

export interface QueuedFollowUpBarState {
  readonly isHeld: boolean;
  readonly canSendNow: boolean;
  readonly totalCount: number;
  readonly items: ReadonlyArray<QueuedFollowUpBarItem>;
}

export function deriveQueuedFollowUpBarState(
  workflow: ThreadQueueWorkflowState | null | undefined,
  maxItems = 3,
): QueuedFollowUpBarState {
  if (!workflow || workflow.queuedRuns.length === 0) {
    return {
      isHeld: false,
      canSendNow: false,
      totalCount: 0,
      items: [],
    };
  }
  const items = workflow.queuedRuns.slice(0, maxItems).map((queued): QueuedFollowUpBarItem => {
    const promotionAction = resolveQueuedRunPromotionAction(workflow, queued);
    return {
      queued,
      text: queued.text,
      editable: isQueuedRunEditable(queued),
      promotionAction,
      canPromote: promotionAction.kind !== "blocked",
    };
  });
  return {
    isHeld: workflow.isHeld,
    canSendNow: workflow.canSendNow,
    totalCount: workflow.queuedRuns.length,
    items,
  };
}

export async function executePromoteOrResumeQueuedRun(input: {
  readonly workflow: ThreadQueueWorkflowState | null | undefined;
  readonly queued: QueuedThreadRun | null | undefined;
  readonly promote: (queuedRunId: RunId, targetRunId: RunId) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly resume: (runId: RunId) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly pushToast: PushToastFn;
}): Promise<boolean> {
  const action = resolveQueuedRunPromotionAction(input.workflow, input.queued);
  if (action.kind === "blocked") {
    input.pushToast(action.reason, "info");
    return false;
  }
  const res =
    action.kind === "resume"
      ? await input.resume(action.runId)
      : await input.promote(action.queuedRunId, action.targetRunId);
  if (res._tag === "Failure") {
    if (!isAtomCommandInterrupted(res)) {
      input.pushToast(
        `Could not send queued follow-up: ${atomCommandFailureMessage(res)}`,
        "error",
      );
    }
    return false;
  }
  input.pushToast(
    action.kind === "resume" ? "Sending queued follow-up now" : "Steering queued follow-up now",
    "info",
  );
  return true;
}

export async function executeCancelQueuedRun(input: {
  readonly runId: RunId;
  readonly cancel: (runId: RunId) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly pushToast: PushToastFn;
}): Promise<boolean> {
  const res = await input.cancel(input.runId);
  if (res._tag === "Failure") {
    if (!isAtomCommandInterrupted(res)) {
      input.pushToast(
        `Could not cancel queued follow-up: ${atomCommandFailureMessage(res)}`,
        "error",
      );
    }
    return false;
  }
  input.pushToast("Cancelled queued follow-up", "info");
  return true;
}

export async function executeEditQueuedRun(input: {
  readonly queued: QueuedThreadRun | null | undefined;
  readonly cancel: (runId: RunId) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly onLoaded: (text: string) => void;
  readonly pushToast: PushToastFn;
}): Promise<boolean> {
  if (!input.queued) {
    input.pushToast("No queued follow-up message to edit", "info");
    return false;
  }
  if (!isQueuedRunEditable(input.queued)) {
    input.pushToast("Guest queued messages cannot be edited", "info");
    return false;
  }
  const res = await input.cancel(input.queued.run.id);
  if (res._tag === "Failure") {
    if (!isAtomCommandInterrupted(res)) {
      input.pushToast(
        `Could not edit queued follow-up: ${atomCommandFailureMessage(res)}`,
        "error",
      );
    }
    return false;
  }
  input.onLoaded(input.queued.text);
  input.pushToast("Loaded queued follow-up into composer", "info");
  return true;
}

export async function executeResumeHeldQueue(input: {
  readonly resume: () => Promise<AtomCommandResult<unknown, unknown>>;
  readonly pushToast: PushToastFn;
}): Promise<boolean> {
  const res = await input.resume();
  if (res._tag === "Failure") {
    if (!isAtomCommandInterrupted(res)) {
      input.pushToast(`Could not resume held queue: ${atomCommandFailureMessage(res)}`, "error");
    }
    return false;
  }
  input.pushToast("Resumed held queue", "info");
  return true;
}

// ─── Stop / Interrupt Parity ─────────────────────────────────────────────────

export interface StopIndicatorState {
  readonly state: "idle" | "running" | "background" | "stopping" | "stopping-background" | "unresponsive";
  readonly label: string | null;
  readonly tone: "muted" | "info" | "warning" | "error";
  readonly canStop: boolean;
  readonly force: boolean;
}

export function deriveStopIndicator(input: {
  readonly runStop: RunStopPresentation | null;
  readonly backgroundStopRequest: BackgroundWorkStopRequest | null;
  readonly threadKey: string | null;
  readonly pendingBackgroundTasks: ReadonlyArray<Pick<OrchestrationV2PendingBackgroundTask, "taskId">>;
  readonly nowMs: number;
  readonly isLiveRunning: boolean;
}): StopIndicatorState {
  const retryExpired =
    input.backgroundStopRequest?.retryAt != null &&
    input.nowMs >= input.backgroundStopRequest.retryAt;
  const bgPending =
    input.threadKey !== null &&
    isBackgroundWorkStopPending(
      input.backgroundStopRequest,
      input.threadKey,
      input.pendingBackgroundTasks,
      retryExpired,
    );

  if (input.runStop?.state === "unresponsive") {
    return {
      state: "unresponsive",
      label: "Force stop",
      tone: "error",
      canStop: true,
      force: true,
    };
  }
  if (input.runStop?.state === "stopping") {
    return {
      state: "stopping",
      label: "Stopping…",
      tone: "warning",
      canStop: false,
      force: false,
    };
  }
  if (bgPending) {
    return {
      state: "stopping-background",
      label: "Stopping…",
      tone: "warning",
      canStop: false,
      force: false,
    };
  }
  if (input.isLiveRunning) {
    return {
      state: "running",
      label: null,
      tone: "info",
      canStop: true,
      force: false,
    };
  }
  if (input.pendingBackgroundTasks.length > 0) {
    return {
      state: "background",
      label: "Stop",
      tone: "warning",
      canStop: true,
      force: false,
    };
  }
  return {
    state: "idle",
    label: null,
    tone: "muted",
    canStop: false,
    force: false,
  };
}

export interface StopThreadTurnResult {
  readonly ok: boolean;
  readonly backgroundStopRequest: BackgroundWorkStopRequest | null;
}

export async function executeStopThreadTurn(input: {
  readonly runStop: RunStopPresentation | null;
  readonly backgroundStopRequest: BackgroundWorkStopRequest | null;
  readonly threadKey: string;
  readonly pendingBackgroundTasks: ReadonlyArray<Pick<OrchestrationV2PendingBackgroundTask, "taskId">>;
  readonly hasActiveRun: boolean;
  readonly nowMs: number;
  readonly interrupt: () => Promise<AtomCommandResult<unknown, unknown>>;
  readonly pushToast: PushToastFn;
}): Promise<StopThreadTurnResult> {
  const retryExpired =
    input.backgroundStopRequest?.retryAt != null &&
    input.nowMs >= input.backgroundStopRequest.retryAt;
  const bgPending = isBackgroundWorkStopPending(
    input.backgroundStopRequest,
    input.threadKey,
    input.pendingBackgroundTasks,
    retryExpired,
  );

  if (input.runStop?.state === "stopping" || bgPending) {
    input.pushToast("Stop already requested", "info");
    return { ok: false, backgroundStopRequest: input.backgroundStopRequest };
  }

  const res = await input.interrupt();
  if (res._tag === "Failure") {
    if (!isAtomCommandInterrupted(res)) {
      input.pushToast(`Stop failed: ${atomCommandFailureMessage(res)}`, "error");
    }
    return { ok: false, backgroundStopRequest: null };
  }

  const isForce = input.runStop?.state === "unresponsive";
  input.pushToast(isForce ? "Force stop requested" : "Interrupt requested", "warning");

  const nextBgRequest: BackgroundWorkStopRequest | null =
    !input.hasActiveRun && input.pendingBackgroundTasks.length > 0
      ? {
          threadKey: input.threadKey,
          taskIds: input.pendingBackgroundTasks.map((task) => task.taskId),
          retryAt: input.nowMs + BACKGROUND_WORK_STOP_RETRY_AFTER_MS,
        }
      : null;

  return { ok: true, backgroundStopRequest: nextBgRequest };
}

// ─── Checkpoint Revert Parity ────────────────────────────────────────────────

type RevertProjection = Pick<OrchestrationV2ThreadProjection, "checkpoints" | "checkpointScopes">;
type RevertCheckpoint = NonNullable<ReturnType<typeof findRevertCheckpoint>>;

export type RevertCheckpointEligibility =
  | {
      readonly eligible: true;
      readonly checkpoint: RevertCheckpoint;
      readonly turnCount: number;
      readonly restoreFiles: boolean;
      readonly confirmMessage: string;
    }
  | {
      readonly eligible: false;
      readonly reason: string;
    };

function buildRevertEligibility(
  checkpoint: RevertCheckpoint,
  turnCount: number,
  label: string,
): RevertCheckpointEligibility {
  const restoreFiles = !checkpoint.conversationOnly && checkpoint.status === "ready";
  const confirmMessage = restoreFiles
    ? `Revert workspace changes back to ${label}?`
    : `Revert conversation back to ${label}? (Files will not be modified.)`;
  return {
    eligible: true,
    checkpoint,
    turnCount,
    restoreFiles,
    confirmMessage,
  };
}

/**
 * Evaluates eligibility for `thread.undo` (reverting the latest turn) using
 * upstream `findRevertCheckpoint`.
 * - Rejects while a turn is running.
 * - Requires a non-stale checkpoint at `turnCount = max(0, latest.checkpointTurnCount - 1)`
 *   (requiring a turn-0 start checkpoint when reverting turn 1).
 * - Sets `restoreFiles: false` for conversation-only or non-ready checkpoints.
 */
export function resolveUndoCheckpointEligibility(input: {
  readonly projection: RevertProjection | null | undefined;
  readonly checkpointSummaries: ReadonlyArray<Pick<ThreadCheckpointSummary, "checkpointTurnCount">>;
  readonly isRunning?: boolean;
}): RevertCheckpointEligibility {
  if (input.isRunning) {
    return {
      eligible: false,
      reason: "Interrupt the current turn before reverting checkpoints.",
    };
  }
  const latest = input.checkpointSummaries[input.checkpointSummaries.length - 1];
  if (!latest) {
    return { eligible: false, reason: "No checkpoint available to revert" };
  }
  const targetTurnCount = Math.max(0, latest.checkpointTurnCount - 1);
  const checkpoint = findRevertCheckpoint(input.projection, targetTurnCount);
  if (!checkpoint) {
    return {
      eligible: false,
      reason:
        targetTurnCount === 0
          ? "No start checkpoint available to revert turn 1"
          : `No eligible checkpoint available for turn ${targetTurnCount}`,
    };
  }
  const label = targetTurnCount === 0 ? "the start of the thread" : `turn ${targetTurnCount}`;
  return buildRevertEligibility(checkpoint, targetTurnCount, label);
}

/**
 * Evaluates eligibility for reverting to a specific timeline checkpoint item
 * using upstream `findRevertCheckpoint`.
 */
export function resolveTimelineCheckpointEligibility(input: {
  readonly projection: RevertProjection | null | undefined;
  readonly checkpointId: string;
  readonly scopeId?: string;
  readonly isRunning?: boolean;
}): RevertCheckpointEligibility {
  if (input.isRunning) {
    return {
      eligible: false,
      reason: "Interrupt the current turn before reverting checkpoints.",
    };
  }
  if (!input.projection) {
    return { eligible: false, reason: "Checkpoint is not available to revert" };
  }
  const matched = input.projection.checkpoints.find(
    (cp) =>
      cp.id === input.checkpointId &&
      (input.scopeId === undefined || cp.scopeId === input.scopeId),
  );
  if (!matched || matched.status === "stale") {
    return { eligible: false, reason: "This checkpoint is stale and cannot be reverted" };
  }
  const turnCount = matched.appRunOrdinal ?? matched.ordinalWithinScope;
  const eligible = findRevertCheckpoint(input.projection, turnCount);
  if (!eligible || eligible.id !== matched.id) {
    return { eligible: false, reason: "This checkpoint is not eligible to revert" };
  }
  const label = turnCount === 0 ? "the start of the thread" : `turn ${turnCount}`;
  return buildRevertEligibility(eligible, turnCount, label);
}

export async function executeRevertCheckpoint(input: {
  readonly eligibility: Extract<RevertCheckpointEligibility, { readonly eligible: true }>;
  readonly revert: (params: {
    readonly turnCount: number;
    readonly checkpointId: string;
    readonly scopeId: string;
    readonly restoreFiles?: boolean;
  }) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly pushToast: PushToastFn;
}): Promise<boolean> {
  const { checkpoint, turnCount, restoreFiles } = input.eligibility;
  const res = await input.revert({
    turnCount,
    checkpointId: checkpoint.id,
    scopeId: checkpoint.scopeId,
    ...(restoreFiles ? {} : { restoreFiles: false }),
  });
  if (res._tag === "Failure") {
    if (!isAtomCommandInterrupted(res)) {
      input.pushToast(`Revert failed: ${atomCommandFailureMessage(res)}`, "error");
    }
    return false;
  }
  input.pushToast(
    restoreFiles ? "Checkpoint reverted" : "Conversation reverted to checkpoint",
    "success",
  );
  return true;
}

// ─── Pinned Split-Pane Targeting & Mode Helpers ──────────────────────────────

export function resolvePinnedSurfaceThreadRef(input: {
  readonly boundThread?: ScopedThreadRef | null;
  readonly surfaceKind?: string;
  readonly surfaceParams?: Readonly<Record<string, string>> | null;
}): ScopedThreadRef | null {
  if (input.boundThread) return input.boundThread;
  if (
    (input.surfaceKind === undefined || input.surfaceKind === "thread") &&
    input.surfaceParams?.environmentId &&
    input.surfaceParams?.threadId
  ) {
    return {
      environmentId: EnvironmentId.make(input.surfaceParams.environmentId),
      threadId: ThreadId.make(input.surfaceParams.threadId),
    };
  }
  return null;
}

export function isPinnedThreadPane(input: {
  readonly boundThread?: ScopedThreadRef | null;
  readonly surfaceKind?: string;
  readonly surfaceParams?: Readonly<Record<string, string>> | null;
}): boolean {
  return resolvePinnedSurfaceThreadRef(input) !== null;
}

/**
 * Only non-pinned thread surfaces viewing the globally active thread may sync
 * their `runtimeMode` / `interactionMode` into global `appState`.
 */
export function shouldSyncGlobalThreadModes(input: {
  readonly isPinnedPane: boolean;
  readonly isPinnedToDifferentThread: boolean;
}): boolean {
  return !input.isPinnedPane && !input.isPinnedToDifferentThread;
}

export function resolveNextInteractionMode(
  current: ProviderInteractionMode,
): ProviderInteractionMode {
  return current === "plan" ? "default" : "plan";
}

export async function executeToggleInteractionMode(input: {
  readonly current: ProviderInteractionMode;
  readonly persistToThread?: (
    next: ProviderInteractionMode,
  ) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly onApplied: (next: ProviderInteractionMode) => void;
  readonly pushToast: PushToastFn;
}): Promise<boolean> {
  const next = resolveNextInteractionMode(input.current);
  if (input.persistToThread) {
    const res = await input.persistToThread(next);
    if (res._tag === "Failure") {
      if (!isAtomCommandInterrupted(res)) {
        input.pushToast(
          `Could not switch interaction mode: ${atomCommandFailureMessage(res)}`,
          "error",
        );
      }
      return false;
    }
  }
  input.onApplied(next);
  input.pushToast(`Interaction mode: ${next}`, "info");
  return true;
}
