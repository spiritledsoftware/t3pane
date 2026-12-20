import { beforeAll, describe, expect, test } from "bun:test";
import type {
  PullRequestActivity,
  PullRequestCheckStatus,
  PullRequestDetail,
  PullRequestOverviewThread,
  PullRequestReviewGuide,
  PullRequestReviewGuideResult,
  PullRequestReviewThread,
} from "@t3tools/contracts";
import { ensureGtInitialized } from "../src/runtime/clientRuntime.ts";
import {
  allowedPullRequestMergeMethods,
  allowedPullRequestReviewVerdicts,
  canCommentOnPullRequest,
  canInlineCommentOnPullRequest,
  canPerformPullRequestAction,
  canReplyToPullRequestThread,
  canResolvePullRequestConversationThread,
  deriveAvailablePullRequestActions,
  derivePullRequestCheckPresentation,
  derivePullRequestConversationThreads,
  deriveReviewGuidePresentation,
  formatConversationThreadLocation,
  resolvePreferredMergeMethod,
  resolvePullRequestSelection,
  stepPullRequestSelection,
  type PullRequestCheckPresentation,
} from "../src/state/pullRequestsSurface.ts";

function makeDetail(
  overrides: Partial<
    Pick<
      PullRequestDetail,
      | "state"
      | "isDraft"
      | "capabilities"
      | "viewerPermissions"
      | "mergeCapabilities"
      | "autoMergeEnabled"
      | "workflowApprovalsRequired"
    >
  > = {},
): Pick<
  PullRequestDetail,
  | "state"
  | "isDraft"
  | "capabilities"
  | "viewerPermissions"
  | "mergeCapabilities"
  | "autoMergeEnabled"
  | "workflowApprovalsRequired"
> {
  return {
    state: "open",
    isDraft: false,
    capabilities: {
      diff: true,
      comment: true,
      actions: [
        "merge",
        "ready",
        "draft",
        "close",
        "reopen",
        "update-branch",
        "enable-auto-merge",
        "disable-auto-merge",
        "approve-workflows",
      ],
      mergeMethods: ["merge", "squash", "rebase", "fast-forward"],
      search: true,
      review: {
        inlineComment: true,
        reply: true,
        resolve: true,
        verdicts: ["comment", "approve", "request-changes"],
      },
      reviewers: {
        request: true,
        listCandidates: true,
      },
    },
    viewerPermissions: {
      actions: [
        "merge",
        "ready",
        "draft",
        "close",
        "reopen",
        "update-branch",
        "enable-auto-merge",
        "disable-auto-merge",
        "approve-workflows",
      ],
      comment: true,
      resolve: true,
      verdicts: ["comment", "approve", "request-changes"],
      requestReviewers: true,
    },
    mergeCapabilities: {
      merge: true,
      squash: true,
      rebase: true,
      "fast-forward": false,
    },
    autoMergeEnabled: false,
    ...overrides,
  };
}

function makeGuide(headSha: string): PullRequestReviewGuide {
  return {
    headSha,
    generatedAt: "2026-01-01T00:00:00.000Z",
    summary: "Summary of changes",
    stops: [
      {
        id: "stop-1",
        title: "Entry point",
        summary: "Updated entry point",
        files: [{ path: "src/index.ts", reason: "main" }],
        excerpts: [],
        notes: [],
        questions: [],
      },
    ],
  } as unknown as PullRequestReviewGuide;
}

beforeAll(async () => {
  await ensureGtInitialized();
});

describe("PullRequestCheckStatus presentation", () => {
  test("distinguishes all 7 PullRequestCheckStatus states accurately", () => {
    const cases: ReadonlyArray<
      readonly [PullRequestCheckStatus, PullRequestCheckPresentation]
    > = [
      ["success", { tone: "success", icon: "done", label: "passed" }],
      ["failure", { tone: "error", icon: "error", label: "failed" }],
      ["cancelled", { tone: "error", icon: "error", label: "cancelled" }],
      ["action-required", { tone: "warning", icon: "warning", label: "action required" }],
      ["pending", { tone: "info", icon: "running", label: "pending" }],
      ["skipped", { tone: "muted", icon: "idle", label: "skipped" }],
      ["neutral", { tone: "muted", icon: "idle", label: "neutral" }],
    ];

    for (const [status, expected] of cases) {
      expect(derivePullRequestCheckPresentation(status)).toEqual(expected);
    }
  });
});

describe("AI Review Guide presentation", () => {
  test("surfaces stale state when saved guide headSha differs from currentHeadSha", () => {
    const data = {
      currentHeadSha: "sha-new",
      guide: makeGuide("sha-old"),
      run: null,
    } as unknown as PullRequestReviewGuideResult;

    const pres = deriveReviewGuidePresentation(data);
    expect(pres.guide).not.toBeNull();
    expect(pres.stale).toBe(true);
    expect(pres.running).toBe(false);
    expect(pres.failure).toBeNull();
    expect(pres.notices).toHaveLength(1);
    expect(pres.notices[0]?.kind).toBe("stale");
    expect(pres.notices[0]?.tone).toBe("warning");
  });

  test("surfaces Running-during-rewrite notice while preserving the existing guide", () => {
    const data = {
      currentHeadSha: "sha-new",
      guide: makeGuide("sha-old"),
      run: { _tag: "Running", headSha: "sha-new" },
    } as unknown as PullRequestReviewGuideResult;

    const pres = deriveReviewGuidePresentation(data);
    expect(pres.guide).not.toBeNull();
    expect(pres.running).toBe(true);
    expect(pres.stale).toBe(true);
    expect(pres.notices.some((n) => n.kind === "running" && n.tone === "info")).toBe(true);
  });

  test("surfaces Failed state with failure detail both with and without an older guide", () => {
    const failedWithoutGuide = {
      currentHeadSha: "sha-new",
      guide: null,
      run: { _tag: "Failed", headSha: "sha-new", detail: "Provider timed out" },
    } as unknown as PullRequestReviewGuideResult;

    const presNoGuide = deriveReviewGuidePresentation(failedWithoutGuide);
    expect(presNoGuide.guide).toBeNull();
    expect(presNoGuide.failure).toBe("Provider timed out");
    expect(presNoGuide.notices).toHaveLength(1);
    expect(presNoGuide.notices[0]).toMatchObject({
      kind: "failed",
      tone: "error",
      icon: "error",
    });
    expect(presNoGuide.notices[0]?.message).toContain("Provider timed out");

    const failedWithStaleGuide = {
      currentHeadSha: "sha-new",
      guide: makeGuide("sha-old"),
      run: { _tag: "Failed", headSha: "sha-new", detail: "Rate limit exceeded" },
    } as unknown as PullRequestReviewGuideResult;

    const presWithGuide = deriveReviewGuidePresentation(failedWithStaleGuide);
    expect(presWithGuide.guide).not.toBeNull();
    expect(presWithGuide.notices.map((n) => n.kind)).toEqual(["failed", "stale"]);
  });
});

describe("PR conversation threads (reviewThreads + overviewThreads)", () => {
  test("includes overviewThreads via pullRequestConversationThreads and formats locations", () => {
    const reviewThread = {
      id: "rt-1",
      path: "src/app.ts",
      line: 42,
      side: "right",
      isResolved: false,
      isOutdated: false,
      comments: [],
    } as unknown as PullRequestReviewThread;

    const overviewThread = {
      id: "ot-1",
      path: null,
      line: null,
      side: "right",
      isResolved: false,
      isOutdated: false,
      comments: [],
    } as unknown as PullRequestOverviewThread;

    const activity: Pick<PullRequestActivity, "reviewThreads" | "overviewThreads"> = {
      reviewThreads: [reviewThread],
      overviewThreads: [overviewThread],
    };

    const threads = derivePullRequestConversationThreads(activity);
    expect(threads.map((t) => t.id)).toEqual(["rt-1", "ot-1"]);
    expect(formatConversationThreadLocation(threads[0]!)).toBe("src/app.ts:42");
    expect(formatConversationThreadLocation(threads[1]!)).toBe("Overview thread");
  });
});

describe("PR merge methods and capability/permission gating", () => {
  test("respects capabilities.mergeMethods and mergeCapabilities including fast-forward", () => {
    const ffOnly = makeDetail({
      mergeCapabilities: {
        merge: false,
        squash: false,
        rebase: false,
        "fast-forward": true,
      },
    });
    expect(allowedPullRequestMergeMethods(ffOnly)).toEqual(["fast-forward"]);
    expect(resolvePreferredMergeMethod(ffOnly)).toBe("fast-forward");

    const noneAllowed = makeDetail({
      mergeCapabilities: {
        merge: false,
        squash: false,
        rebase: false,
        "fast-forward": false,
      },
    });
    expect(allowedPullRequestMergeMethods(noneAllowed)).toEqual([]);
    expect(resolvePreferredMergeMethod(noneAllowed)).toBeNull();

    const preferredSettingHonored = makeDetail({
      mergeCapabilities: {
        merge: true,
        squash: true,
        rebase: true,
        "fast-forward": true,
      },
    });
    expect(resolvePreferredMergeMethod(preferredSettingHonored, "fast-forward")).toBe(
      "fast-forward",
    );
  });

  test("gates lifecycle actions on both capabilities and viewerPermissions", () => {
    const readOnlyViewer = makeDetail({
      viewerPermissions: {
        actions: [],
        comment: false,
        resolve: false,
        verdicts: [],
        requestReviewers: false,
      },
    });
    expect(canPerformPullRequestAction(readOnlyViewer, "merge")).toBe(false);
    expect(deriveAvailablePullRequestActions(readOnlyViewer)).toEqual([]);
    expect(canCommentOnPullRequest(readOnlyViewer)).toBe(false);
    expect(canInlineCommentOnPullRequest(readOnlyViewer)).toBe(false);
    expect(canReplyToPullRequestThread(readOnlyViewer)).toBe(false);
    expect(allowedPullRequestReviewVerdicts(readOnlyViewer)).toEqual([]);

    const ffMergeWithApprovals = makeDetail({
      isDraft: true,
      workflowApprovalsRequired: 2,
      mergeCapabilities: {
        merge: false,
        squash: false,
        rebase: false,
        "fast-forward": true,
      },
      viewerPermissions: {
        actions: ["merge", "ready", "approve-workflows"],
        comment: true,
        resolve: true,
        verdicts: ["comment", "approve"],
        requestReviewers: false,
      },
    });

    const actions = deriveAvailablePullRequestActions(ffMergeWithApprovals);
    expect(actions.map((a) => `${a.action}:${a.mergeMethod ?? ""}`)).toEqual([
      "merge:fast-forward",
      "ready:",
      "approve-workflows:",
    ]);
    expect(allowedPullRequestReviewVerdicts(ffMergeWithApprovals)).toEqual(["comment", "approve"]);

    expect(
      canResolvePullRequestConversationThread(ffMergeWithApprovals, { canResolve: true }),
    ).toBe(true);
    expect(
      canResolvePullRequestConversationThread(ffMergeWithApprovals, { canResolve: false }),
    ).toBe(false);
  });

  test("omits merge and enable-auto-merge when no merge method is allowed", () => {
    const noMethods = makeDetail({
      mergeCapabilities: { merge: false, squash: false, rebase: false, "fast-forward": false },
    });
    const actions = deriveAvailablePullRequestActions(noMethods);
    expect(actions.some((a) => a.action === "merge")).toBe(false);
    expect(actions.some((a) => a.action === "enable-auto-merge")).toBe(false);
    expect(actions.some((a) => a.action === "close")).toBe(true);
  });
});

describe("URL-keyed PR selection", () => {
  const prs = [
    { url: "https://github.com/org/repo/pull/1", number: 1 },
    { url: "https://github.com/org/repo/pull/2", number: 2 },
    { url: "https://github.com/org/repo/pull/3", number: 3 },
  ] as const;

  test("preserves selection by URL across reordering and falls back to first when filtered out", () => {
    const reordered = [prs[2], prs[0], prs[1]];
    const kept = resolvePullRequestSelection(reordered, prs[1].url);
    expect(kept.item?.number).toBe(2);
    expect(kept.index).toBe(2);
    expect(kept.url).toBe(prs[1].url);

    const filteredOut = resolvePullRequestSelection([prs[0], prs[2]], prs[1].url);
    expect(filteredOut.item?.number).toBe(1);
    expect(filteredOut.index).toBe(0);
    expect(filteredOut.url).toBe(prs[0].url);

    const empty = resolvePullRequestSelection([], prs[1].url);
    expect(empty).toEqual({ item: null, index: -1, url: null });
  });

  test("steps URL selection safely within list bounds", () => {
    expect(stepPullRequestSelection(prs, prs[0].url, 1)).toBe(prs[1].url);
    expect(stepPullRequestSelection(prs, prs[2].url, 1)).toBe(prs[2].url);
    expect(stepPullRequestSelection(prs, prs[0].url, -1)).toBe(prs[0].url);
    expect(stepPullRequestSelection([], null, 1)).toBeNull();
  });
});
