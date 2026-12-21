import { describe, expect, test } from "bun:test";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  type PullRequestActivity,
  type PullRequestCheckStatus,
  type PullRequestOverviewThread,
  type PullRequestReviewGuide,
  type PullRequestReviewGuideResult,
  type PullRequestReviewThread,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  allowedPullRequestMergeMethods,
  allowedPullRequestReviewVerdicts,
  canCommentOnPullRequest,
  canInlineCommentOnPullRequest,
  canPerformPullRequestAction,
  canReplyToPullRequestThread,
  canResolvePullRequestConversationThread,
  cyclePullRequestInvolvementFilter,
  cyclePullRequestStateFilter,
  deriveAvailablePullRequestActions,
  derivePullRequestCheckPresentation,
  derivePullRequestConversationThreads,
  deriveReviewGuidePresentation,
  formatConversationThreadLocation,
  formatPullRequestInvolvementLabel,
  resolvePreferredMergeMethod,
  resolvePullRequestFilterKeyAction,
  resolvePullRequestPreferredMergeSetting,
  resolvePullRequestSelection,
  stepPullRequestSelection,
  type PullRequestActionableDetail,
  type PullRequestCheckPresentation,
} from "../src/state/pullRequestsSurface.ts";

function makeDetail(
  overrides: Partial<PullRequestActionableDetail> = {},
): PullRequestActionableDetail {
  return {
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    capabilities: {
      diff: true,
      comment: true,
      actions: [
        "merge",
        "ready",
        "draft",
        "close",
        "reopen",
        "revert",
        "delete-branch",
        "update-branch",
        "enable-auto-merge",
        "disable-auto-merge",
        "approve-workflows",
      ],
      mergeMethods: ["merge", "squash", "rebase", "fast-forward"],
      deleteBranch: true,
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
        "revert",
        "delete-branch",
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
    expect(pres.notices[0]?.message).toContain("Press G to refresh.");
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

  test("surfaces Failed state without duplicate blocks when guide is null, and with notice when older guide exists", () => {
    const failedWithoutGuide = {
      currentHeadSha: "sha-new",
      guide: null,
      run: { _tag: "Failed", headSha: "sha-new", detail: "Provider timed out" },
    } as unknown as PullRequestReviewGuideResult;

    const presNoGuide = deriveReviewGuidePresentation(failedWithoutGuide);
    expect(presNoGuide.guide).toBeNull();
    expect(presNoGuide.failure).toBe("Provider timed out");
    expect(presNoGuide.notices).toHaveLength(0);
    expect(presNoGuide.emptyMessage).toContain("Provider timed out");
    expect(presNoGuide.emptyMessage).toContain("Press G to retry.");

    const failedWithStaleGuide = {
      currentHeadSha: "sha-new",
      guide: makeGuide("sha-old"),
      run: { _tag: "Failed", headSha: "sha-new", detail: "Rate limit exceeded" },
    } as unknown as PullRequestReviewGuideResult;

    const presWithGuide = deriveReviewGuidePresentation(failedWithStaleGuide);
    expect(presWithGuide.guide).not.toBeNull();
    expect(presWithGuide.notices.map((n) => n.kind)).toEqual(["failed", "stale"]);
    expect(presWithGuide.notices[0]?.message).toContain("Rate limit exceeded");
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

  test("resolves per-project pullRequestMergeMethod override before global default", () => {
    const projA = ProjectId.make("proj-a");
    const projB = ProjectId.make("proj-b");
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      pullRequestMergeMethod: "squash",
      projectSettingsOverrides: {
        [projA]: {
          pullRequestMergeMethod: "fast-forward",
        },
      },
    };

    expect(resolvePullRequestPreferredMergeSetting(settings, projA)).toBe("fast-forward");
    expect(resolvePullRequestPreferredMergeSetting(settings, projB)).toBe("squash");
    expect(resolvePullRequestPreferredMergeSetting(null, projA)).toBeNull();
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
      isDraft: false,
      workflowApprovalsRequired: 2,
      mergeCapabilities: {
        merge: false,
        squash: false,
        rebase: false,
        "fast-forward": true,
      },
      viewerPermissions: {
        actions: ["merge", "draft", "approve-workflows"],
        comment: true,
        resolve: true,
        verdicts: ["comment", "approve"],
        requestReviewers: false,
      },
    });

    const actions = deriveAvailablePullRequestActions(ffMergeWithApprovals);
    expect(actions.map((a) => `${a.action}:${a.mergeMethod ?? ""}`)).toEqual([
      "merge:fast-forward",
      "draft:",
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

  test("suppresses merge and enable-auto-merge on draft or conflicting PRs", () => {
    const draftPr = makeDetail({ isDraft: true });
    const draftActions = deriveAvailablePullRequestActions(draftPr);
    expect(draftActions.some((a) => a.action === "merge")).toBe(false);
    expect(draftActions.some((a) => a.action === "enable-auto-merge")).toBe(false);
    expect(draftActions.some((a) => a.action === "ready")).toBe(true);

    const conflictingPr = makeDetail({ mergeability: "conflicting" });
    const conflictActions = deriveAvailablePullRequestActions(conflictingPr);
    expect(conflictActions.some((a) => a.action === "merge")).toBe(false);
    expect(conflictActions.some((a) => a.action === "enable-auto-merge")).toBe(false);
    expect(conflictActions.some((a) => a.action === "update-branch")).toBe(true);
    expect(conflictActions.some((a) => a.action === "close")).toBe(true);
  });

  test("surfaces revert and delete-branch on merged and closed PRs when supported and permitted", () => {
    const mergedPr = makeDetail({ state: "merged" });
    expect(deriveAvailablePullRequestActions(mergedPr).map((a) => a.action)).toEqual([
      "revert",
      "delete-branch",
    ]);

    const mergedWithoutDeleteBranchCap = makeDetail({
      state: "merged",
      capabilities: { ...makeDetail().capabilities, deleteBranch: false },
    });
    expect(
      deriveAvailablePullRequestActions(mergedWithoutDeleteBranchCap).map((a) => a.action),
    ).toEqual(["revert"]);

    const closedPr = makeDetail({ state: "closed" });
    expect(deriveAvailablePullRequestActions(closedPr).map((a) => a.action)).toEqual([
      "reopen",
      "delete-branch",
    ]);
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

describe("URL-keyed PR selection and composer reset", () => {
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

  test("preserves open draft when list reorders around same PR URL, and resets composers when filter removes selected PR", () => {
    let items: ReadonlyArray<(typeof prs)[number]> = prs;
    let selectedPrUrl: string | null = prs[1].url;
    let activeUrl = resolvePullRequestSelection(items, selectedPrUrl).url;
    let commentOpen = true;
    let commentBody = "Looks great!";
    let replyThreadId: string | null = "rt-1";

    const syncSelection = () => {
      const nextUrl = resolvePullRequestSelection(items, selectedPrUrl).url;
      if (nextUrl !== activeUrl) {
        activeUrl = nextUrl;
        commentOpen = false;
        commentBody = "";
        replyThreadId = null;
      }
    };

    // Reordering keeps PR #2 selected and leaves open composers intact
    items = [prs[2], prs[0], prs[1]];
    syncSelection();
    expect(activeUrl).toBe(prs[1].url);
    expect(commentOpen).toBe(true);
    expect(commentBody).toBe("Looks great!");
    expect(replyThreadId).toBe("rt-1");

    // Filtering out PR #2 switches selection to PR #1 and resets open composers
    items = [prs[0], prs[2]];
    syncSelection();
    expect(activeUrl).toBe(prs[0].url);
    expect(commentOpen).toBe(false);
    expect(commentBody).toBe("");
    expect(replyThreadId).toBeNull();

    // Re-open composer on PR #1 then explicitly switch to PR #3
    commentOpen = true;
    commentBody = "Another comment";
    selectedPrUrl = prs[2].url;
    syncSelection();
    expect(activeUrl).toBe(prs[2].url);
    expect(commentOpen).toBe(false);
    expect(commentBody).toBe("");
  });

  test("steps URL selection safely within list bounds", () => {
    expect(stepPullRequestSelection(prs, prs[0].url, 1)).toBe(prs[1].url);
    expect(stepPullRequestSelection(prs, prs[2].url, 1)).toBe(prs[2].url);
    expect(stepPullRequestSelection(prs, prs[0].url, -1)).toBe(prs[0].url);
    expect(stepPullRequestSelection([], null, 1)).toBeNull();
  });
});

describe("Pull Requests Surface filter cycling", () => {
  test("cycles state filter across open, merged, closed, and all", () => {
    expect(cyclePullRequestStateFilter("open")).toBe("merged");
    expect(cyclePullRequestStateFilter("merged")).toBe("closed");
    expect(cyclePullRequestStateFilter("closed")).toBe("all");
    expect(cyclePullRequestStateFilter("all")).toBe("open");
    expect(cyclePullRequestStateFilter("open", -1)).toBe("all");
  });

  test("cycles involvement filter across all, reviewing, and authored with display labels", () => {
    expect(cyclePullRequestInvolvementFilter("all")).toBe("reviewing");
    expect(cyclePullRequestInvolvementFilter("reviewing")).toBe("authored");
    expect(cyclePullRequestInvolvementFilter("authored")).toBe("all");
    expect(cyclePullRequestInvolvementFilter("all", -1)).toBe("authored");

    expect(formatPullRequestInvolvementLabel("all")).toBe("all");
    expect(formatPullRequestInvolvementLabel("reviewing")).toBe("review");
    expect(formatPullRequestInvolvementLabel("authored")).toBe("mine");
  });

  test("maps bare f and w Chords to filter cycling and ignores modified Chords", () => {
    expect(resolvePullRequestFilterKeyAction({ name: "f" })).toBe("cycle-state");
    expect(resolvePullRequestFilterKeyAction({ name: "w" })).toBe("cycle-involvement");
    expect(resolvePullRequestFilterKeyAction({ name: "f", ctrl: true })).toBeNull();
    expect(resolvePullRequestFilterKeyAction({ name: "f", option: true })).toBeNull();
    expect(resolvePullRequestFilterKeyAction({ name: "f", meta: true })).toBeNull();
    expect(resolvePullRequestFilterKeyAction({ name: "f", super: true })).toBeNull();
    expect(resolvePullRequestFilterKeyAction({ name: "f", shift: true })).toBeNull();
    expect(resolvePullRequestFilterKeyAction({ name: "w", ctrl: true })).toBeNull();
    expect(resolvePullRequestFilterKeyAction({ name: "w", shift: true })).toBeNull();
    expect(resolvePullRequestFilterKeyAction({ name: "j" })).toBeNull();
  });
});
