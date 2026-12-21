import { canResolvePullRequestThread } from "@t3tools/client-runtime/pull-request-editing";
import { reviewGuideState } from "@t3tools/client-runtime/review-guide-tour";
import {
  pullRequestConversationThreads,
  type ProjectId,
  type PullRequestAction,
  type PullRequestActivity,
  type PullRequestCheckStatus,
  type PullRequestConversationThread,
  type PullRequestDetail,
  type PullRequestInvolvement,
  type PullRequestListState,
  type PullRequestMergeMethod,
  type PullRequestReviewGuide,
  type PullRequestReviewGuideResult,
  type PullRequestReviewVerdict,
  type ServerSettings,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import type { SurfaceSemanticTone, SurfaceStatusIcon } from "./secondarySurfaces.ts";

// ---------------------------------------------------------------------------
// Shared PullRequestDetail slices
// ---------------------------------------------------------------------------

export type PullRequestCapabilitySubject = Pick<
  PullRequestDetail,
  "capabilities" | "viewerPermissions"
>;

export type PullRequestMergeableDetail = Pick<
  PullRequestDetail,
  "capabilities" | "mergeCapabilities"
>;

export type PullRequestActionableDetail = Pick<
  PullRequestDetail,
  | "state"
  | "isDraft"
  | "mergeability"
  | "capabilities"
  | "viewerPermissions"
  | "mergeCapabilities"
  | "autoMergeEnabled"
  | "workflowApprovalsRequired"
>;

// ---------------------------------------------------------------------------
// Check status presentation (all 7 PullRequestCheckStatus literals)
// ---------------------------------------------------------------------------

export interface PullRequestCheckPresentation {
  readonly label: string;
  readonly tone: SurfaceSemanticTone;
  readonly icon: SurfaceStatusIcon;
}

export function derivePullRequestCheckPresentation(
  status: PullRequestCheckStatus,
): PullRequestCheckPresentation {
  switch (status) {
    case "success":
      return { label: "passed", tone: "success", icon: "done" };
    case "failure":
      return { label: "failed", tone: "error", icon: "error" };
    case "cancelled":
      return { label: "cancelled", tone: "error", icon: "error" };
    case "action-required":
      return { label: "action required", tone: "warning", icon: "warning" };
    case "pending":
      return { label: "pending", tone: "info", icon: "running" };
    case "skipped":
      return { label: "skipped", tone: "muted", icon: "idle" };
    case "neutral":
      return { label: "neutral", tone: "muted", icon: "idle" };
  }
}

// ---------------------------------------------------------------------------
// AI Review Guide presentation (stale, Running-during-rewrite, Failed)
// ---------------------------------------------------------------------------

export interface ReviewGuideNotice {
  readonly kind: "running" | "failed" | "stale";
  readonly tone: SurfaceSemanticTone;
  readonly icon: SurfaceStatusIcon;
  readonly message: string;
}

export interface ReviewGuidePresentation {
  readonly guide: PullRequestReviewGuide | null;
  readonly running: boolean;
  readonly stale: boolean;
  readonly failure: string | null;
  readonly notices: ReadonlyArray<ReviewGuideNotice>;
  readonly emptyMessage: string;
}

export function deriveReviewGuidePresentation(
  data: PullRequestReviewGuideResult | null,
): ReviewGuidePresentation {
  const state = reviewGuideState(data);
  const notices: ReviewGuideNotice[] = [];

  if (state.running && state.guide !== null) {
    notices.push({
      kind: "running",
      tone: "info",
      icon: "running",
      message: "Rewriting AI Review Guide for latest commits…",
    });
  }

  if (state.failure !== null && state.guide !== null) {
    notices.push({
      kind: "failed",
      tone: "error",
      icon: "error",
      message: `Review Guide generation failed: ${state.failure}`,
    });
  }

  if (state.stale && !state.running) {
    notices.push({
      kind: "stale",
      tone: "warning",
      icon: "warning",
      message: "Review Guide is stale — newer commits have been pushed. Press G to refresh.",
    });
  }

  const emptyMessage = state.running
    ? "Generating AI Review Guide…"
    : state.failure !== null
      ? `Review Guide generation failed: ${state.failure}. Press G to retry.`
      : "No review guide generated yet for this PR. Press G to generate one.";

  return {
    guide: state.guide,
    running: state.running,
    stale: state.stale,
    failure: state.failure,
    notices,
    emptyMessage,
  };
}

// ---------------------------------------------------------------------------
// Conversation threads (reviewThreads + overviewThreads)
// ---------------------------------------------------------------------------

export function derivePullRequestConversationThreads(
  activity: Pick<PullRequestActivity, "reviewThreads" | "overviewThreads"> | null,
): ReadonlyArray<PullRequestConversationThread> {
  if (!activity) return [];
  return pullRequestConversationThreads(activity);
}

export function formatConversationThreadLocation(
  thread: Pick<PullRequestConversationThread, "path" | "line">,
): string {
  if (!thread.path) return "Overview thread";
  return thread.line !== null ? `${thread.path}:${thread.line}` : thread.path;
}

// ---------------------------------------------------------------------------
// Merge methods & capability / viewerPermissions guards
// ---------------------------------------------------------------------------

const MERGE_METHOD_PRIORITY: ReadonlyArray<PullRequestMergeMethod> = [
  "squash",
  "merge",
  "rebase",
  "fast-forward",
];

export function resolvePullRequestPreferredMergeSetting(
  settings: ServerSettings | null | undefined,
  projectId: ProjectId | null,
): PullRequestMergeMethod | null {
  if (!settings) return null;
  return resolveProjectSettings(settings, projectId).settings.pullRequestMergeMethod ?? null;
}

export function allowedPullRequestMergeMethods(
  detail: PullRequestMergeableDetail | null,
): ReadonlyArray<PullRequestMergeMethod> {
  if (!detail) return [];
  return detail.capabilities.mergeMethods.filter(
    (method) => detail.mergeCapabilities[method] === true,
  );
}

export function resolvePreferredMergeMethod(
  detail: PullRequestMergeableDetail | null,
  preferredSetting: PullRequestMergeMethod | null = null,
): PullRequestMergeMethod | null {
  const allowed = allowedPullRequestMergeMethods(detail);
  if (allowed.length === 0) return null;
  if (preferredSetting && allowed.includes(preferredSetting)) {
    return preferredSetting;
  }
  for (const method of MERGE_METHOD_PRIORITY) {
    if (allowed.includes(method)) return method;
  }
  return allowed[0] ?? null;
}

export function canPerformPullRequestAction(
  detail: PullRequestCapabilitySubject | null,
  action: PullRequestAction,
): boolean {
  if (!detail) return false;
  return (
    detail.capabilities.actions.includes(action) &&
    detail.viewerPermissions.actions.includes(action)
  );
}

export interface PullRequestLifecycleActionItem {
  readonly action: PullRequestAction;
  readonly label: string;
  readonly tone: SurfaceSemanticTone;
  readonly mergeMethod?: PullRequestMergeMethod;
}

export function deriveAvailablePullRequestActions(
  detail: PullRequestActionableDetail | null,
  preferredSetting: PullRequestMergeMethod | null = null,
): ReadonlyArray<PullRequestLifecycleActionItem> {
  if (!detail) return [];
  const items: PullRequestLifecycleActionItem[] = [];
  const mergeMethod = resolvePreferredMergeMethod(detail, preferredSetting);
  const canMergeNow = !detail.isDraft && detail.mergeability !== "conflicting";

  if (detail.state === "open") {
    if (canMergeNow && canPerformPullRequestAction(detail, "merge") && mergeMethod !== null) {
      items.push({
        action: "merge",
        label: `merge:${mergeMethod}`,
        tone: "success",
        mergeMethod,
      });
    }

    const draftToggle: PullRequestAction = detail.isDraft ? "ready" : "draft";
    if (canPerformPullRequestAction(detail, draftToggle)) {
      items.push({
        action: draftToggle,
        label: draftToggle,
        tone: "info",
      });
    }

    if (canPerformPullRequestAction(detail, "update-branch")) {
      items.push({
        action: "update-branch",
        label: "sync",
        tone: "info",
      });
    }

    if (detail.autoMergeEnabled === true) {
      if (canPerformPullRequestAction(detail, "disable-auto-merge")) {
        items.push({
          action: "disable-auto-merge",
          label: "auto:on",
          tone: "muted",
        });
      }
    } else if (
      canMergeNow &&
      canPerformPullRequestAction(detail, "enable-auto-merge") &&
      mergeMethod !== null
    ) {
      items.push({
        action: "enable-auto-merge",
        label: "auto:off",
        tone: "muted",
        mergeMethod,
      });
    }

    if (
      (detail.workflowApprovalsRequired ?? 0) > 0 &&
      canPerformPullRequestAction(detail, "approve-workflows")
    ) {
      items.push({
        action: "approve-workflows",
        label: "approve-ci",
        tone: "warning",
      });
    }

    if (canPerformPullRequestAction(detail, "close")) {
      items.push({
        action: "close",
        label: "close",
        tone: "error",
      });
    }
  } else if (detail.state === "closed") {
    if (canPerformPullRequestAction(detail, "reopen")) {
      items.push({
        action: "reopen",
        label: "reopen",
        tone: "success",
      });
    }
  } else if (detail.state === "merged") {
    if (canPerformPullRequestAction(detail, "revert")) {
      items.push({
        action: "revert",
        label: "revert",
        tone: "warning",
      });
    }
  }

  if (
    detail.state !== "open" &&
    detail.capabilities.deleteBranch === true &&
    canPerformPullRequestAction(detail, "delete-branch")
  ) {
    items.push({
      action: "delete-branch",
      label: "delete-branch",
      tone: "error",
    });
  }

  return items;
}

export function canCommentOnPullRequest(detail: PullRequestCapabilitySubject | null): boolean {
  return detail !== null && detail.capabilities.comment && detail.viewerPermissions.comment;
}

export function canInlineCommentOnPullRequest(detail: PullRequestCapabilitySubject | null): boolean {
  return (
    detail !== null &&
    detail.capabilities.review.inlineComment &&
    detail.viewerPermissions.comment
  );
}

export function canReplyToPullRequestThread(detail: PullRequestCapabilitySubject | null): boolean {
  return (
    detail !== null &&
    detail.capabilities.review.reply &&
    detail.viewerPermissions.comment
  );
}

export function canResolvePullRequestConversationThread(
  detail: PullRequestCapabilitySubject | null,
  thread: Pick<PullRequestConversationThread, "canResolve">,
): boolean {
  return (
    detail !== null &&
    detail.capabilities.review.resolve &&
    canResolvePullRequestThread(detail, thread)
  );
}

export function allowedPullRequestReviewVerdicts(
  detail: PullRequestCapabilitySubject | null,
): ReadonlyArray<PullRequestReviewVerdict> {
  if (!detail) return [];
  return detail.capabilities.review.verdicts.filter((verdict) =>
    detail.viewerPermissions.verdicts.includes(verdict),
  );
}

// ---------------------------------------------------------------------------
// URL-keyed PR selection
// ---------------------------------------------------------------------------

export interface ResolvedPullRequestSelection<T extends { readonly url: string }> {
  readonly item: T | null;
  readonly index: number;
  readonly url: string | null;
}

export function resolvePullRequestSelection<T extends { readonly url: string }>(
  items: ReadonlyArray<T>,
  selectedUrl: string | null,
): ResolvedPullRequestSelection<T> {
  if (items.length === 0) {
    return { item: null, index: -1, url: null };
  }
  if (selectedUrl !== null) {
    const idx = items.findIndex((item) => item.url === selectedUrl);
    if (idx >= 0) {
      return { item: items[idx]!, index: idx, url: selectedUrl };
    }
  }
  const first = items[0]!;
  return { item: first, index: 0, url: first.url };
}

export function stepPullRequestSelection<T extends { readonly url: string }>(
  items: ReadonlyArray<T>,
  currentUrl: string | null,
  delta: 1 | -1,
): string | null {
  if (items.length === 0) return null;
  const resolved = resolvePullRequestSelection(items, currentUrl);
  const nextIndex = Math.max(0, Math.min(items.length - 1, resolved.index + delta));
  return items[nextIndex]?.url ?? null;
}

// ---------------------------------------------------------------------------
// Pull Requests Surface filter cycling & Chord resolution
// ---------------------------------------------------------------------------

export const PULL_REQUEST_STATE_FILTER_ORDER: ReadonlyArray<PullRequestListState> = [
  "open",
  "merged",
  "closed",
  "all",
];

export const PULL_REQUEST_INVOLVEMENT_FILTER_ORDER: ReadonlyArray<PullRequestInvolvement> = [
  "all",
  "reviewing",
  "authored",
];

function cycleOption<T>(options: ReadonlyArray<T>, current: T, delta: 1 | -1): T {
  const idx = options.indexOf(current);
  const base = idx >= 0 ? idx : 0;
  return options[(base + delta + options.length) % options.length]!;
}

export function cyclePullRequestStateFilter(
  current: PullRequestListState,
  delta: 1 | -1 = 1,
): PullRequestListState {
  return cycleOption(PULL_REQUEST_STATE_FILTER_ORDER, current, delta);
}

export function cyclePullRequestInvolvementFilter(
  current: PullRequestInvolvement,
  delta: 1 | -1 = 1,
): PullRequestInvolvement {
  return cycleOption(PULL_REQUEST_INVOLVEMENT_FILTER_ORDER, current, delta);
}

export function formatPullRequestInvolvementLabel(involvement: PullRequestInvolvement): string {
  switch (involvement) {
    case "all":
      return "all";
    case "reviewing":
      return "review";
    case "authored":
      return "mine";
  }
}

export interface SurfaceFilterKeyEvent {
  readonly name: string;
  readonly ctrl?: boolean;
  readonly option?: boolean;
  readonly meta?: boolean;
  readonly super?: boolean;
  readonly shift?: boolean;
}

export type SurfaceFilterKeyAction = "cycle-state" | "cycle-involvement" | null;

export function resolvePullRequestFilterKeyAction(
  key: SurfaceFilterKeyEvent,
): SurfaceFilterKeyAction {
  if (key.ctrl || key.option || key.meta || key.super || key.shift) return null;
  if (key.name === "f") return "cycle-state";
  if (key.name === "w") return "cycle-involvement";
  return null;
}
