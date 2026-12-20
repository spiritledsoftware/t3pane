import { canResolvePullRequestThread } from "@t3tools/client-runtime/pull-request-editing";
import { reviewGuideState } from "@t3tools/client-runtime/review-guide-tour";
import {
  pullRequestConversationThreads,
  type PullRequestAction,
  type PullRequestActivity,
  type PullRequestCheckStatus,
  type PullRequestConversationThread,
  type PullRequestDetail,
  type PullRequestMergeMethod,
  type PullRequestReviewGuide,
  type PullRequestReviewGuideResult,
  type PullRequestReviewVerdict,
} from "@t3tools/contracts";
import type { SurfaceSemanticTone, SurfaceStatusIcon } from "./secondarySurfaces.ts";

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

  if (state.failure !== null) {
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
      message: "Review Guide is stale — newer commits have been pushed. Press g to refresh.",
    });
  }

  const emptyMessage = state.running
    ? "Generating AI Review Guide…"
    : state.failure !== null
      ? "Review Guide generation failed. Press g to retry."
      : "No review guide generated yet for this PR. Press g to generate one.";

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

type ActionableDetail = Pick<
  PullRequestDetail,
  | "state"
  | "isDraft"
  | "capabilities"
  | "viewerPermissions"
  | "mergeCapabilities"
  | "autoMergeEnabled"
  | "workflowApprovalsRequired"
>;

const MERGE_METHOD_PRIORITY: ReadonlyArray<PullRequestMergeMethod> = [
  "squash",
  "merge",
  "rebase",
  "fast-forward",
];

export function allowedPullRequestMergeMethods(
  detail: Pick<PullRequestDetail, "capabilities" | "mergeCapabilities"> | null,
): ReadonlyArray<PullRequestMergeMethod> {
  if (!detail) return [];
  return detail.capabilities.mergeMethods.filter(
    (method) => detail.mergeCapabilities[method] === true,
  );
}

export function resolvePreferredMergeMethod(
  detail: Pick<PullRequestDetail, "capabilities" | "mergeCapabilities"> | null,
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
  detail: Pick<PullRequestDetail, "capabilities" | "viewerPermissions"> | null,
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
  detail: ActionableDetail | null,
  preferredSetting: PullRequestMergeMethod | null = null,
): ReadonlyArray<PullRequestLifecycleActionItem> {
  if (!detail) return [];
  const items: PullRequestLifecycleActionItem[] = [];
  const mergeMethod = resolvePreferredMergeMethod(detail, preferredSetting);

  if (detail.state === "open") {
    if (canPerformPullRequestAction(detail, "merge") && mergeMethod !== null) {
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
  }

  return items;
}

export function canCommentOnPullRequest(
  detail: Pick<PullRequestDetail, "capabilities" | "viewerPermissions"> | null,
): boolean {
  return detail !== null && detail.capabilities.comment && detail.viewerPermissions.comment;
}

export function canInlineCommentOnPullRequest(
  detail: Pick<PullRequestDetail, "capabilities" | "viewerPermissions"> | null,
): boolean {
  return (
    detail !== null &&
    detail.capabilities.review.inlineComment &&
    detail.viewerPermissions.comment
  );
}

export function canReplyToPullRequestThread(
  detail: Pick<PullRequestDetail, "capabilities" | "viewerPermissions"> | null,
): boolean {
  return (
    detail !== null &&
    detail.capabilities.review.reply &&
    detail.viewerPermissions.comment
  );
}

export function canResolvePullRequestConversationThread(
  detail: Pick<PullRequestDetail, "capabilities" | "viewerPermissions"> | null,
  thread: Pick<PullRequestConversationThread, "canResolve">,
): boolean {
  return (
    detail !== null &&
    detail.capabilities.review.resolve &&
    canResolvePullRequestThread(detail, thread)
  );
}

export function allowedPullRequestReviewVerdicts(
  detail: Pick<PullRequestDetail, "capabilities" | "viewerPermissions"> | null,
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
