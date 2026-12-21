import {
  AVAILABLE_CONNECTION_STATE,
  presentConnectionState,
  type EnvironmentConnectionPresentation,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import { peerLinkHealth } from "@t3tools/client-runtime/state/peerLinks";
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
export type SurfaceStatusIcon =
  | "done"
  | "running"
  | "warning"
  | "error"
  | "question"
  | "idle"
  | "queued";

// ---------------------------------------------------------------------------
// Workflows surface state
// ---------------------------------------------------------------------------

export type WorkflowsViewMode = "all" | "needs-you";

export interface WorkflowNodePresentation {
  readonly word: string;
  readonly tone: SurfaceSemanticTone;
  readonly icon: SurfaceStatusIcon;
}

export interface WorkflowLinkedThreadTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export interface WorkflowDefinitionsEmptyState {
  readonly message: string;
  readonly hint: string | null;
  readonly tone: SurfaceSemanticTone;
  readonly icon: SurfaceStatusIcon | null;
}

export function deriveWorkflowDefinitionsEmptyState(input: {
  readonly loaded: boolean;
  readonly workflowCount: number;
  readonly workflowsEnabled: boolean;
}): WorkflowDefinitionsEmptyState | null {
  if (input.workflowCount > 0) return null;
  if (!input.loaded) {
    return {
      message: "Loading workflow definitions…",
      hint: null,
      tone: "muted",
      icon: null,
    };
  }
  if (!input.workflowsEnabled) {
    return {
      message: "No workflow definitions are registered.",
      hint: "Server workflows are disabled in Settings (press g s to open Settings and enable Workflows).",
      tone: "warning",
      icon: "warning",
    };
  }
  return {
    message: "No workflow definitions are registered yet.",
    hint: "Add workflow definitions to your workspace or server configuration to run automated multi-step flows here.",
    tone: "muted",
    icon: null,
  };
}

// ---------------------------------------------------------------------------
// Shared Surface filter cycling & Chord helpers
// ---------------------------------------------------------------------------

export interface SurfaceFilterKeyEvent {
  readonly name: string;
  readonly ctrl?: boolean;
  readonly option?: boolean;
  readonly meta?: boolean;
  readonly super?: boolean;
  readonly shift?: boolean;
}

export type SurfaceFilterKeyAction = "cycle-state" | "cycle-involvement" | null;

export function cycleFilterOption<T>(options: ReadonlyArray<T>, current: T): T {
  const idx = options.indexOf(current);
  const base = idx >= 0 ? idx : 0;
  return options[(base + 1) % options.length]!;
}

export function resolveSurfaceFilterKeyAction(
  key: SurfaceFilterKeyEvent,
): SurfaceFilterKeyAction {
  if (key.ctrl || key.option || key.meta || key.super || key.shift) return null;
  if (key.name === "f") return "cycle-state";
  if (key.name === "w") return "cycle-involvement";
  return null;
}

/**
 * Derives the visible workflow run nodes for the Workflows surface using
 * T3 Code's `listedWorkflowRuns`, `groupWorkflowRuns`, and `workflowRunLists`.
 * Top-level `skipped` runs are hidden by default, and `"needs-you"` includes
 * only runs where `needsPerson` holds.
 */
export function deriveWorkflowRunFeed(
  snapshot: WorkflowRunsSnapshot | null,
  viewMode: WorkflowsViewMode,
): ReadonlyArray<WorkflowRunNode> {
  if (!snapshot) return [];
  const { runs } = listedWorkflowRuns(snapshot.runs, false);
  const groups = groupWorkflowRuns(snapshot.workflows, runs, snapshot.questions);
  const lists = workflowRunLists(groups);
  return lists[viewMode];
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
  readonly label: string;
  readonly tone: SurfaceSemanticTone;
  readonly icon: SurfaceStatusIcon;
}

export function deriveEnvironmentConnectionStatus(
  state: SupervisorConnectionState | null,
  enabled: boolean,
  unsupportedReason?: string,
): EnvironmentConnectionStatusPresentation {
  const presentation: EnvironmentConnectionPresentation =
    unsupportedReason !== undefined
      ? { phase: "unsupported", error: unsupportedReason, traceId: null }
      : (state === null || state === AVAILABLE_CONNECTION_STATE) && enabled
        ? { phase: "connecting", error: null, traceId: null }
        : state === null
          ? { phase: "offline", error: null, traceId: null }
          : presentConnectionState(state);

  if (!enabled && presentation.phase !== "unsupported") {
    return { label: "Off", tone: "muted", icon: "idle" };
  }

  switch (presentation.phase) {
    case "connected":
      return { label: "connected", tone: "success", icon: "done" };
    case "unsupported":
      return { label: "unsupported", tone: "muted", icon: "idle" };
    case "error":
      return { label: "error", tone: "error", icon: "error" };
    case "reconnecting":
      return presentation.awaitingApproval
        ? { label: "awaiting approval", tone: "indigo", icon: "question" }
        : { label: "reconnecting", tone: "warning", icon: "running" };
    case "connecting":
      return { label: "connecting", tone: "warning", icon: "running" };
    case "available":
      return { label: "available", tone: "muted", icon: "idle" };
    case "offline":
      return { label: "offline", tone: "muted", icon: "idle" };
  }
}

export interface PeerLinkStatusPresentation {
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
      return { label: "expired", tone: "error", icon: "error", detail: null };
    case "unreachable":
      return { label: "unreachable", tone: "error", icon: "error", detail: health.detail };
    case "failing":
      return { label: "failing", tone: "error", icon: "error", detail: health.detail };
    case "reachable":
      if (health.expiresInDays !== null) {
        const days = Math.max(1, health.expiresInDays);
        return { label: `expires in ${days}d`, tone: "warning", icon: "warning", detail: null };
      }
      return { label: "reachable", tone: "success", icon: "done", detail: null };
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

export function resolveServerSettings(
  settings: Partial<ServerSettings> | null,
): ServerSettings {
  if (settings === null) return DEFAULT_SERVER_SETTINGS;
  const resolved: Record<string, unknown> = { ...DEFAULT_SERVER_SETTINGS };
  for (const [key, value] of Object.entries(settings)) {
    if (value !== undefined) {
      resolved[key] = value;
    }
  }
  return resolved as ServerSettings;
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

export interface ProviderStatusPresentation {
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
    return { label: "disabled", tone: "muted", icon: "idle" };
  }
  if (isAntigravitySignInUnchecked(provider)) {
    return { label: "Sign-in not checked", tone: "muted", icon: "idle" };
  }
  if (provider.status === "ready") {
    return { label: "ready", tone: "success", icon: "done" };
  }
  if (provider.status === "error") {
    return { label: "error", tone: "error", icon: "error" };
  }
  return { label: "warning", tone: "warning", icon: "warning" };
}

export function sliceVisibleArchivedThreads<T>(threads: ReadonlyArray<T>): ReadonlyArray<T> {
  return threads.slice(0, MAX_VISIBLE_ARCHIVED_THREADS);
}

export function clampSelectionIndex(index: number, count: number): number {
  if (count <= 0) return 0;
  return Math.max(0, Math.min(count - 1, index));
}
