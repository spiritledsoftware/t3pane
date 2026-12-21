import {
  AVAILABLE_CONNECTION_STATE,
  presentConnectionState,
  type EnvironmentConnectionPhase,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  delegatedChildIsWorking,
  presentThreadShell,
  resolveThreadConnectionStatus,
  threadFollowsConnection,
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
  type PendingSubagentRequest,
} from "@t3tools/client-runtime/state/models";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import {
  effectiveSnoozed,
  isThreadWokeUnseen,
  threadWokeAt,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import {
  pendingSubagentRequestsByThread,
  subagentRequest,
} from "@t3tools/client-runtime/state/threads";
import { threadPullRequestsOf } from "@t3tools/client-runtime/thread-pull-requests";
import {
  EnvironmentId,
  type OrchestrationV2ThreadShell,
  type ThreadId,
} from "@t3tools/contracts";
import {
  backgroundWorkHoldsCompletion,
  backgroundWorkNeedsUserAction,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import { UNICODE_ICONS, type TuiIcons } from "../ui/theme/icons.ts";

const DEFAULT_ENV_ID = EnvironmentId.make("local");
const EPOCH_UTC = DateTime.makeUnsafe(0);

export type ThreadStatusKind =
  | "connecting"
  | "reconnecting"
  | "offline"
  | "input"
  | "approval"
  | "action"
  | "request"
  | "preparing"
  | "goal"
  | "working"
  | "waiting"
  | "limited"
  | "failed"
  | "snoozed"
  | "woke"
  | "settled"
  | "plan"
  | "done"
  | "idle";

export interface ThreadStatusBadge {
  readonly kind: ThreadStatusKind;
  readonly icon: string;
  readonly label: string;
  readonly tone: "info" | "warning" | "indigo" | "error" | "success" | "guest" | "muted";
  readonly urgent: boolean;
}

export interface ThreadStatusContextEntry {
  readonly environmentId: EnvironmentId;
  readonly thread: OrchestrationV2ThreadShell;
}

export interface ThreadStatusContext {
  readonly pendingSubagentRequests: ReadonlyMap<string, PendingSubagentRequest>;
  readonly pendingSubagentUserOnlyKeys?: ReadonlySet<string>;
  readonly remoteWorkingParentKeys: ReadonlySet<string>;
  readonly connectionPhases?: ReadonlyMap<EnvironmentId, EnvironmentConnectionPhase>;
}

export interface BuildThreadStatusContextOptions {
  readonly connectionStatesByEnv?: ReadonlyMap<EnvironmentId, SupervisorConnectionState>;
}

export interface ResolveThreadStatusOptions {
  readonly environmentId?: EnvironmentId;
  readonly context?: ThreadStatusContext;
  readonly nowMs?: number;
}

type RolledUpRequest = PendingSubagentRequest | "user_only_input";

const REQUEST_RANK = { user_input: 0, user_only_input: 1, approval: 2 } as const;

function strongerRequest<B extends RolledUpRequest | null>(
  a: RolledUpRequest | null | undefined,
  b: B,
): RolledUpRequest | B {
  return a == null || (b !== null && REQUEST_RANK[b] > REQUEST_RANK[a]) ? b : a;
}

function sameRequestMap(
  left: ReadonlyMap<ThreadId, RolledUpRequest>,
  right: ReadonlyMap<ThreadId, RolledUpRequest>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [threadId, request] of right) {
    if (left.get(threadId) !== request) return false;
  }
  return true;
}

function rolledUpChildRequest(
  thread: OrchestrationV2ThreadShell,
  request: PendingSubagentRequest | null,
): RolledUpRequest | null {
  return request === "user_input" &&
    (thread.pendingRuntimeRequest?.userOnly === true ||
      backgroundWorkNeedsUserAction(thread.pendingBackgroundTasks ?? []))
    ? "user_only_input"
    : request;
}

/**
 * Normalize sparse or partially populated thread shells (such as unit-test stubs)
 * before passing them into `@t3tools/client-runtime`'s strict `presentThreadShell`.
 */
function normalizeShellForPresentation(
  thread: OrchestrationV2ThreadShell,
): OrchestrationV2ThreadShell {
  return {
    ...thread,
    pullRequests: thread.pullRequests ?? threadPullRequestsOf(thread),
    lineage: thread.lineage ?? {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: thread.id,
    },
    latestRunId: thread.latestRunId ?? thread.activeRunId ?? null,
    activeRunId: thread.activeRunId ?? null,
    pendingRuntimeRequest:
      thread.pendingRuntimeRequest?.kind === "dynamic_tool_call"
        ? null
        : (thread.pendingRuntimeRequest ?? null),
    latestUserMessageAt: thread.latestUserMessageAt ?? null,
    hasActionableProposedPlan: thread.hasActionableProposedPlan ?? false,
    pendingBackgroundTasks: thread.pendingBackgroundTasks ?? [],
    createdAt: thread.createdAt ?? EPOCH_UTC,
    updatedAt: thread.updatedAt ?? EPOCH_UTC,
    archivedAt: thread.archivedAt ?? null,
    settledOverride: thread.settledOverride ?? null,
    settledAt: thread.settledAt ?? null,
    deletedAt: thread.deletedAt ?? null,
  };
}

/**
 * Aggregate cross-thread status signals across connected environments using the
 * same roll-up rules as T3 Code's `threadShell.ts`:
 * - `pendingSubagentRequests`: approvals/questions raised by hidden child subagents,
 *   side chats, or remote delegated tasks rolled up to their parent thread;
 * - `remoteWorkingParentKeys`: parents whose remote delegated child is actively working;
 * - `connectionPhases`: presented connection phase per environment.
 */
export function buildThreadStatusContext(
  entries: ReadonlyArray<ThreadStatusContextEntry>,
  options?: BuildThreadStatusContextOptions,
): ThreadStatusContext {
  const connectionPhases = new Map<EnvironmentId, EnvironmentConnectionPhase>();
  if (options?.connectionStatesByEnv) {
    for (const [envId, state] of options.connectionStatesByEnv) {
      // Matches presentation.ts: the supervisor never publishes AVAILABLE_CONNECTION_STATE;
      // an enabled environment starts out connecting rather than offline.
      connectionPhases.set(
        envId,
        state === AVAILABLE_CONNECTION_STATE ? "connecting" : presentConnectionState(state).phase,
      );
    }
  }

  const byEnv = new Map<EnvironmentId, OrchestrationV2ThreadShell[]>();
  const tasksByDelegator = new Map<
    EnvironmentId,
    Array<{
      readonly runsIn: EnvironmentId;
      readonly thread: OrchestrationV2ThreadShell;
      readonly parentThreadId: ThreadId;
    }>
  >();
  const remoteWorkingParentKeys = new Set<string>();

  for (const entry of entries) {
    if (entry.thread.deletedAt != null || entry.thread.archivedAt != null) continue;
    const normalized = normalizeShellForPresentation(entry.thread);
    const list = byEnv.get(entry.environmentId);
    if (list) list.push(normalized);
    else byEnv.set(entry.environmentId, [normalized]);

    const from = normalized.delegatedFrom;
    if (from != null && from.environmentId !== entry.environmentId) {
      const envPhase = connectionPhases.get(entry.environmentId);
      if (
        (envPhase === undefined || envPhase === "connected") &&
        delegatedChildIsWorking(normalized)
      ) {
        remoteWorkingParentKeys.add(threadKey(from));
      }
      const task = {
        runsIn: entry.environmentId,
        thread: normalized,
        parentThreadId: from.threadId,
      };
      const tasks = tasksByDelegator.get(from.environmentId);
      if (tasks) tasks.push(task);
      else tasksByDelegator.set(from.environmentId, [task]);
    }
  }

  const localRequestsByEnv = new Map<EnvironmentId, ReadonlyMap<ThreadId, RolledUpRequest>>();
  for (const [envId, envThreads] of byEnv) {
    localRequestsByEnv.set(envId, pendingSubagentRequestsByThread(envThreads));
  }

  let flags = new Map<EnvironmentId, ReadonlyMap<ThreadId, RolledUpRequest>>();
  const requestsOf = (envId: EnvironmentId): ReadonlyMap<ThreadId, RolledUpRequest> =>
    flags.get(envId) ?? localRequestsByEnv.get(envId) ?? new Map();

  if (tasksByDelegator.size > 0) {
    for (let changed = true; changed; ) {
      changed = false;
      const next = new Map(flags);
      for (const [envId, tasks] of tasksByDelegator) {
        const delegated = tasks.flatMap(({ runsIn, thread, parentThreadId }) => {
          const request = strongerRequest(
            requestsOf(runsIn).get(thread.id),
            rolledUpChildRequest(thread, subagentRequest(thread)),
          );
          return request === null ? [] : [{ parentThreadId, request }];
        });
        if (delegated.length === 0) continue;
        const envThreads = byEnv.get(envId) ?? [];
        const requests = pendingSubagentRequestsByThread(envThreads, delegated);
        if (sameRequestMap(requestsOf(envId), requests)) continue;
        next.set(envId, requests);
        changed = true;
      }
      flags = next;
    }
  }

  const pendingSubagentRequests = new Map<string, PendingSubagentRequest>();
  const pendingSubagentUserOnlyKeys = new Set<string>();
  for (const envId of byEnv.keys()) {
    const rolledUp = requestsOf(envId);
    for (const [threadId, request] of rolledUp) {
      const key = threadKey({ environmentId: envId, threadId });
      if (request === "user_only_input") {
        pendingSubagentUserOnlyKeys.add(key);
      }
      pendingSubagentRequests.set(
        key,
        request === "user_only_input" ? "user_input" : request,
      );
    }
  }

  return {
    pendingSubagentRequests,
    pendingSubagentUserOnlyKeys,
    remoteWorkingParentKeys,
    connectionPhases,
  };
}

/**
 * Present a raw `OrchestrationV2ThreadShell` as an `EnvironmentThreadShell`
 * carrying rolled-up subagent requests, remote delegated work, connection phase,
 * and waiting state.
 */
export function presentThreadForStatus(
  thread: OrchestrationV2ThreadShell,
  options?: Pick<ResolveThreadStatusOptions, "environmentId" | "context">,
): EnvironmentThreadShell {
  const environmentId = options?.environmentId ?? DEFAULT_ENV_ID;
  const normalized = normalizeShellForPresentation(thread);
  const key = threadKey({ environmentId, threadId: normalized.id });
  const pendingSubagentRequest = options?.context?.pendingSubagentRequests.get(key) ?? null;
  const shell = presentThreadShell(environmentId, normalized, pendingSubagentRequest);
  const remote = options?.context?.remoteWorkingParentKeys.has(key) ?? false;
  const ownState =
    threadRuntimeIsActive(shell.runtime) ||
    shell.runtime?.status === "idle" ||
    shell.runtime?.status === "failed";
  // Safety net for shells reporting runningSubagentCount > 0 without pendingBackgroundTasks
  // when the parent thread itself is neither actively running nor failed.
  const syntheticWaiting = !ownState && (normalized.runningSubagentCount ?? 0) > 0;
  const runtime = syntheticWaiting
    ? {
        status: "idle" as const,
        activeRunId: normalized.activeRunId,
        providerInstanceId: normalized.providerInstanceId,
        providerName: null,
        lastError: normalized.lastError ?? null,
        lastErrorClass: normalized.lastErrorClass ?? null,
        lastErrorCode: normalized.lastErrorCode ?? null,
        usageLimitResetAt: normalized.usageLimitResetAt ?? null,
        updatedAt: shell.updatedAt,
      }
    : shell.runtime;
  const connectionPhase = options?.context?.connectionPhases?.get(environmentId);
  const followsConnection =
    connectionPhase !== undefined &&
    (threadFollowsConnection({
      runtime,
      pendingBackgroundTasks: shell.pendingBackgroundTasks,
    }) ||
      syntheticWaiting);
  return {
    ...shell,
    runtime,
    remoteWorking: remote && !ownState && runtime?.status !== "idle",
    ...(followsConnection ? { connectionPhase } : {}),
  };
}

/**
 * Resolve the semantic status kind for a presented thread shell, matching T3 Code
 * GUI's `resolveThreadListRowStatus` + `hasUnseenCompletion` + snooze/woke rules.
 */
export function resolveThreadStatusKind(
  shell: EnvironmentThreadShell,
  nowMs: number = Date.now(),
): ThreadStatusKind {
  const nowIso = new Date(nowMs).toISOString();
  const listStatus = resolveThreadListRowStatus(shell);
  switch (listStatus) {
    case "approval":
      return "approval";
    case "input":
      return "input";
    case "action":
      return "action";
    case "request":
      return "request";
    case "preparing":
      return "preparing";
    case "working":
      return shell.goal?.status === "active" ? "goal" : "working";
    case "waiting": {
      if (
        shell.connectionPhase !== undefined &&
        (shell.runningSubagentCount ?? 0) > 0 &&
        shell.pendingBackgroundTasks.length === 0
      ) {
        const fallbackConn = resolveThreadConnectionStatus({
          ...shell,
          pendingBackgroundTasks: [{ taskId: "", kind: "subagent" }],
        });
        if (fallbackConn !== null) return fallbackConn;
      }
      return "waiting";
    }
    case "limited":
      return "limited";
    case "failed":
      return "failed";
    case "connecting":
      return "connecting";
    case "reconnecting":
      return "reconnecting";
    case "offline":
      return "offline";
    case "ready":
      break;
  }

  // A visited failed run settles listStatus to "ready", but active subagents / awaited
  // background work still hold completion (matching Sidebar.logic.ts:resolveThreadStatusPill).
  if (
    backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks) ||
    (shell.runningSubagentCount ?? 0) > 0
  ) {
    return "waiting";
  }

  if (effectiveSnoozed(shell, { now: nowIso })) {
    return "snoozed";
  }

  const settled = isThreadSettled(shell);
  if (
    isThreadWokeUnseen({
      wokeAt: threadWokeAt(shell, { now: nowIso }),
      settled,
      lastVisitedAt: shell.lastVisitedAt,
      latestRunCompletedAt: shell.latestRun?.completedAt ?? null,
    })
  ) {
    return "woke";
  }

  if (settled) {
    return "settled";
  }

  if (shell.interactionMode === "plan" && shell.hasActionableProposedPlan) {
    return "plan";
  }

  if (hasUnseenCompletion(shell)) {
    return "done";
  }

  return "idle";
}

export function formatThreadStatusBadge(
  kind: ThreadStatusKind,
  icons: TuiIcons = UNICODE_ICONS,
): ThreadStatusBadge {
  switch (kind) {
    case "connecting":
      return { kind, icon: icons.connecting, label: "Connecting", tone: "muted", urgent: false };
    case "reconnecting":
      return { kind, icon: icons.reconnecting, label: "Reconnecting", tone: "muted", urgent: false };
    case "offline":
      return { kind, icon: icons.offline, label: "Offline", tone: "muted", urgent: false };
    case "input":
      return { kind, icon: icons.question, label: "Input", tone: "indigo", urgent: true };
    case "approval":
      return { kind, icon: icons.warning, label: "Approval", tone: "warning", urgent: true };
    case "action":
      return { kind, icon: icons.question, label: "Needs you", tone: "indigo", urgent: true };
    case "request":
      return { kind, icon: icons.guest, label: "Request", tone: "guest", urgent: true };
    case "preparing":
      return { kind, icon: icons.running, label: "Setting up", tone: "info", urgent: false };
    case "goal":
      return { kind, icon: icons.goal, label: "Goal", tone: "info", urgent: false };
    case "working":
      return { kind, icon: icons.running, label: "Working", tone: "info", urgent: false };
    case "waiting":
      return { kind, icon: icons.queued, label: "Waiting", tone: "muted", urgent: false };
    case "limited":
      return { kind, icon: icons.warning, label: "Limited", tone: "warning", urgent: true };
    case "failed":
      return { kind, icon: icons.error, label: "Failed", tone: "error", urgent: true };
    case "snoozed":
      return { kind, icon: icons.snoozed, label: "Snoozed", tone: "muted", urgent: false };
    case "woke":
      return { kind, icon: icons.schedule, label: "Woke", tone: "info", urgent: true };
    case "settled":
      return { kind, icon: icons.done, label: "Settled", tone: "muted", urgent: false };
    case "plan":
      return { kind, icon: icons.plan, label: "Needs you", tone: "indigo", urgent: true };
    case "done":
      return { kind, icon: icons.done, label: "Done", tone: "success", urgent: false };
    case "idle":
      return { kind, icon: icons.idle, label: "Idle", tone: "muted", urgent: false };
  }
}

export function resolveThreadStatusBadge(
  thread: OrchestrationV2ThreadShell,
  icons: TuiIcons = UNICODE_ICONS,
  options?: ResolveThreadStatusOptions,
): ThreadStatusBadge {
  const shell = presentThreadForStatus(thread, options);
  const kind = resolveThreadStatusKind(shell, options?.nowMs);
  return formatThreadStatusBadge(kind, icons);
}

/** Whether a status kind represents an environment connection phase (`connecting`, `reconnecting`, `offline`). */
export function isThreadStatusConnectionPhase(kind: ThreadStatusKind): boolean {
  return kind === "connecting" || kind === "reconnecting" || kind === "offline";
}

/** Whether a status kind represents an actively spinning turn. */
export function isThreadStatusSpinning(kind: ThreadStatusKind): boolean {
  return kind === "working" || kind === "goal" || kind === "preparing";
}

/** Whether a thread is actively running a turn that should render with a live spinner. */
export function isThreadActivelySpinning(
  thread: OrchestrationV2ThreadShell,
  options?: ResolveThreadStatusOptions,
): boolean {
  return isThreadStatusSpinning(
    resolveThreadStatusKind(presentThreadForStatus(thread, options), options?.nowMs),
  );
}

/** Whether a thread's status label should be rendered on Line 2 of a sidebar row. */
export function shouldShowSidebarStatusLabel(
  badge: Pick<ThreadStatusBadge, "kind" | "urgent">,
): boolean {
  return (
    badge.urgent ||
    isThreadStatusSpinning(badge.kind) ||
    badge.kind === "waiting" ||
    isThreadStatusConnectionPhase(badge.kind)
  );
}

/** Whether a thread is marked settled. */
export function isThreadSettled(
  thread: Pick<OrchestrationV2ThreadShell | EnvironmentThreadShell, "settledOverride">,
): boolean {
  return thread.settledOverride === "settled";
}

/**
 * Whether a presented thread matches the sidebar's `active` triage filter:
 * actively working, waiting on subagents/background work, or needing user
 * action (approval, input, external action, or proposed plan).
 */
export function isThreadActiveTriage(
  shell: EnvironmentThreadShell,
  nowMs: number = Date.now(),
): boolean {
  const kind = resolveThreadStatusKind(shell, nowMs);
  return (
    isThreadWorking(shell) ||
    kind === "waiting" ||
    isThreadStatusConnectionPhase(kind) ||
    kind === "approval" ||
    kind === "input" ||
    kind === "action" ||
    kind === "plan"
  );
}
