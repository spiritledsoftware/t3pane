import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import {
  PROGRAM_STATUS_APP,
  buildOscProgramStatus,
  buildOscProgramStatusClear,
  encodeProgramStatusThreadId,
  formatSurfacePaneTitle,
  sanitizeOsc7501Text,
  type OscProgramStatusReport,
  type ProgramStatusBlockedKind,
  type ProgramStatusState,
} from "../runtime/osc.ts";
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
  if (attentionKind === "approval") {
    if (shell.hasPendingApprovals) {
      return `approval:${req?.id ?? ""}`;
    }
    return "approval:subagent";
  }

  if (shell.hasPendingUserInput) {
    if (req?.kind === "user_input") {
      return `input:${req.id}`;
    }
    if (shell.pendingUserInputAt) {
      return `input:user-action:${shell.pendingUserInputAt}`;
    }
    const userActionTask = shell.pendingBackgroundTasks.find((t) => t.needsUserAction === true);
    if (userActionTask) {
      return `input:task:${userActionTask.taskId}`;
    }
    return "input:";
  }
  return "input:subagent";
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
  // work and pending attention so answering a request and completing still notifies,
  // and record completedKey for any non-in-progress state so silenced/old completions
  // never fire later without a new run.
  if (prev === undefined) {
    const baselineInProgress = isInProgressKind(status.kind) || nextAttentionKind !== null;
    const baselineCompletedKey =
      !baselineInProgress && status.completedKey !== null ? status.completedKey : null;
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
    }
    if (status.completedKey !== null) {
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
      if (pruneEnvironmentIds.has(parseThreadKey(key).environmentId)) {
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

// ─── OSC 7501 Program Status Protocol Derivation & Diffing ──────────────────

/**
 * Default cap on simultaneous child records emitted on the primary pane,
 * comfortably under the OSC 7501 terminal minimum of 64 records per terminal.
 */
export const DEFAULT_MAX_PROGRAM_STATUS_CHILDREN = 48;

export type ProgramStatusActiveState = Exclude<ProgramStatusState, "clear">;

export interface ThreadProgramStatus {
  readonly threadKey: string;
  readonly recordId: string;
  readonly state: ProgramStatusActiveState;
  readonly kind: ProgramStatusBlockedKind | null;
  /** Lower number = higher urgency for workspace root roll-up and child cap selection. */
  readonly priority: number;
  readonly title: string;
  readonly detail: string;
  readonly rootMessage: string;
}

export interface ProgramStatusEmitterState {
  readonly lastRootSequence: string | null;
  readonly lastChildSequences: ReadonlyMap<string, string>;
}

export interface StepProgramStatusResult {
  readonly nextState: ProgramStatusEmitterState;
  readonly sequences: ReadonlyArray<string>;
}

export function createProgramStatusEmitterState(): ProgramStatusEmitterState {
  return {
    lastRootSequence: null,
    lastChildSequences: new Map(),
  };
}

function compactSnippet(input: string | null | undefined, maxBytes = 120): string {
  if (!input) return "";
  const cleaned = sanitizeOsc7501Text(input, maxBytes + 4);
  if (!cleaned) return "";
  if (Buffer.byteLength(cleaned, "utf8") <= maxBytes) return cleaned;
  const clipped = sanitizeOsc7501Text(cleaned, Math.max(1, maxBytes - 3));
  return clipped ? `${clipped}...` : "";
}

/**
 * Derive an OSC 7501 Program Status view for a single presented thread shell.
 */
export function deriveThreadProgramStatus(
  shell: EnvironmentThreadShell,
  nowMs: number = Date.now(),
): ThreadProgramStatus {
  const key = threadKey({ environmentId: shell.environmentId, threadId: shell.id });
  const recordId = encodeProgramStatusThreadId(shell.environmentId, shell.id);
  const title = sanitizeOsc7501Text(shell.title || "Thread", 192) || "Thread";
  const kind = resolveThreadStatusKind(shell, nowMs);
  const stopRequested = shell.source.latestRunStopRequested === true;

  switch (kind) {
    case "approval":
      return {
        threadKey: key,
        recordId,
        state: "blocked",
        kind: "permission",
        priority: 0,
        title,
        detail: "Approval needed",
        rootMessage: `Approval needed: ${title}`,
      };
    case "input": {
      const isAuth = shell.source.pendingRuntimeRequest?.userOnly === true;
      const detail = isAuth ? "Auth needed" : "Input needed";
      return {
        threadKey: key,
        recordId,
        state: "blocked",
        kind: isAuth ? "auth" : "question",
        priority: 0,
        title,
        detail,
        rootMessage: `${detail}: ${title}`,
      };
    }
    case "action":
      return {
        threadKey: key,
        recordId,
        state: "blocked",
        kind: "question",
        priority: 0,
        title,
        detail: "Action needed",
        rootMessage: `Action needed: ${title}`,
      };
    case "request":
      return {
        threadKey: key,
        recordId,
        state: "blocked",
        kind: "permission",
        priority: 0,
        title,
        detail: "Guest request",
        rootMessage: `Guest request: ${title}`,
      };
    case "plan":
      return {
        threadKey: key,
        recordId,
        state: "blocked",
        kind: "permission",
        priority: 1,
        title,
        detail: "Plan ready for review",
        rootMessage: `Plan ready: ${title}`,
      };
    case "failed": {
      const errSnippet = compactSnippet(shell.runtime?.lastError, 120);
      return {
        threadKey: key,
        recordId,
        state: "error",
        kind: null,
        priority: 2,
        title,
        detail: errSnippet ? `Failed: ${errSnippet}` : "Failed",
        rootMessage: errSnippet ? `Failed: ${title} — ${errSnippet}` : `Failed: ${title}`,
      };
    }
    case "limited":
      return {
        threadKey: key,
        recordId,
        state: "error",
        kind: null,
        priority: 2,
        title,
        detail: "Usage limit reached",
        rootMessage: `Usage limit reached: ${title}`,
      };
    case "offline":
      return {
        threadKey: key,
        recordId,
        state: "error",
        kind: null,
        priority: 2,
        title,
        detail: "Environment offline",
        rootMessage: `Environment offline: ${title}`,
      };
    case "working":
      return {
        threadKey: key,
        recordId,
        state: "working",
        kind: null,
        priority: 3,
        title,
        detail: "Working",
        rootMessage: title,
      };
    case "goal": {
      const objective = compactSnippet(shell.goal?.objective, 120);
      return {
        threadKey: key,
        recordId,
        state: "working",
        kind: null,
        priority: 3,
        title,
        detail: objective ? `Goal: ${objective}` : "Running goal",
        rootMessage: objective ? `${title} — ${objective}` : title,
      };
    }
    case "preparing":
      return {
        threadKey: key,
        recordId,
        state: "working",
        kind: null,
        priority: 3,
        title,
        detail: "Setting up",
        rootMessage: `Setting up: ${title}`,
      };
    case "waiting": {
      const subCount = shell.runningSubagentCount ?? 0;
      const detail =
        subCount > 0
          ? `Waiting on ${subCount} ${subCount === 1 ? "subagent" : "subagents"}`
          : "Waiting on background work";
      const rootMessage =
        subCount > 0
          ? `${title} (${subCount} ${subCount === 1 ? "subagent" : "subagents"})`
          : `Waiting: ${title}`;
      return {
        threadKey: key,
        recordId,
        state: "working",
        kind: null,
        priority: 3,
        title,
        detail,
        rootMessage,
      };
    }
    case "connecting":
      return {
        threadKey: key,
        recordId,
        state: "working",
        kind: null,
        priority: 3,
        title,
        detail: "Connecting",
        rootMessage: `Connecting: ${title}`,
      };
    case "reconnecting":
      return {
        threadKey: key,
        recordId,
        state: "working",
        kind: null,
        priority: 3,
        title,
        detail: "Reconnecting",
        rootMessage: `Reconnecting: ${title}`,
      };
    case "done":
      if (stopRequested) {
        return {
          threadKey: key,
          recordId,
          state: "idle",
          kind: null,
          priority: 5,
          title,
          detail: "",
          rootMessage: "",
        };
      }
      return {
        threadKey: key,
        recordId,
        state: "done",
        kind: null,
        priority: 4,
        title,
        detail: "Completed",
        rootMessage: `Completed: ${title}`,
      };
    case "woke":
      return {
        threadKey: key,
        recordId,
        state: "done",
        kind: null,
        priority: 4,
        title,
        detail: "Snooze ended",
        rootMessage: `Snooze ended: ${title}`,
      };
    case "idle":
    case "settled":
    case "snoozed":
      return {
        threadKey: key,
        recordId,
        state: "idle",
        kind: null,
        priority: 5,
        title,
        detail: "",
        rootMessage: "",
      };
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

/**
 * Build the OSC 7501 root report for a single-thread surface (such as a pinned thread split pane).
 */
export function buildSingleThreadProgramStatusReport(
  thread: EnvironmentThreadShell | null,
  nowMs?: number,
): OscProgramStatusReport {
  if (!thread) {
    return { state: "idle", app: PROGRAM_STATUS_APP };
  }
  const derived = deriveThreadProgramStatus(thread, nowMs);
  if (derived.state === "idle") {
    return { state: "idle", app: PROGRAM_STATUS_APP };
  }
  return {
    state: derived.state,
    ...(derived.kind ? { kind: derived.kind } : {}),
    app: PROGRAM_STATUS_APP,
    msg: derived.rootMessage,
  };
}

function diffProgramStatusEmission(
  prev: ProgramStatusEmitterState,
  nextRootSequence: string,
  desiredChildren: ReadonlyMap<string, string>,
): StepProgramStatusResult {
  const sequences: string[] = [];
  let changed = false;

  // Emit root first so newly created child records inherit `app=t3pane` from root.
  if (nextRootSequence !== prev.lastRootSequence) {
    sequences.push(nextRootSequence);
    changed = true;
  }

  for (const prevId of prev.lastChildSequences.keys()) {
    if (!desiredChildren.has(prevId)) {
      const clearSeq = buildOscProgramStatusClear(prevId);
      if (clearSeq) sequences.push(clearSeq);
      changed = true;
    }
  }

  for (const [id, seq] of desiredChildren) {
    if (prev.lastChildSequences.get(id) !== seq) {
      sequences.push(seq);
      changed = true;
    }
  }

  if (!changed) {
    return { nextState: prev, sequences: [] };
  }

  return {
    nextState: {
      lastRootSequence: nextRootSequence,
      lastChildSequences: desiredChildren,
    },
    sequences,
  };
}

/**
 * Step the OSC 7501 emitter for a dedicated single-thread pane (e.g., pinned thread split).
 */
export function stepSingleThreadProgramStatus(input: {
  readonly state: ProgramStatusEmitterState;
  readonly thread: EnvironmentThreadShell | null;
  readonly nowMs?: number;
}): StepProgramStatusResult {
  const rootSeq = buildOscProgramStatus(
    buildSingleThreadProgramStatusReport(input.thread, input.nowMs),
  );
  return diffProgramStatusEmission(input.state, rootSeq, new Map());
}

/**
 * Step the OSC 7501 emitter for the primary `t3pane` surface across all listed threads:
 * - 0 non-idle threads: root reports `idle`, all previous child records are cleared.
 * - 1 non-idle thread: root reports that thread directly, all previous child records are cleared.
 * - 2+ non-idle threads: root rolls up the highest-priority thread (tie-breaking toward
 *   `activeThreadKey`), and each non-idle thread (up to `maxChildRecords`) gets a child
 *   record inheriting `app=t3pane` from root.
 */
export function stepWorkspaceProgramStatus(input: {
  readonly state: ProgramStatusEmitterState;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly activeThreadKey?: string | null;
  readonly nowMs?: number;
  readonly maxChildRecords?: number;
}): StepProgramStatusResult {
  const maxChildren = Math.max(
    0,
    input.maxChildRecords ?? DEFAULT_MAX_PROGRAM_STATUS_CHILDREN,
  );
  const nonIdle: Array<{ readonly derived: ThreadProgramStatus; readonly index: number }> = [];

  for (let i = 0; i < input.threads.length; i++) {
    const derived = deriveThreadProgramStatus(input.threads[i]!, input.nowMs);
    if (derived.state !== "idle") {
      nonIdle.push({ derived, index: i });
    }
  }

  if (nonIdle.length === 0) {
    const rootSeq = buildOscProgramStatus({ state: "idle", app: PROGRAM_STATUS_APP });
    return diffProgramStatusEmission(input.state, rootSeq, new Map());
  }

  nonIdle.sort((a, b) => {
    if (a.derived.priority !== b.derived.priority) {
      return a.derived.priority - b.derived.priority;
    }
    const aActive = input.activeThreadKey != null && a.derived.threadKey === input.activeThreadKey;
    const bActive = input.activeThreadKey != null && b.derived.threadKey === input.activeThreadKey;
    if (aActive !== bActive) {
      return aActive ? -1 : 1;
    }
    return a.index - b.index;
  });

  const lead = nonIdle[0]!.derived;

  if (nonIdle.length === 1) {
    const rootSeq = buildOscProgramStatus({
      state: lead.state,
      ...(lead.kind ? { kind: lead.kind } : {}),
      app: PROGRAM_STATUS_APP,
      msg: lead.rootMessage,
    });
    return diffProgramStatusEmission(input.state, rootSeq, new Map());
  }

  const otherCount = nonIdle.length - 1;
  const rootSeq = buildOscProgramStatus({
    state: lead.state,
    ...(lead.kind ? { kind: lead.kind } : {}),
    app: PROGRAM_STATUS_APP,
    msg: `${lead.rootMessage} (+${otherCount} more)`,
  });

  const desiredChildren = new Map<string, string>();
  const capped = nonIdle.slice(0, maxChildren);
  for (const { derived } of capped) {
    const childSeq = buildOscProgramStatus({
      state: derived.state,
      ...(derived.kind ? { kind: derived.kind } : {}),
      id: derived.recordId,
      title: derived.title,
      msg: derived.detail,
    });
    if (childSeq) {
      desiredChildren.set(derived.recordId, childSeq);
    }
  }

  return diffProgramStatusEmission(input.state, rootSeq, desiredChildren);
}
