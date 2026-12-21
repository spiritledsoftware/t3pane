import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  deriveProviderSubagentStatus,
  deriveRunlessWorkStartedAt,
  deriveThreadPendingBackgroundTasks,
  deriveThreadStructureRuntime,
} from "@t3tools/client-runtime/state/thread-execution";
import { effectiveSnoozed, hasUnseenRunFailure } from "@t3tools/client-runtime/state/thread-settled";
import type { OrchestrationV2ThreadProjection, RunId } from "@t3tools/contracts";
import { backgroundWorkNeedsUserAction } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import {
  PROGRAM_STATUS_APP,
  PROGRAM_STATUS_MAX_TITLE_BYTES,
  buildOscProgramStatus,
  sanitizeOsc7501Text,
  type OscProgramStatusReport,
  type ProgramStatusBlockedKind,
  type ProgramStatusState,
} from "../runtime/osc.ts";
import type { SurfaceKind } from "./appState.ts";
import {
  isThreadSettled,
  resolveThreadStatusKind,
  type RolledUpSubagentInputKind,
  type ThreadStatusKind,
} from "./threadStatus.ts";

export type ProgramStatusActiveState = Exclude<ProgramStatusState, "clear">;

export const PROGRAM_STATUS_PRIORITY = {
  blockedLive: 0,
  blockedPlan: 1,
  error: 2,
  working: 3,
  done: 4,
  idle: 5,
} as const;

export type ProgramStatusPriority =
  (typeof PROGRAM_STATUS_PRIORITY)[keyof typeof PROGRAM_STATUS_PRIORITY];

export interface ThreadProgramStatus {
  readonly threadKey: string;
  readonly state: ProgramStatusActiveState;
  readonly kind: ProgramStatusBlockedKind | null;
  /** Lower number = higher urgency for workspace root roll-up. */
  readonly priority: ProgramStatusPriority;
  readonly title: string;
  readonly rootMessage: string;
}

export interface ProgramStatusEmitterState {
  readonly lastRootSequence: string | null;
}

export interface StepProgramStatusResult {
  readonly nextState: ProgramStatusEmitterState;
  readonly sequences: ReadonlyArray<string>;
}

export interface DeriveThreadProgramStatusOptions {
  readonly nowMs?: number;
  readonly pendingSubagentInputKinds?: ReadonlyMap<string, RolledUpSubagentInputKind>;
}

export interface LinkedProjectionProgramStatusOptions {
  readonly connectionError?: unknown;
  readonly fallbackTitle?: string;
  /** True when the watched linked pane observed active work before transitioning to `completed`. */
  readonly notifyCompletion?: boolean;
}

const IDLE_ROOT_REPORT: OscProgramStatusReport = {
  state: "idle",
  app: PROGRAM_STATUS_APP,
};

const LIVE_RUN_STATUSES = new Set(["preparing", "queued", "starting", "running", "waiting"]);

/** Whether a surface kind owns OSC 7501 program status emission and teardown clearing. */
export function supportsProgramStatusSurface(kind: SurfaceKind): boolean {
  return kind === "single-shell" || kind === "thread";
}

export function createProgramStatusEmitterState(): ProgramStatusEmitterState {
  return { lastRootSequence: null };
}

function compactSnippet(input: string | null | undefined, maxBytes = 120): string {
  if (!input) return "";
  const cleaned = sanitizeOsc7501Text(input, maxBytes + 4);
  if (!cleaned) return "";
  if (Buffer.byteLength(cleaned, "utf8") <= maxBytes) return cleaned;
  const clipped = sanitizeOsc7501Text(cleaned, Math.max(1, maxBytes - 3));
  return clipped ? `${clipped}...` : "";
}

function formatSubagentCount(count: number): string {
  return `${count} ${count === 1 ? "subagent" : "subagents"}`;
}

function makeThreadProgramStatus(
  key: string,
  title: string,
  state: ProgramStatusActiveState,
  priority: ProgramStatusPriority,
  rootMessage: string,
  kind: ProgramStatusBlockedKind | null = null,
): ThreadProgramStatus {
  return { threadKey: key, state, kind, priority, title, rootMessage };
}

function makeIdleThreadProgramStatus(key: string, title: string): ThreadProgramStatus {
  return makeThreadProgramStatus(key, title, "idle", PROGRAM_STATUS_PRIORITY.idle, "");
}

/**
 * Matches upstream `failureEdgeAt`: when `latestRun.status === "failed"`, date the failure
 * via `hasUnseenRunFailure`; otherwise date a runtime/session failure strictly by
 * `runtime.updatedAt` (never an unrelated earlier completed run).
 */
function hasVisitedAfterRuntimeFailure(shell: EnvironmentThreadShell): boolean {
  if (shell.latestRun?.status === "failed") {
    return !hasUnseenRunFailure(shell);
  }
  if (!shell.lastVisitedAt) return false;
  const failureTimestamp = shell.runtime?.updatedAt ?? null;
  if (!failureTimestamp) return false;
  const failedAtMs = Date.parse(failureTimestamp);
  const visitedAtMs = Date.parse(shell.lastVisitedAt);
  if (Number.isNaN(failedAtMs) || Number.isNaN(visitedAtMs)) return false;
  return visitedAtMs >= failedAtMs;
}

const SETTLED_SUPPRESSED_KINDS: ReadonlySet<ThreadStatusKind> = new Set([
  "limited",
  "failed",
  "offline",
  "plan",
  "done",
  "woke",
]);

/**
 * Derive an OSC 7501 Program Status view for a single presented thread shell.
 *
 * Honors snoozed, settled, stop-requested, and visited failure/usage-limit suppression
 * so old or explicitly dismissed threads never stick in `error`/`blocked` or mask
 * active `working` progress.
 */
export function deriveThreadProgramStatus(
  shell: EnvironmentThreadShell,
  options: DeriveThreadProgramStatusOptions | number = {},
): ThreadProgramStatus {
  const nowMs = typeof options === "number" ? options : (options.nowMs ?? Date.now());
  const pendingSubagentInputKinds =
    typeof options === "number" ? undefined : options.pendingSubagentInputKinds;
  const nowIso = new Date(nowMs).toISOString();
  const key = threadKey({ environmentId: shell.environmentId, threadId: shell.id });
  const title = sanitizeOsc7501Text(shell.title || "Thread", PROGRAM_STATUS_MAX_TITLE_BYTES) || "Thread";

  // `effectiveSnoozed` already returns false when a new approval, question, or failure wakes the thread.
  if (effectiveSnoozed(shell, { now: nowIso })) {
    return makeIdleThreadProgramStatus(key, title);
  }

  const kind = resolveThreadStatusKind(shell, nowMs);
  if (isThreadSettled(shell) && SETTLED_SUPPRESSED_KINDS.has(kind)) {
    return makeIdleThreadProgramStatus(key, title);
  }

  const stopRequested = shell.source.latestRunStopRequested === true;

  switch (kind) {
    case "approval":
      return makeThreadProgramStatus(
        key,
        title,
        "blocked",
        PROGRAM_STATUS_PRIORITY.blockedLive,
        `Approval needed: ${title}`,
        "permission",
      );
    case "input": {
      if (shell.hasPendingUserInput) {
        const isAuth = shell.source.pendingRuntimeRequest?.userOnly === true;
        return makeThreadProgramStatus(
          key,
          title,
          "blocked",
          PROGRAM_STATUS_PRIORITY.blockedLive,
          `${isAuth ? "Auth needed" : "Input needed"}: ${title}`,
          isAuth ? "auth" : "question",
        );
      }
      const subKind = pendingSubagentInputKinds?.get(key) ?? "question";
      if (subKind === "auth") {
        return makeThreadProgramStatus(
          key,
          title,
          "blocked",
          PROGRAM_STATUS_PRIORITY.blockedLive,
          `Auth needed: ${title}`,
          "auth",
        );
      }
      if (subKind === "action") {
        return makeThreadProgramStatus(
          key,
          title,
          "blocked",
          PROGRAM_STATUS_PRIORITY.blockedLive,
          `Action needed: ${title}`,
        );
      }
      return makeThreadProgramStatus(
        key,
        title,
        "blocked",
        PROGRAM_STATUS_PRIORITY.blockedLive,
        `Input needed: ${title}`,
        "question",
      );
    }
    case "action":
      // `action` (`waitsOnlyOnUserAction`) has no question prompt to answer; omit `kind`.
      return makeThreadProgramStatus(
        key,
        title,
        "blocked",
        PROGRAM_STATUS_PRIORITY.blockedLive,
        `Action needed: ${title}`,
      );
    case "request":
      return makeThreadProgramStatus(
        key,
        title,
        "blocked",
        PROGRAM_STATUS_PRIORITY.blockedLive,
        `Guest request: ${title}`,
        "permission",
      );
    case "plan":
      return makeThreadProgramStatus(
        key,
        title,
        "blocked",
        PROGRAM_STATUS_PRIORITY.blockedPlan,
        `Plan ready: ${title}`,
        "permission",
      );
    case "failed": {
      if (hasVisitedAfterRuntimeFailure(shell)) {
        return makeIdleThreadProgramStatus(key, title);
      }
      const errSnippet = compactSnippet(shell.runtime?.lastError, 120);
      return makeThreadProgramStatus(
        key,
        title,
        "error",
        PROGRAM_STATUS_PRIORITY.error,
        errSnippet ? `Failed: ${title} — ${errSnippet}` : `Failed: ${title}`,
      );
    }
    case "limited":
      if (hasVisitedAfterRuntimeFailure(shell)) {
        return makeIdleThreadProgramStatus(key, title);
      }
      return makeThreadProgramStatus(
        key,
        title,
        "error",
        PROGRAM_STATUS_PRIORITY.error,
        `Usage limit reached: ${title}`,
      );
    case "offline":
      return makeThreadProgramStatus(
        key,
        title,
        "error",
        PROGRAM_STATUS_PRIORITY.error,
        `Environment offline: ${title}`,
      );
    case "working":
      return makeThreadProgramStatus(key, title, "working", PROGRAM_STATUS_PRIORITY.working, title);
    case "goal": {
      const objective = compactSnippet(shell.goal?.objective, 120);
      return makeThreadProgramStatus(
        key,
        title,
        "working",
        PROGRAM_STATUS_PRIORITY.working,
        objective ? `${title} — ${objective}` : title,
      );
    }
    case "preparing":
      return makeThreadProgramStatus(
        key,
        title,
        "working",
        PROGRAM_STATUS_PRIORITY.working,
        `Setting up: ${title}`,
      );
    case "waiting": {
      const subCount = shell.runningSubagentCount ?? 0;
      return makeThreadProgramStatus(
        key,
        title,
        "working",
        PROGRAM_STATUS_PRIORITY.working,
        subCount > 0 ? `${title} (${formatSubagentCount(subCount)})` : `Waiting: ${title}`,
      );
    }
    case "connecting":
      return makeThreadProgramStatus(
        key,
        title,
        "working",
        PROGRAM_STATUS_PRIORITY.working,
        `Connecting: ${title}`,
      );
    case "reconnecting":
      return makeThreadProgramStatus(
        key,
        title,
        "working",
        PROGRAM_STATUS_PRIORITY.working,
        `Reconnecting: ${title}`,
      );
    case "done":
      if (stopRequested) {
        return makeIdleThreadProgramStatus(key, title);
      }
      return makeThreadProgramStatus(
        key,
        title,
        "done",
        PROGRAM_STATUS_PRIORITY.done,
        `Completed: ${title}`,
      );
    case "woke":
      return makeThreadProgramStatus(
        key,
        title,
        "done",
        PROGRAM_STATUS_PRIORITY.done,
        `Snooze ended: ${title}`,
      );
    case "idle":
    case "settled":
    case "snoozed":
      return makeIdleThreadProgramStatus(key, title);
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

function linkCardStillAsks(
  askedAt: DateTime.Utc,
  movedOnAt: DateTime.Utc | null,
): boolean {
  return movedOnAt === null || !DateTime.isGreaterThan(movedOnAt, askedAt);
}

function hasPendingAuthCardInProjection(projection: OrchestrationV2ThreadProjection): boolean {
  const liveRunIds = new Set<RunId>();
  let latestCompletedRunRequestedAt: DateTime.Utc | null = null;
  for (const run of projection.runs) {
    if (LIVE_RUN_STATUSES.has(run.status)) {
      liveRunIds.add(run.id);
    } else if (run.status === "completed") {
      if (
        latestCompletedRunRequestedAt === null ||
        DateTime.isGreaterThan(run.requestedAt, latestCompletedRunRequestedAt)
      ) {
        latestCompletedRunRequestedAt = run.requestedAt;
      }
    }
  }

  let latestUserMessageAt: DateTime.Utc | null = null;
  for (const message of projection.messages) {
    if (message.role !== "user") continue;
    if (latestUserMessageAt === null || DateTime.isGreaterThan(message.createdAt, latestUserMessageAt)) {
      latestUserMessageAt = message.createdAt;
    }
  }

  for (const item of projection.turnItems) {
    if (item.nodeId === null || item.status !== "waiting") continue;
    if (item.type === "secret_request" && item.runId !== null && liveRunIds.has(item.runId)) {
      return true;
    }
    if (item.type === "link_request") {
      const askedAt = item.startedAt ?? item.updatedAt;
      if (
        linkCardStillAsks(askedAt, latestUserMessageAt) &&
        linkCardStillAsks(askedAt, latestCompletedRunRequestedAt)
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Derive an OSC 7501 root report from a peer-linked `OrchestrationV2ThreadProjection`
 * (used by popped-out remote delegated subagent split panes with `viaEnvironmentId`).
 */
export function buildProjectionProgramStatusReport(
  projection: OrchestrationV2ThreadProjection | null,
  options: LinkedProjectionProgramStatusOptions = {},
): OscProgramStatusReport {
  const title =
    sanitizeOsc7501Text(
      projection?.thread.title || options.fallbackTitle || "Linked thread",
      PROGRAM_STATUS_MAX_TITLE_BYTES,
    ) || "Linked thread";

  if (options.connectionError != null) {
    return {
      state: "error",
      app: PROGRAM_STATUS_APP,
      msg: `Peer link disconnected: ${title}`,
    };
  }

  if (!projection) return IDLE_ROOT_REPORT;

  let hasApproval = false;
  let hasQuestion = false;
  for (const req of projection.runtimeRequests) {
    if (req.status !== "pending") continue;
    if (req.kind === "auth_refresh" || req.kind === "dynamic_tool_call") continue;
    if (req.kind === "user_input") {
      hasQuestion = true;
    } else {
      hasApproval = true;
    }
  }

  if (hasApproval) {
    return {
      state: "blocked",
      kind: "permission",
      app: PROGRAM_STATUS_APP,
      msg: `Approval needed: ${title}`,
    };
  }
  if (hasPendingAuthCardInProjection(projection)) {
    return {
      state: "blocked",
      kind: "auth",
      app: PROGRAM_STATUS_APP,
      msg: `Auth needed: ${title}`,
    };
  }
  if (hasQuestion) {
    return {
      state: "blocked",
      kind: "question",
      app: PROGRAM_STATUS_APP,
      msg: `Input needed: ${title}`,
    };
  }

  const pendingBackground = deriveThreadPendingBackgroundTasks(projection, null);
  if (backgroundWorkNeedsUserAction(pendingBackground)) {
    return {
      state: "blocked",
      app: PROGRAM_STATUS_APP,
      msg: `Action needed: ${title}`,
    };
  }

  const runtime = deriveThreadStructureRuntime(projection);
  if (runtime?.status === "failed") {
    if (runtime.lastErrorClass === "usage_limit") {
      return {
        state: "error",
        app: PROGRAM_STATUS_APP,
        msg: `Usage limit reached: ${title}`,
      };
    }
    const errSnippet = compactSnippet(runtime.lastError, 120);
    return {
      state: "error",
      app: PROGRAM_STATUS_APP,
      msg: errSnippet ? `Failed: ${title} — ${errSnippet}` : `Failed: ${title}`,
    };
  }

  if (runtime?.status === "preparing") {
    return {
      state: "working",
      app: PROGRAM_STATUS_APP,
      msg: `Setting up: ${title}`,
    };
  }
  if (
    runtime !== null &&
    (LIVE_RUN_STATUSES.has(runtime.status) || runtime.status === "idle")
  ) {
    return {
      state: "working",
      app: PROGRAM_STATUS_APP,
      msg: runtime.status === "idle" ? `Waiting: ${title}` : title,
    };
  }

  // Provider-native subagents without runs signal activity via runless root turns.
  if (deriveRunlessWorkStartedAt(projection) !== null) {
    return {
      state: "working",
      app: PROGRAM_STATUS_APP,
      msg: title,
    };
  }

  const subagentStatus = deriveProviderSubagentStatus(projection);
  if (subagentStatus?.status === "failed") {
    return {
      state: "error",
      app: PROGRAM_STATUS_APP,
      msg: `Failed: ${title}`,
    };
  }

  if (
    options.notifyCompletion &&
    (runtime?.status === "completed" || subagentStatus?.status === "completed")
  ) {
    return {
      state: "done",
      app: PROGRAM_STATUS_APP,
      msg: `Completed: ${title}`,
    };
  }

  return IDLE_ROOT_REPORT;
}

function buildRootProgramStatusReport(
  derived: ThreadProgramStatus,
  msg: string = derived.rootMessage,
): OscProgramStatusReport {
  if (derived.state === "idle") {
    return IDLE_ROOT_REPORT;
  }
  return {
    state: derived.state,
    ...(derived.kind ? { kind: derived.kind } : {}),
    app: PROGRAM_STATUS_APP,
    msg,
  };
}

/**
 * Build the OSC 7501 root report for a single-thread surface (such as a pinned thread split pane).
 */
export function buildSingleThreadProgramStatusReport(
  thread: EnvironmentThreadShell | null,
  options?: DeriveThreadProgramStatusOptions | number,
): OscProgramStatusReport {
  if (!thread) return IDLE_ROOT_REPORT;
  return buildRootProgramStatusReport(deriveThreadProgramStatus(thread, options));
}

function emitRootProgramStatus(
  prev: ProgramStatusEmitterState,
  report: OscProgramStatusReport,
): StepProgramStatusResult {
  const nextRootSequence = buildOscProgramStatus(report);
  if (!nextRootSequence || nextRootSequence === prev.lastRootSequence) {
    return { nextState: prev, sequences: [] };
  }
  return {
    nextState: { lastRootSequence: nextRootSequence },
    sequences: [nextRootSequence],
  };
}

/**
 * Step the OSC 7501 emitter for a dedicated single-thread pane (e.g., pinned thread split).
 */
export function stepSingleThreadProgramStatus(input: {
  readonly state: ProgramStatusEmitterState;
  readonly thread: EnvironmentThreadShell | null;
  readonly nowMs?: number;
  readonly pendingSubagentInputKinds?: ReadonlyMap<string, RolledUpSubagentInputKind>;
}): StepProgramStatusResult {
  return emitRootProgramStatus(
    input.state,
    buildSingleThreadProgramStatusReport(input.thread, {
      nowMs: input.nowMs,
      pendingSubagentInputKinds: input.pendingSubagentInputKinds,
    }),
  );
}

/**
 * Step the OSC 7501 emitter for a peer-linked thread split pane backed by a `ThreadProjection`.
 */
export function stepProjectionProgramStatus(input: {
  readonly state: ProgramStatusEmitterState;
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly connectionError?: unknown;
  readonly fallbackTitle?: string;
  readonly notifyCompletion?: boolean;
}): StepProgramStatusResult {
  return emitRootProgramStatus(
    input.state,
    buildProjectionProgramStatusReport(input.projection, {
      connectionError: input.connectionError,
      fallbackTitle: input.fallbackTitle,
      notifyCompletion: input.notifyCompletion,
    }),
  );
}

/**
 * Step the OSC 7501 root emitter for the primary `t3pane` surface across all listed threads:
 * - Excludes threads owned by dedicated pinned thread panes (`excludeThreadKeys`).
 * - Rolls up the highest-priority non-idle thread (tie-breaking toward `activeThreadKey`)
 *   into a single root record with zero duplicate child-record churn.
 */
export function stepWorkspaceProgramStatus(input: {
  readonly state: ProgramStatusEmitterState;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly activeThreadKey?: string | null;
  readonly excludeThreadKeys?: ReadonlySet<string>;
  readonly pendingSubagentInputKinds?: ReadonlyMap<string, RolledUpSubagentInputKind>;
  readonly nowMs?: number;
}): StepProgramStatusResult {
  const nonIdle: Array<{ readonly derived: ThreadProgramStatus; readonly index: number }> = [];

  for (let i = 0; i < input.threads.length; i++) {
    const shell = input.threads[i]!;
    const key = threadKey({ environmentId: shell.environmentId, threadId: shell.id });
    if (input.excludeThreadKeys?.has(key)) continue;
    const derived = deriveThreadProgramStatus(shell, {
      nowMs: input.nowMs,
      pendingSubagentInputKinds: input.pendingSubagentInputKinds,
    });
    if (derived.state !== "idle") {
      nonIdle.push({ derived, index: i });
    }
  }

  if (nonIdle.length === 0) {
    return emitRootProgramStatus(input.state, IDLE_ROOT_REPORT);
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
  const otherCount = nonIdle.length - 1;
  const msg =
    otherCount > 0 ? `${lead.rootMessage} (+${otherCount} more)` : lead.rootMessage;

  return emitRootProgramStatus(input.state, buildRootProgramStatusReport(lead, msg));
}
