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
  type ProviderInteractionMode,
  type RunId,
  type ScopedThreadRef,
} from "@t3tools/contracts";

import {
  isThreadStatusConnectionPhase,
  resolveThreadStatusKind,
} from "./threadStatus.ts";

export {
  BACKGROUND_WORK_STOP_RETRY_AFTER_MS,
  presentRunStop,
  type BackgroundWorkStopRequest,
  type RunStopPresentation,
};

export type ToastLevel = "info" | "success" | "warning" | "error";
export type PushToastFn = (message: string, level: ToastLevel) => void;

/**
 * Shared RPC command runner that checks `res._tag === "Failure"`, suppresses toasts
 * when interrupted, and formats error messages with `atomCommandFailureMessage`.
 */
export async function runCheckedAtomCommand<A>(input: {
  readonly execute: () => Promise<AtomCommandResult<A, unknown>>;
  readonly errorPrefix: string;
  readonly pushToast: PushToastFn;
}): Promise<
  { readonly ok: true; readonly value: A } | { readonly ok: false; readonly errorMessage: string | null }
> {
  const res = await input.execute();
  if (res._tag === "Failure") {
    if (isAtomCommandInterrupted(res)) {
      return { ok: false, errorMessage: null };
    }
    const errorMessage = atomCommandFailureMessage(res);
    input.pushToast(`${input.errorPrefix}: ${errorMessage}`, "error");
    return { ok: false, errorMessage };
  }
  return { ok: true, value: res.value };
}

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
  const targetRunId = activeRunId ?? activeActivityRun?.runId ?? null;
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
    targetRunId !== null &&
    (projection?.turnItems.some(
      (item) =>
        item.type === "compaction" &&
        item.runId === targetRunId &&
        (item.status === "completed" ||
          item.status === "failed" ||
          item.status === "interrupted" ||
          item.status === "cancelled"),
    ) ??
      false);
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

/**
 * Derives queued follow-up bar presentation from `queueWorkflow`.
 * Preserves `isHeld` and `canSendNow` even when `queuedRuns` is empty (e.g. a queue
 * held on delegated completion or notification runs).
 */
export function deriveQueuedFollowUpBarState(
  workflow: ThreadQueueWorkflowState | null | undefined,
  maxItems = 3,
): QueuedFollowUpBarState {
  if (!workflow) {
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
  readonly promote: (
    queuedRunId: RunId,
    targetRunId: RunId,
  ) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly resume: (runId: RunId) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly pushToast: PushToastFn;
}): Promise<boolean> {
  const action = resolveQueuedRunPromotionAction(input.workflow, input.queued);
  if (action.kind === "blocked") {
    input.pushToast(action.reason, "info");
    return false;
  }
  const res = await runCheckedAtomCommand({
    execute: () =>
      action.kind === "resume"
        ? input.resume(action.runId)
        : input.promote(action.queuedRunId, action.targetRunId),
    errorPrefix: "Could not send queued follow-up",
    pushToast: input.pushToast,
  });
  if (!res.ok) return false;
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
  const res = await runCheckedAtomCommand({
    execute: () => input.cancel(input.runId),
    errorPrefix: "Could not cancel queued follow-up",
    pushToast: input.pushToast,
  });
  if (!res.ok) return false;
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
  const queued = input.queued;
  const res = await runCheckedAtomCommand({
    execute: () => input.cancel(queued.run.id),
    errorPrefix: "Could not edit queued follow-up",
    pushToast: input.pushToast,
  });
  if (!res.ok) return false;
  input.onLoaded(queued.text);
  input.pushToast("Loaded queued follow-up into composer", "info");
  return true;
}

export async function executeResumeHeldQueue(input: {
  readonly resume: () => Promise<AtomCommandResult<unknown, unknown>>;
  readonly pushToast: PushToastFn;
}): Promise<boolean> {
  const res = await runCheckedAtomCommand({
    execute: input.resume,
    errorPrefix: "Could not resume held queue",
    pushToast: input.pushToast,
  });
  if (!res.ok) return false;
  input.pushToast("Resumed held queue", "info");
  return true;
}

// ─── Stop / Interrupt Parity ─────────────────────────────────────────────────

/**
 * Drops a background-only Stop presentation once its background work has cleared
 * (matching `useThreadLifecycle.tsx`).
 */
export function resolveEffectiveRunStop(
  runStop: RunStopPresentation | null,
  pendingBackgroundTasks: ReadonlyArray<Pick<OrchestrationV2PendingBackgroundTask, "taskId">>,
): RunStopPresentation | null {
  if (runStop === null) return null;
  if (runStop.background && pendingBackgroundTasks.length === 0) return null;
  return runStop;
}

/** Shared helper wrapping `isBackgroundWorkStopPending` with `retryAt` expiry check. */
export function isBackgroundStopActive(
  request: BackgroundWorkStopRequest | null,
  threadKey: string | null,
  pendingBackgroundTasks: ReadonlyArray<Pick<OrchestrationV2PendingBackgroundTask, "taskId">>,
  nowMs: number,
): boolean {
  if (threadKey === null || request === null) return false;
  const retryExpired = request.retryAt !== null && nowMs >= request.retryAt;
  return isBackgroundWorkStopPending(request, threadKey, pendingBackgroundTasks, retryExpired);
}

export interface StopIndicatorState {
  readonly state:
    | "idle"
    | "running"
    | "background"
    | "stopping"
    | "stopping-background"
    | "unresponsive";
  readonly label: string | null;
  readonly tone: "muted" | "info" | "warning" | "error";
  readonly canStop: boolean;
  readonly force: boolean;
}

export function deriveStopIndicator(input: {
  readonly runStop: RunStopPresentation | null;
  readonly canForceStop?: boolean;
  readonly backgroundStopRequest: BackgroundWorkStopRequest | null;
  readonly threadKey: string | null;
  readonly pendingBackgroundTasks: ReadonlyArray<Pick<OrchestrationV2PendingBackgroundTask, "taskId">>;
  readonly nowMs: number;
  readonly isLiveRunning: boolean;
}): StopIndicatorState {
  const effectiveRunStop = resolveEffectiveRunStop(input.runStop, input.pendingBackgroundTasks);
  const bgPending = isBackgroundStopActive(
    input.backgroundStopRequest,
    input.threadKey,
    input.pendingBackgroundTasks,
    input.nowMs,
  );

  if (effectiveRunStop?.state === "unresponsive") {
    if (input.canForceStop === true) {
      return {
        state: "unresponsive",
        label: "Force stop",
        tone: "error",
        canStop: true,
        force: true,
      };
    }
    return {
      state: "stopping",
      label: "Stopping…",
      tone: "warning",
      canStop: false,
      force: false,
    };
  }
  if (effectiveRunStop?.state === "stopping") {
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

export interface ForceStopOutcome {
  readonly outcome?: string;
  readonly sharedWithThreadIds?: ReadonlyArray<string>;
}

export async function executeStopThreadTurn(input: {
  readonly runStop: RunStopPresentation | null;
  readonly canForceStop?: boolean;
  readonly backgroundStopRequest: BackgroundWorkStopRequest | null;
  readonly threadKey: string;
  readonly pendingBackgroundTasks: ReadonlyArray<Pick<OrchestrationV2PendingBackgroundTask, "taskId">>;
  readonly isRunning: boolean;
  readonly hasActiveRun: boolean;
  readonly nowMs: number;
  readonly onArmBackgroundStop?: (request: BackgroundWorkStopRequest | null) => void;
  readonly interrupt: () => Promise<AtomCommandResult<unknown, unknown>>;
  readonly forceStop?: (runId: RunId) => Promise<AtomCommandResult<ForceStopOutcome, unknown>>;
  readonly pushToast: PushToastFn;
}): Promise<boolean> {
  const effectiveRunStop = resolveEffectiveRunStop(input.runStop, input.pendingBackgroundTasks);
  const bgPending = isBackgroundStopActive(
    input.backgroundStopRequest,
    input.threadKey,
    input.pendingBackgroundTasks,
    input.nowMs,
  );

  if (effectiveRunStop?.state === "unresponsive") {
    if (!input.canForceStop || !input.forceStop) {
      input.pushToast("Stop already requested", "info");
      return false;
    }
    const forceRes = await runCheckedAtomCommand({
      execute: () => input.forceStop!(effectiveRunStop.runId),
      errorPrefix: "Could not force stop the agent",
      pushToast: input.pushToast,
    });
    if (!forceRes.ok) return false;
    const outcome = forceRes.value?.outcome;
    if (outcome === "releasing") {
      input.pushToast("Turn stopped; the agent is still shutting down", "info");
    } else if (outcome === "shared") {
      input.pushToast("Turn stopped; the agent process kept running", "info");
    } else {
      input.pushToast("Force stop requested", "warning");
    }
    return true;
  }

  if (effectiveRunStop?.state === "stopping" || bgPending) {
    input.pushToast("Stop already requested", "info");
    return false;
  }

  if (
    !input.isRunning &&
    !input.hasActiveRun &&
    input.pendingBackgroundTasks.length === 0 &&
    effectiveRunStop === null
  ) {
    return false;
  }

  const stoppingBackgroundWork = !input.hasActiveRun && input.pendingBackgroundTasks.length > 0;
  const taskIds = stoppingBackgroundWork
    ? input.pendingBackgroundTasks.map((task) => task.taskId)
    : [];
  if (stoppingBackgroundWork) {
    input.onArmBackgroundStop?.({
      threadKey: input.threadKey,
      taskIds,
      retryAt: null,
    });
  }

  const res = await runCheckedAtomCommand({
    execute: input.interrupt,
    errorPrefix: "Stop failed",
    pushToast: input.pushToast,
  });
  if (!res.ok) {
    if (stoppingBackgroundWork) {
      input.onArmBackgroundStop?.(null);
    }
    return false;
  }

  if (stoppingBackgroundWork) {
    input.onArmBackgroundStop?.({
      threadKey: input.threadKey,
      taskIds,
      retryAt: input.nowMs + BACKGROUND_WORK_STOP_RETRY_AFTER_MS,
    });
  }
  input.pushToast("Interrupt requested", "warning");
  return true;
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
  worktreePath: string | null,
): RevertCheckpointEligibility {
  // The server refuses file restore outside an isolated worktree (`worktreePath === null`).
  const restoreFiles =
    worktreePath !== null && !checkpoint.conversationOnly && checkpoint.status === "ready";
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
 * - Sets `restoreFiles: false` for local checkouts (`worktreePath === null`),
 *   conversation-only checkpoints, or non-ready checkpoints.
 */
export function resolveUndoCheckpointEligibility(input: {
  readonly projection: RevertProjection | null | undefined;
  readonly checkpointSummaries: ReadonlyArray<Pick<ThreadCheckpointSummary, "checkpointTurnCount">>;
  readonly worktreePath: string | null;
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
  return buildRevertEligibility(checkpoint, targetTurnCount, label, input.worktreePath);
}

/**
 * Evaluates eligibility for reverting a timeline `checkpoint` row (captured after Turn `K >= 1`).
 * Reverting Turn `K` rolls back to `targetTurnCount = K - 1` so Turn `K` is discarded
 * (requiring a turn-0 start checkpoint when reverting Turn 1).
 */
export function resolveTimelineCheckpointEligibility(input: {
  readonly projection: RevertProjection | null | undefined;
  readonly checkpointId: string;
  readonly scopeId?: string;
  readonly worktreePath: string | null;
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
  const completedTurn = matched.appRunOrdinal ?? matched.ordinalWithinScope;
  if (completedTurn < 1) {
    return { eligible: false, reason: "This checkpoint is not eligible to revert" };
  }
  // Verify the row's own checkpoint is in the main revertible scope, then target K - 1.
  const ownCheck = findRevertCheckpoint(input.projection, completedTurn);
  if (!ownCheck || ownCheck.id !== matched.id) {
    return { eligible: false, reason: "This checkpoint is not eligible to revert" };
  }
  const targetTurnCount = completedTurn - 1;
  const targetCheckpoint = findRevertCheckpoint(input.projection, targetTurnCount);
  if (!targetCheckpoint) {
    return {
      eligible: false,
      reason:
        targetTurnCount === 0
          ? "No start checkpoint available to revert turn 1"
          : `No eligible checkpoint available for turn ${targetTurnCount}`,
    };
  }
  const label = targetTurnCount === 0 ? "the start of the thread" : `turn ${targetTurnCount}`;
  return buildRevertEligibility(targetCheckpoint, targetTurnCount, label, input.worktreePath);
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
  const res = await runCheckedAtomCommand({
    execute: () =>
      input.revert({
        turnCount,
        checkpointId: checkpoint.id,
        scopeId: checkpoint.scopeId,
        ...(restoreFiles ? {} : { restoreFiles: false }),
      }),
    errorPrefix: "Revert failed",
    pushToast: input.pushToast,
  });
  if (!res.ok) return false;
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
    const res = await runCheckedAtomCommand({
      execute: () => input.persistToThread!(next),
      errorPrefix: "Could not switch interaction mode",
      pushToast: input.pushToast,
    });
    if (!res.ok) return false;
  }
  input.onApplied(next);
  input.pushToast(`Interaction mode: ${next}`, "info");
  return true;
}
