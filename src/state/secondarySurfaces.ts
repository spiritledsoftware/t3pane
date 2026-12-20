import {
  presentConnectionState,
  type EnvironmentConnectionPhase,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import { peerLinkHealth, type PeerLinkHealth } from "@t3tools/client-runtime/state/peerLinks";
import {
  groupWorkflowRuns,
  listedWorkflowRuns,
  workflowRunLists,
  workflowRunState,
  type WorkflowRunNode,
  type WorkflowRunTone,
} from "@t3tools/client-runtime/workflows";
import {
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type PeerLinkSummary,
  type PullRequestMergeMethod,
  type ServerProvider,
  type ServerSettings,
  type ThreadId,
  type WorkflowRunsSnapshot,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

export type SurfaceSemanticTone = "success" | "info" | "warning" | "error" | "indigo" | "muted";
export type SurfaceStatusIcon = "done" | "running" | "warning" | "error" | "question" | "idle";

// ---------------------------------------------------------------------------
// Workflows surface state
// ---------------------------------------------------------------------------

export type WorkflowsViewMode = "all" | "queue";

export interface WorkflowNodePresentation {
  readonly word: string;
  readonly tone: SurfaceSemanticTone;
  readonly icon: SurfaceStatusIcon;
}

export interface WorkflowLinkedThreadTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

/**
 * Derives the visible workflow run nodes for the Workflows surface using
 * T3 Code's `listedWorkflowRuns`, `groupWorkflowRuns`, and `workflowRunLists`.
 * Top-level `skipped` runs are hidden by default (`showSkipped = false`), and
 * the `"queue"` ("Needs You") tab includes only runs where `needsPerson` holds.
 */
export function deriveWorkflowRunFeed(
  snapshot: WorkflowRunsSnapshot | null,
  viewMode: WorkflowsViewMode,
  showSkipped = false,
): ReadonlyArray<WorkflowRunNode> {
  if (!snapshot) return [];
  const { runs } = listedWorkflowRuns(snapshot.runs, showSkipped);
  const groups = groupWorkflowRuns(snapshot.workflows, runs, snapshot.questions);
  const lists = workflowRunLists(groups);
  return viewMode === "queue" ? lists["needs-you"] : lists.all;
}

function mapWorkflowTone(tone: WorkflowRunTone): {
  readonly tone: SurfaceSemanticTone;
  readonly icon: SurfaceStatusIcon;
} {
  switch (tone) {
    case "done":
      return { tone: "success", icon: "done" };
    case "failed":
      return { tone: "error", icon: "error" };
    case "working":
      return { tone: "info", icon: "running" };
    case "input":
      return { tone: "indigo", icon: "question" };
    case "quiet":
      return { tone: "muted", icon: "idle" };
  }
}

export function deriveWorkflowNodePresentation(node: WorkflowRunNode): WorkflowNodePresentation {
  const state = workflowRunState(node);
  return {
    word: state.word,
    ...mapWorkflowTone(state.tone),
  };
}

function findQuestionThread(
  node: WorkflowRunNode,
): { readonly threadId: string; readonly environmentId: string | null } | null {
  for (const question of node.questions) {
    if (question.thread?.threadId) {
      return question.thread;
    }
  }
  for (const child of node.children) {
    const nested = findQuestionThread(child);
    if (nested) return nested;
  }
  return null;
}

/**
 * Resolves the target environment & thread to open for a workflow run node.
 * Prefers an open question's thread (honoring its `environmentId` when set,
 * falling back to `fallbackEnvId`), then falls back to a thread-kind subject.
 */
export function resolveWorkflowLinkedThread(
  node: WorkflowRunNode,
  fallbackEnvId: EnvironmentId | null,
): WorkflowLinkedThreadTarget | null {
  const questionThread = findQuestionThread(node);
  if (questionThread) {
    const targetEnvId = (questionThread.environmentId as EnvironmentId | null) ?? fallbackEnvId;
    if (!targetEnvId) return null;
    return {
      environmentId: targetEnvId,
      threadId: questionThread.threadId as ThreadId,
    };
  }
  if (node.run.subject?.kind === "thread" && node.run.subject.key && fallbackEnvId) {
    return {
      environmentId: fallbackEnvId,
      threadId: node.run.subject.key as ThreadId,
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Connections surface state
// ---------------------------------------------------------------------------

export interface EnvironmentConnectionStatusPresentation {
  readonly phase: EnvironmentConnectionPhase;
  readonly label: string;
  readonly tone: SurfaceSemanticTone;
  readonly icon: SurfaceStatusIcon;
  readonly awaitingApproval: boolean;
  readonly error: string | null;
}

export function deriveEnvironmentConnectionStatus(
  state: SupervisorConnectionState | null,
  enabled: boolean,
): EnvironmentConnectionStatusPresentation {
  if (state === null) {
    if (!enabled) {
      return {
        phase: "offline",
        label: "Off",
        tone: "muted",
        icon: "idle",
        awaitingApproval: false,
        error: null,
      };
    }
    return {
      phase: "connecting",
      label: "connecting",
      tone: "warning",
      icon: "running",
      awaitingApproval: false,
      error: null,
    };
  }

  const presentation = presentConnectionState(state);

  if (!enabled && presentation.phase !== "unsupported") {
    return {
      phase: presentation.phase,
      label: "Off",
      tone: "muted",
      icon: "idle",
      awaitingApproval: false,
      error: null,
    };
  }

  switch (presentation.phase) {
    case "connected":
      return {
        phase: "connected",
        label: "connected",
        tone: "success",
        icon: "done",
        awaitingApproval: false,
        error: null,
      };
    case "unsupported":
      return {
        phase: "unsupported",
        label: "unsupported",
        tone: "muted",
        icon: "idle",
        awaitingApproval: false,
        error: presentation.error,
      };
    case "error":
      return {
        phase: "error",
        label: "error",
        tone: "error",
        icon: "error",
        awaitingApproval: false,
        error: presentation.error,
      };
    case "reconnecting":
      if (presentation.awaitingApproval) {
        return {
          phase: "reconnecting",
          label: "awaiting approval",
          tone: "indigo",
          icon: "question",
          awaitingApproval: true,
          error: presentation.error,
        };
      }
      return {
        phase: "reconnecting",
        label: "reconnecting",
        tone: "warning",
        icon: "running",
        awaitingApproval: false,
        error: presentation.error,
      };
    case "connecting":
      return {
        phase: "connecting",
        label: "connecting",
        tone: "warning",
        icon: "running",
        awaitingApproval: false,
        error: presentation.error,
      };
    case "available":
      return {
        phase: "available",
        label: "available",
        tone: "muted",
        icon: "idle",
        awaitingApproval: false,
        error: null,
      };
    case "offline":
      return {
        phase: "offline",
        label: "offline",
        tone: "muted",
        icon: "idle",
        awaitingApproval: false,
        error: null,
      };
  }
}

export interface PeerLinkStatusPresentation {
  readonly health: PeerLinkHealth;
  readonly label: string;
  readonly tone: SurfaceSemanticTone;
  readonly icon: SurfaceStatusIcon;
  readonly detail: string | null;
}

export function derivePeerLinkPresentation(
  peer: PeerLinkSummary,
  now: DateTime.Utc = DateTime.makeUnsafe(Date.now()),
): PeerLinkStatusPresentation {
  const health = peerLinkHealth(peer, now);
  switch (health.kind) {
    case "expired":
      return {
        health,
        label: "expired",
        tone: "error",
        icon: "error",
        detail: null,
      };
    case "unreachable":
      return {
        health,
        label: "unreachable",
        tone: "error",
        icon: "error",
        detail: health.detail,
      };
    case "failing":
      return {
        health,
        label: "failing",
        tone: "error",
        icon: "error",
        detail: health.detail,
      };
    case "reachable":
      if (health.expiresInDays !== null) {
        const days = Math.max(1, health.expiresInDays);
        return {
          health,
          label: `expires in ${days}d`,
          tone: "warning",
          icon: "warning",
          detail: null,
        };
      }
      return {
        health,
        label: "reachable",
        tone: "success",
        icon: "done",
        detail: null,
      };
  }
}

// ---------------------------------------------------------------------------
// Settings surface state
// ---------------------------------------------------------------------------

export const PULL_REQUEST_MERGE_METHOD_CYCLE: ReadonlyArray<PullRequestMergeMethod | null> = [
  null,
  "squash",
  "merge",
  "rebase",
  "fast-forward",
];

export const MAX_VISIBLE_ARCHIVED_THREADS = 60;

export function resolveServerSettingFallbacks(settings: ServerSettings | null) {
  return {
    defaultAutoPull: settings?.defaultAutoPull ?? DEFAULT_SERVER_SETTINGS.defaultAutoPull,
    workflowsEnabled: settings?.workflowsEnabled ?? DEFAULT_SERVER_SETTINGS.workflowsEnabled,
    guestSharingEnabled:
      settings?.guestSharingEnabled ?? DEFAULT_SERVER_SETTINGS.guestSharingEnabled,
    promptSuggestionsEnabled:
      settings?.promptSuggestionsEnabled ?? DEFAULT_SERVER_SETTINGS.promptSuggestionsEnabled,
    backgroundCompactionEnabled:
      settings?.backgroundCompactionEnabled ?? DEFAULT_SERVER_SETTINGS.backgroundCompactionEnabled,
    threadGroupsEnabled:
      settings?.threadGroupsEnabled ?? DEFAULT_SERVER_SETTINGS.threadGroupsEnabled,
    sidebarAutoSettleKeepPullRequests:
      settings?.sidebarAutoSettleKeepPullRequests ??
      DEFAULT_SERVER_SETTINGS.sidebarAutoSettleKeepPullRequests,
    sidebarAutoSettleOnMerge:
      settings?.sidebarAutoSettleOnMerge ?? DEFAULT_SERVER_SETTINGS.sidebarAutoSettleOnMerge,
    autoResumeLimitedThreads:
      settings?.autoResumeLimitedThreads ?? DEFAULT_SERVER_SETTINGS.autoResumeLimitedThreads,
    pullRequestMergeMethod:
      settings?.pullRequestMergeMethod ?? DEFAULT_SERVER_SETTINGS.pullRequestMergeMethod,
    reviewGuidesEnabled:
      settings?.reviewGuidesEnabled ?? DEFAULT_SERVER_SETTINGS.reviewGuidesEnabled,
    removeAgentCreditsOnMerge:
      settings?.removeAgentCreditsOnMerge ?? DEFAULT_SERVER_SETTINGS.removeAgentCreditsOnMerge,
    newWorktreesStartFromOrigin:
      settings?.newWorktreesStartFromOrigin ?? DEFAULT_SERVER_SETTINGS.newWorktreesStartFromOrigin,
    worktreeSubmodules:
      settings?.worktreeSubmodules ?? DEFAULT_SERVER_SETTINGS.worktreeSubmodules,
    mcpGatewayEnabled: settings?.mcpGatewayEnabled ?? DEFAULT_SERVER_SETTINGS.mcpGatewayEnabled,
  };
}

export function nextPullRequestMergeMethod(
  current: PullRequestMergeMethod | null,
): PullRequestMergeMethod | null {
  const idx = PULL_REQUEST_MERGE_METHOD_CYCLE.indexOf(current);
  return (
    PULL_REQUEST_MERGE_METHOD_CYCLE[(idx + 1) % PULL_REQUEST_MERGE_METHOD_CYCLE.length] ?? null
  );
}

export function formatPullRequestMergeMethod(method: PullRequestMergeMethod | null): string {
  return method ?? "auto";
}

export type ProviderStatusKey = "disabled" | "neutral" | "ready" | "warning" | "error";

export interface ProviderStatusPresentation {
  readonly key: ProviderStatusKey;
  readonly label: string;
  readonly tone: SurfaceSemanticTone;
  readonly icon: SurfaceStatusIcon;
}

function isAntigravitySignInUnchecked(provider: ServerProvider): boolean {
  return (
    provider.driver === "antigravity" &&
    provider.installed &&
    provider.status === "warning" &&
    provider.auth.status === "unknown" &&
    (provider.auth.type === undefined ||
      provider.auth.type === "oauth-personal" ||
      provider.auth.type === "oauth-business")
  );
}

export function deriveProviderStatusPresentation(
  provider: ServerProvider,
): ProviderStatusPresentation {
  if (!provider.enabled || provider.status === "disabled") {
    return {
      key: "disabled",
      label: "disabled",
      tone: "muted",
      icon: "idle",
    };
  }
  if (isAntigravitySignInUnchecked(provider)) {
    return {
      key: "neutral",
      label: "Sign-in not checked",
      tone: "muted",
      icon: "idle",
    };
  }
  if (provider.status === "ready") {
    return {
      key: "ready",
      label: "ready",
      tone: "success",
      icon: "done",
    };
  }
  if (provider.status === "error") {
    return {
      key: "error",
      label: "error",
      tone: "error",
      icon: "error",
    };
  }
  return {
    key: "warning",
    label: "warning",
    tone: "warning",
    icon: "warning",
  };
}

export function sliceVisibleArchivedThreads<T>(threads: ReadonlyArray<T>): ReadonlyArray<T> {
  return threads.slice(0, MAX_VISIBLE_ARCHIVED_THREADS);
}

export function clampSelectionIndex(index: number, count: number): number {
  if (count <= 0) return 0;
  return Math.max(0, Math.min(count - 1, index));
}
