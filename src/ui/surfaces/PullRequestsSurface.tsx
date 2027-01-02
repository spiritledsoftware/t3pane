import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  PullRequestAction,
  PullRequestInvolvement,
  PullRequestListState,
  PullRequestMergeMethod,
  PullRequestReviewCommentDraft,
  PullRequestReviewVerdict,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import {
  allowedPullRequestReviewVerdicts,
  canCommentOnPullRequest,
  canInlineCommentOnPullRequest,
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
  resolvePullRequestFilterKeyAction,
  resolvePullRequestPreferredMergeSetting,
  resolvePullRequestSelection,
  stepPullRequestSelection,
} from "../../state/pullRequestsSurface.ts";
import { clampSelectionIndex } from "../../state/secondarySurfaces.ts";
import { runCheckedAtomCommand } from "../../state/threadExecution.ts";
import { formatRelativeTime, toneColor, truncateText, useSurfaceKeyContext, useT3Ui } from "../context.tsx";
import { MarkdownView } from "../components/MarkdownView.tsx";
import { AutoScrollBox, KeyHintsBar, QuietAction, RailBlock, SurfaceHeader, TabStrip, TextInput, ToastStack } from "../components/Primitives.tsx";
import {
  lineToPullRequestReviewPosition,
  parseUnifiedPatch,
  type ParsedPatchLine,
} from "../diff/patchParser.ts";
import { computeTwoColumnLayout } from "../paneLayout.ts";
import { usePaneWidth } from "../paneWidth.tsx";

type PrDetailTab = "summary" | "timeline" | "diff" | "guide";

export function PullRequestsSurface(props: {
  readonly focused?: boolean;
  readonly standalone?: boolean;
}) {
  const ui = useT3Ui();
  const dims = useTerminalDimensions();
  const paneWidth = usePaneWidth();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;
  const splitLayout = createMemo(() => computeTwoColumnLayout(paneWidth(), dims().height));

  const [prState, setPrState] = createSignal<PullRequestListState>("open");
  const [involvement, setInvolvement] = createSignal<PullRequestInvolvement>("all");
  const [search, setSearch] = createSignal("");
  const [searchFocused, setSearchFocused] = createSignal(false);
  const [selectedPrUrl, setSelectedPrUrl] = createSignal<string | null>(
    ui.appState.selectedPrUrl(),
  );
  const [detailTab, setDetailTab] = createSignal<PrDetailTab>("summary");

  // Top-level comment composer
  const [commentOpen, setCommentOpen] = createSignal(false);
  const [commentBody, setCommentBody] = createSignal("");

  // Review thread reply / selection on Timeline tab
  const [selectedThreadIdx, setSelectedThreadIdx] = createSignal(0);
  const [replyThreadId, setReplyThreadId] = createSignal<string | null>(null);
  const [replyBody, setReplyBody] = createSignal("");

  // Line-anchored inline review drafts on Diff tab
  const [diffFileIdx, setDiffFileIdx] = createSignal(0);
  const [diffLineIdx, setDiffLineIdx] = createSignal(0);
  const [inlineDraftOpen, setInlineDraftOpen] = createSignal(false);
  const [inlineDraftBody, setInlineDraftBody] = createSignal("");
  const [draftComments, setDraftComments] = createSignal<ReadonlyArray<PullRequestReviewCommentDraft>>([]);

  // Submit review bar (verdict + summary + all inline draft comments)
  const [reviewSubmitOpen, setReviewSubmitOpen] = createSignal(false);
  const [reviewVerdict, setReviewVerdict] = createSignal<PullRequestReviewVerdict>("comment");
  const [reviewSummary, setReviewSummary] = createSignal("");

  // PR lifecycle action bar (merge, ready/draft, update-branch, auto-merge, close/reopen, approve-workflows)
  const [actionsMenuOpen, setActionsMenuOpen] = createSignal(false);

  const anyModalInput = () =>
    searchFocused() ||
    commentOpen() ||
    replyThreadId() !== null ||
    inlineDraftOpen() ||
    reviewSubmitOpen();

  useSurfaceKeyContext("pull-requests", () => ({
    active: isFocused(),
    editableFocus: isFocused() && anyModalInput(),
  }));

  const envId = () => ui.primaryEnvId();

  const prListRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const e = envId();
      if (!e) return null;
      return ui.runtime.atoms.pullRequests.list({
        environmentId: e,
        input: {
          state: prState(),
          involvement: involvement(),
          limit: 60,
          ...(search().trim() ? { query: search().trim() } : {}),
        },
      });
    },
    AsyncResult.initial(),
  );

  const items = createMemo(() => {
    const r = prListRes();
    return r._tag === "Success" ? r.value.entries : [];
  });

  createEffect(
    on(ui.appState.selectedPrUrl, (wanted) => {
      if (wanted) setSelectedPrUrl(wanted);
    }),
  );

  const selectPrUrl = (url: string) => {
    setSelectedPrUrl(url);
    ui.appState.setSelectedPrUrl(url);
  };

  const selection = createMemo(() => resolvePullRequestSelection(items(), selectedPrUrl()));
  const selectedPr = () => selection().item;

  // Reset open composers, drafts, and per-PR cursors when switching PRs
  createEffect(
    on(
      () => selectedPr()?.url ?? null,
      () => {
        setCommentOpen(false);
        setCommentBody("");
        setReplyThreadId(null);
        setReplyBody("");
        setInlineDraftOpen(false);
        setInlineDraftBody("");
        setReviewSubmitOpen(false);
        setReviewSummary("");
        setReviewVerdict("comment");
        setDiffFileIdx(0);
        setDiffLineIdx(0);
        setSelectedThreadIdx(0);
        setDraftComments([]);
        setActionsMenuOpen(false);
      },
      { defer: true },
    ),
  );

  // Publish active PR reference hint while focused; clear on blur/unmount
  createEffect(() => {
    const pr = selectedPr();
    if (isFocused() && pr) {
      ui.appState.setSurfaceReferenceHint("pull-requests", {
        surface: "pull-requests",
        url: pr.url,
        prNumber: pr.number,
        citeText: `PR #${pr.number}: ${pr.title} (${pr.url})`,
      });
    } else {
      ui.appState.setSurfaceReferenceHint("pull-requests", null);
    }
  });
  onCleanup(() => {
    ui.appState.setSurfaceReferenceHint("pull-requests", null);
  });

  const prDetailRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const e = envId();
      const pr = selectedPr();
      if (!e || !pr) return null;
      return ui.runtime.atoms.pullRequests.detail({
        environmentId: e,
        input: {
          projectId: pr.projectId,
          host: pr.host,
          repository: pr.repository,
          number: pr.number,
        },
      });
    },
    AsyncResult.initial(),
  );

  const prActivityRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      if (detailTab() !== "timeline") return null;
      const e = envId();
      const pr = selectedPr();
      if (!e || !pr) return null;
      return ui.runtime.atoms.pullRequests.activity({
        environmentId: e,
        input: {
          projectId: pr.projectId,
          host: pr.host,
          repository: pr.repository,
          number: pr.number,
        },
      });
    },
    AsyncResult.initial(),
  );

  const prDiffRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      if (detailTab() !== "diff") return null;
      const e = envId();
      const pr = selectedPr();
      if (!e || !pr) return null;
      return ui.runtime.atoms.pullRequests.diff({
        environmentId: e,
        input: {
          projectId: pr.projectId,
          host: pr.host,
          repository: pr.repository,
          number: pr.number,
        },
      });
    },
    AsyncResult.initial(),
  );

  const prReviewGuideRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      if (detailTab() !== "guide") return null;
      const e = envId();
      const pr = selectedPr();
      if (!e || !pr) return null;
      return ui.runtime.atoms.pullRequests.reviewGuide({
        environmentId: e,
        input: {
          projectId: pr.projectId,
          host: pr.host,
          repository: pr.repository,
          number: pr.number,
        },
      });
    },
    AsyncResult.initial(),
  );

  const detail = createMemo(() => {
    const r = prDetailRes();
    return r._tag === "Success" ? r.value : null;
  });

  const activity = createMemo(() => {
    const r = prActivityRes();
    return r._tag === "Success" ? r.value : null;
  });

  const reviewGuideData = createMemo(() => {
    const r = prReviewGuideRes();
    return r._tag === "Success" ? r.value : null;
  });

  const reviewGuide = createMemo(() => deriveReviewGuidePresentation(reviewGuideData()));

  const conversationThreads = createMemo(() =>
    derivePullRequestConversationThreads(activity()),
  );

  createEffect(() => {
    const count = conversationThreads().length;
    setSelectedThreadIdx((i) => clampSelectionIndex(i, count));
  });

  const preferredMergeSetting = () =>
    resolvePullRequestPreferredMergeSetting(
      ui.activeServerConfig()?.settings,
      selectedPr()?.projectId ?? null,
    );

  const availableActions = createMemo(() =>
    deriveAvailablePullRequestActions(detail(), preferredMergeSetting()),
  );

  const allowedVerdicts = createMemo(() => allowedPullRequestReviewVerdicts(detail()));

  createEffect(() => {
    const verdicts = allowedVerdicts();
    if (verdicts.length > 0 && !verdicts.includes(reviewVerdict())) {
      setReviewVerdict(verdicts[0]!);
    }
  });

  const parsedFiles = createMemo(() => {
    const r = prDiffRes();
    return r._tag === "Success" ? parseUnifiedPatch(r.value.patch) : [];
  });

  const activeDiffFile = () => parsedFiles()[diffFileIdx()] ?? null;
  const activeDiffLines = createMemo(() =>
    (activeDiffFile()?.lines ?? []).filter((l) => l.kind !== "meta"),
  );
  const activeDiffLine = (): ParsedPatchLine | null =>
    activeDiffLines()[diffLineIdx()] ?? null;

  const prRef = () => {
    const pr = selectedPr();
    if (!pr) return null;
    return {
      projectId: pr.projectId,
      host: pr.host,
      repository: pr.repository,
      number: pr.number,
    };
  };

  let topCommentSubmitting = false;
  const submitTopComment = async () => {
    if (topCommentSubmitting) return;
    const e = envId();
    const pr = selectedPr();
    const ref = prRef();
    const body = commentBody().trim();
    if (!e || !pr || !ref || !body) return;
    topCommentSubmitting = true;
    try {
      const res = await runCheckedAtomCommand({
        execute: () =>
          runAtomCommand(ui.runtime.registry, ui.runtime.atoms.pullRequests.comment, {
            environmentId: e,
            input: { ...ref, body },
          }),
        errorPrefix: `Could not comment on PR #${ref.number}`,
        pushToast: ui.appState.pushToast,
      });
      if (!res.ok) return;
      if (selectedPr()?.url === pr.url) {
        setCommentOpen(false);
        setCommentBody("");
      }
      ui.appState.pushToast(`Commented on PR #${ref.number}`, "success");
    } finally {
      topCommentSubmitting = false;
    }
  };

  let threadReplySubmitting = false;
  const submitThreadReply = async () => {
    if (threadReplySubmitting) return;
    const e = envId();
    const pr = selectedPr();
    const ref = prRef();
    const tid = replyThreadId();
    const body = replyBody().trim();
    if (!e || !pr || !ref || !tid || !body) return;
    threadReplySubmitting = true;
    try {
      const res = await runCheckedAtomCommand({
        execute: () =>
          runAtomCommand(ui.runtime.registry, ui.runtime.atoms.pullRequests.replyToThread, {
            environmentId: e,
            input: { ...ref, threadId: tid, body },
          }),
        errorPrefix: "Failed to reply to review thread",
        pushToast: ui.appState.pushToast,
      });
      if (!res.ok) return;
      if (selectedPr()?.url === pr.url && replyThreadId() === tid) {
        setReplyThreadId(null);
        setReplyBody("");
      }
      ui.appState.pushToast("Replied to review thread", "success");
    } finally {
      threadReplySubmitting = false;
    }
  };

  const toggleThreadResolution = async (threadId: string, currentlyResolved: boolean) => {
    const e = envId();
    const ref = prRef();
    if (!e || !ref) return;
    const res = await runAtomCommand(
      ui.runtime.registry,
      ui.runtime.atoms.pullRequests.setThreadResolution,
      {
        environmentId: e,
        input: { ...ref, threadId, resolved: !currentlyResolved },
      },
    );
    if (res._tag === "Success") {
      ui.appState.pushToast(currentlyResolved ? "Reopened thread" : "Resolved thread", "success");
    } else {
      ui.appState.pushToast("Could not update thread resolution", "error");
    }
  };

  const addInlineDraftComment = () => {
    const file = activeDiffFile();
    const line = activeDiffLine();
    const body = inlineDraftBody().trim();
    setInlineDraftOpen(false);
    setInlineDraftBody("");
    if (!file || !line || !body) return;
    const position = lineToPullRequestReviewPosition(line);
    if (!position) {
      ui.appState.pushToast("Move cursor to an added, deleted, or context diff line first", "warning");
      return;
    }
    const draft: PullRequestReviewCommentDraft = {
      path: file.path,
      ...(file.oldPath !== file.path ? { oldPath: file.oldPath } : {}),
      position,
      body,
    };
    setDraftComments((prev) => [...prev, draft]);
    ui.appState.pushToast(
      `Added inline draft on ${file.path}:${line.newLine ?? line.oldLine ?? "?"} (${draftComments().length} queued)`,
      "success",
    );
  };

  let fullReviewSubmitting = false;
  const submitFullReview = async () => {
    if (fullReviewSubmitting) return;
    const e = envId();
    const pr = selectedPr();
    const ref = prRef();
    const d = detail();
    const body = reviewSummary().trim();
    const verdict = reviewVerdict();
    const comments = draftComments();
    if (!e || !pr || !ref) return;
    if (verdict === "comment" && !body && comments.length === 0) {
      ui.appState.pushToast("Add a review summary or inline draft comment first", "warning");
      return;
    }
    fullReviewSubmitting = true;
    try {
      const res = await runCheckedAtomCommand({
        execute: () =>
          runAtomCommand(ui.runtime.registry, ui.runtime.atoms.pullRequests.submitReview, {
            environmentId: e,
            input: {
              ...ref,
              ...(d?.headSha ? { expectedHeadSha: d.headSha } : {}),
              verdict,
              body,
              comments: [...comments],
            },
          }),
        errorPrefix: "Review submission failed",
        pushToast: ui.appState.pushToast,
      });
      if (!res.ok) return;
      if (selectedPr()?.url === pr.url) {
        setReviewSubmitOpen(false);
        setReviewSummary("");
        setDraftComments([]);
      }
      ui.appState.pushToast(
        `Submitted ${verdict} review on PR #${ref.number} (${comments.length} inline)`,
        "success",
      );
    } finally {
      fullReviewSubmitting = false;
    }
  };

  const linkSelectedPullRequest = async () => {
    const t = ui.activeThreadShell();
    const pr = selectedPr();
    if (!t || !pr) return;
    const res = await runCheckedAtomCommand({
      execute: () =>
        runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.linkPullRequest, {
          environmentId: t.environmentId,
          input: {
            threadId: t.thread.id,
            host: pr.host,
            repository: pr.repository,
            number: pr.number,
            url: pr.url,
            source: "manual",
          },
        }),
      errorPrefix: `Could not link PR #${pr.number}`,
      pushToast: ui.appState.pushToast,
    });
    if (!res.ok) return;
    ui.appState.pushToast(`Linked PR #${pr.number} to active thread`, "success");
  };

  const runPrAction = async (action: PullRequestAction, mergeMethod?: PullRequestMergeMethod) => {
    const e = envId();
    const ref = prRef();
    const d = detail();
    if (!e || !ref) return;
    setActionsMenuOpen(false);
    const res = await runAtomCommand(ui.runtime.registry, ui.runtime.atoms.pullRequests.runAction, {
      environmentId: e,
      input: {
        ...ref,
        action,
        ...(mergeMethod ? { mergeMethod } : {}),
        ...(d?.headSha && action === "merge" ? { expectedHeadSha: d.headSha } : {}),
      },
    });
    if (res._tag === "Success") {
      ui.appState.pushToast(`PR #${ref.number}: ${action} succeeded`, "success");
    } else {
      ui.appState.pushToast(`PR #${ref.number}: ${action} failed`, "error");
    }
  };

  const triggerReviewGuide = async () => {
    const e = envId();
    const ref = prRef();
    if (!e || !ref) return;
    const res = await runAtomCommand(
      ui.runtime.registry,
      ui.runtime.atoms.pullRequests.generateReviewGuide,
      { environmentId: e, input: ref },
    );
    if (res._tag === "Success") {
      ui.appState.pushToast(`Generating AI Review Guide for PR #${ref.number}…`, "info");
    } else {
      ui.appState.pushToast("Could not generate Review Guide", "error");
    }
  };

  useKeyboard((key) => {
    if (key.defaultPrevented || ui.pendingChords().length > 0) return;
    if (!isFocused() || ui.appState.overlay().kind !== "none") return;

    if (commentOpen()) {
      if (key.name === "escape") {
        key.preventDefault();
        setCommentOpen(false);
      } else if (key.name === "return") {
        key.preventDefault();
        void submitTopComment();
      }
      return;
    }

    if (replyThreadId() !== null) {
      if (key.name === "escape") {
        key.preventDefault();
        setReplyThreadId(null);
      } else if (key.name === "return") {
        key.preventDefault();
        void submitThreadReply();
      }
      return;
    }

    if (inlineDraftOpen()) {
      if (key.name === "escape") {
        key.preventDefault();
        setInlineDraftOpen(false);
      } else if (key.name === "return") {
        key.preventDefault();
        addInlineDraftComment();
      }
      return;
    }

    if (reviewSubmitOpen()) {
      if (key.name === "escape") {
        key.preventDefault();
        setReviewSubmitOpen(false);
      } else if (key.name === "tab") {
        key.preventDefault();
        const verdicts = allowedVerdicts();
        if (verdicts.length > 0) {
          setReviewVerdict((v) => {
            const idx = verdicts.indexOf(v);
            return verdicts[(idx + 1) % verdicts.length] ?? verdicts[0]!;
          });
        }
      } else if (key.name === "return") {
        key.preventDefault();
        void submitFullReview();
      }
      return;
    }

    if (searchFocused()) {
      if (key.name === "escape" || key.name === "return") {
        key.preventDefault();
        setSearchFocused(false);
      }
      return;
    }

    if (actionsMenuOpen()) {
      if (key.name === "escape") {
        key.preventDefault();
        setActionsMenuOpen(false);
        return;
      }
      if (/^[1-9]$/.test(key.name)) {
        const idx = Number(key.name) - 1;
        const item = availableActions()[idx];
        if (item) {
          key.preventDefault();
          void runPrAction(item.action, item.mergeMethod);
          return;
        }
      }
    }

    const filterAction = resolvePullRequestFilterKeyAction(key);
    if (filterAction === "cycle-state") {
      key.preventDefault();
      setActionsMenuOpen(false);
      setPrState((st) => cyclePullRequestStateFilter(st));
      return;
    }
    if (filterAction === "cycle-involvement") {
      key.preventDefault();
      setActionsMenuOpen(false);
      setInvolvement((inv) => cyclePullRequestInvolvementFilter(inv));
      return;
    }

    const list = items();
    if (key.name === "down" || key.name === "j") {
      key.preventDefault();
      if (detailTab() === "diff" && activeDiffLines().length > 0) {
        setDiffLineIdx((i) => Math.min(activeDiffLines().length - 1, i + 1));
      } else if (detailTab() === "timeline" && conversationThreads().length > 0 && key.shift) {
        setSelectedThreadIdx((i) => Math.min(conversationThreads().length - 1, i + 1));
      } else if (list.length > 0) {
        const nextUrl = stepPullRequestSelection(list, selection().url, 1);
        if (nextUrl) selectPrUrl(nextUrl);
      }
    } else if (key.name === "up" || key.name === "k") {
      key.preventDefault();
      if (detailTab() === "diff" && activeDiffLines().length > 0) {
        setDiffLineIdx((i) => Math.max(0, i - 1));
      } else if (detailTab() === "timeline" && conversationThreads().length > 0 && key.shift) {
        setSelectedThreadIdx((i) => Math.max(0, i - 1));
      } else if (list.length > 0) {
        const prevUrl = stepPullRequestSelection(list, selection().url, -1);
        if (prevUrl) selectPrUrl(prevUrl);
      }
    } else if (key.name === "[" && detailTab() === "diff") {
      setDiffFileIdx((i) => Math.max(0, i - 1));
      setDiffLineIdx(0);
    } else if (key.name === "]" && detailTab() === "diff") {
      setDiffFileIdx((i) => Math.min(Math.max(0, parsedFiles().length - 1), i + 1));
      setDiffLineIdx(0);
    } else if (key.name === "i" && detailTab() === "diff" && activeDiffLine()) {
      key.preventDefault();
      if (detail() === null) {
        ui.appState.pushToast("Pull request details still loading…", "info");
      } else if (!canInlineCommentOnPullRequest(detail())) {
        ui.appState.pushToast("Inline comments are not permitted on this pull request", "warning");
      } else if (!lineToPullRequestReviewPosition(activeDiffLine()!)) {
        ui.appState.pushToast("Select an added, deleted, or context code line", "warning");
      } else {
        setInlineDraftOpen(true);
      }
    } else if (key.name === "s" && key.shift && selectedPr()) {
      key.preventDefault();
      if (detail() === null) {
        ui.appState.pushToast("Pull request details still loading…", "info");
      } else if (allowedVerdicts().length === 0) {
        ui.appState.pushToast("Submitting reviews is not permitted on this pull request", "warning");
      } else {
        setReviewSubmitOpen(true);
      }
    } else if (key.name === "a" && selectedPr()) {
      key.preventDefault();
      setActionsMenuOpen((v) => !v);
    } else if (key.name === "p" && detailTab() === "timeline") {
      const th = conversationThreads()[selectedThreadIdx()];
      if (th) {
        key.preventDefault();
        if (detail() === null) {
          ui.appState.pushToast("Pull request details still loading…", "info");
        } else if (!canReplyToPullRequestThread(detail())) {
          ui.appState.pushToast("Replying is not permitted on this pull request", "warning");
        } else {
          setReplyThreadId(th.id);
        }
      }
    } else if (key.name === "x" && detailTab() === "timeline") {
      const th = conversationThreads()[selectedThreadIdx()];
      if (th) {
        if (detail() === null) {
          ui.appState.pushToast("Pull request details still loading…", "info");
        } else if (canResolvePullRequestConversationThread(detail(), th)) {
          void toggleThreadResolution(th.id, th.isResolved);
        } else {
          ui.appState.pushToast("You do not have permission to resolve this thread", "warning");
        }
      }
    } else if (key.name === "g" && key.shift && detailTab() === "guide" && selectedPr()) {
      key.preventDefault();
      void triggerReviewGuide();
    } else if (key.name === "/") {
      key.preventDefault();
      setSearchFocused(true);
    } else if (key.name === "1") {
      setDetailTab("summary");
    } else if (key.name === "2") {
      setDetailTab("timeline");
    } else if (key.name === "3") {
      setDetailTab("diff");
    } else if (key.name === "4") {
      setDetailTab("guide");
    } else if (key.name === "c" && selectedPr()) {
      key.preventDefault();
      if (detail() === null) {
        ui.appState.pushToast("Pull request details still loading…", "info");
      } else if (!canCommentOnPullRequest(detail())) {
        ui.appState.pushToast("Commenting is not permitted on this pull request", "warning");
      } else {
        setCommentOpen(true);
      }
    } else if (key.name === "o" && selectedPr()) {
      ui.openExternalUrl(selectedPr()!.url);
    } else if (key.name === "e" && detailTab() === "diff" && activeDiffFile()) {
      key.preventDefault();
      const file = activeDiffFile()!;
      const row = activeDiffLine();
      const line = row?.newLine ?? row?.oldLine ?? undefined;
      void ui.openFileInEditor(file.path, line);
    } else if (
      key.name === "l" &&
      !key.ctrl &&
      !key.option &&
      !key.meta &&
      !key.super &&
      selectedPr()
    ) {
      key.preventDefault();
      void linkSelectedPullRequest();
    } else if (key.name === "r") {
      const e = envId();
      if (e) {
        void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.pullRequests.invalidate, {
          environmentId: e,
          input: {},
        });
        ui.runtime.registry.refresh(
          ui.runtime.atoms.pullRequests.list({
            environmentId: e,
            input: {
              state: prState(),
              involvement: involvement(),
              limit: 60,
              ...(search().trim() ? { query: search().trim() } : {}),
            },
          }),
        );
        ui.appState.pushToast("Refreshing pull requests…", "info");
      }
    }
  });

  const stateColor = (state: string) =>
    state === "open"
      ? ui.theme().semantic.success
      : state === "merged"
        ? ui.theme().semantic.guest
        : c().error;

  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={c().canvas}>
      <SurfaceHeader
        title="Pull Requests"
        subtitle={
          paneWidth() >= 96 || (paneWidth() >= 48 && paneWidth() < 68)
            ? `${items().length} PR(s)`
            : undefined
        }
        active={isFocused()}
        right={
          <box flexDirection="row" gap={paneWidth() < 92 ? 1 : 2} flexShrink={0}>
            <Show
              when={paneWidth() >= 68}
              fallback={
                <box
                  flexDirection="row"
                  gap={0}
                  flexShrink={0}
                  onMouseDown={() => setPrState((st) => cyclePullRequestStateFilter(st))}
                >
                  <text fg={c().accent} flexShrink={0} wrapMode="none">f:</text>
                  <text fg={c().accent} flexShrink={0} wrapMode="none">
                    <strong>{prState()}</strong>
                  </text>
                </box>
              }
            >
              <box flexDirection="row" gap={1} flexShrink={0}>
                <text
                  fg={c().accent}
                  flexShrink={0}
                  wrapMode="none"
                  onMouseDown={() => setPrState((st) => cyclePullRequestStateFilter(st))}
                >
                  f:
                </text>
                <TabStrip
                  compact={paneWidth() < 92}
                  items={[
                    { id: "open" as const, label: "open" },
                    { id: "merged" as const, label: "merged" },
                    { id: "closed" as const, label: "closed" },
                    { id: "all" as const, label: "all" },
                  ]}
                  active={prState()}
                  onSelect={(st) => setPrState(st)}
                />
              </box>
            </Show>
            <Show
              when={paneWidth() >= 88}
              fallback={
                <Show when={paneWidth() >= 36}>
                  <text fg={c().border} flexShrink={0} wrapMode="none">│</text>
                  <box
                    flexDirection="row"
                    gap={0}
                    flexShrink={0}
                    onMouseDown={() => setInvolvement((inv) => cyclePullRequestInvolvementFilter(inv))}
                  >
                    <text fg={c().accent} flexShrink={0} wrapMode="none">w:</text>
                    <text fg={c().accent} flexShrink={0} wrapMode="none">
                      <strong>{formatPullRequestInvolvementLabel(involvement())}</strong>
                    </text>
                  </box>
                </Show>
              }
            >
              <text fg={c().border} flexShrink={0} wrapMode="none">│</text>
              <box flexDirection="row" gap={1} flexShrink={0}>
                <text
                  fg={c().accent}
                  flexShrink={0}
                  wrapMode="none"
                  onMouseDown={() => setInvolvement((inv) => cyclePullRequestInvolvementFilter(inv))}
                >
                  w:
                </text>
                <TabStrip
                  compact={paneWidth() < 96}
                  items={[
                    { id: "all" as const, label: "all" },
                    { id: "reviewing" as const, label: "review" },
                    { id: "authored" as const, label: "mine" },
                  ]}
                  active={involvement()}
                  onSelect={(inv) => setInvolvement(inv)}
                />
              </box>
            </Show>
          </box>
        }
      />

      {/* Search Bar */}
      <box
        flexDirection="row"
        height={2}
        flexShrink={0}
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={searchFocused() ? c().surfaceRaised : c().surface}
        border={["bottom"]}
        borderColor={c().border}
        onMouseDown={() => setSearchFocused(true)}
      >
        <text fg={c().textMuted}>{`${ui.icons().search} `}</text>
        <Show
          when={searchFocused()}
          fallback={
            <text fg={search() ? c().text : c().placeholder}>
              {search() || "Filter pull requests by title, repo, or #number…"}
            </text>
          }
        >
          <TextInput
            focused={true}
            value={search()}
            onInput={(v) => setSearch(v)}
            width="100%"
          />
        </Show>
      </box>

      <box flexDirection={splitLayout().mode === "stacked" ? "column" : "row"} flexGrow={1} width="100%">
        {/* Left PR List (stacks above detail on narrow panes) */}
        <box
          flexDirection="column"
          width={splitLayout().mode === "stacked" ? "100%" : splitLayout().listWidth}
          height={splitLayout().mode === "stacked" ? splitLayout().stackedListHeight : "100%"}
          flexShrink={0}
          border={splitLayout().mode === "stacked" ? ["bottom"] : ["right"]}
          borderColor={c().border}
          backgroundColor={c().sidebar}
        >
          <AutoScrollBox flexGrow={1} width="100%">
            <Show
              when={items().length > 0}
              fallback={
                <box padding={1}>
                  <text fg={c().textMuted}>
                    {prListRes()._tag === "Initial"
                      ? "Loading pull requests…"
                      : "No pull requests match filters."}
                  </text>
                </box>
              }
            >
              <For each={items()}>
                {(pr) => {
                  const active = () => selection().url === pr.url;
                  const titleMax = () => Math.max(10, splitLayout().listWidth - String(pr.number).length - 12);
                  const metaMax = () => Math.max(12, splitLayout().listWidth - (pr.stack ? 14 : 4));
                  return (
                    <box
                      flexDirection="column"
                      width="100%"
                      paddingLeft={1}
                      paddingRight={1}
                      backgroundColor={active() ? c().sidebarRowActive : undefined}
                      onMouseDown={() => selectPrUrl(pr.url)}
                    >
                      <box flexDirection="row" justifyContent="space-between" gap={1} overflow="hidden">
                        <text fg={stateColor(pr.state)} wrapMode="none" flexShrink={1}>
                          <strong>{`${ui.icons().pullRequest} #${pr.number} ${truncateText(pr.title, titleMax())}`}</strong>
                        </text>
                        <text fg={c().textMuted} flexShrink={0} wrapMode="none">
                          {formatRelativeTime(pr.updatedAt)}
                        </text>
                      </box>
                      <box flexDirection="row" justifyContent="space-between" gap={1} overflow="hidden">
                        <text fg={c().sidebarMutedForeground} wrapMode="none" flexShrink={1}>
                          {truncateText(`${pr.repository} · @${pr.author?.login ?? "unknown"}`, metaMax())}
                        </text>
                        <Show when={pr.stack}>
                          {(st) => (
                            <text fg={ui.theme().semantic.indigo} flexShrink={0} wrapMode="none">
                              {`stack ${st().position}/${st().size}`}
                            </text>
                          )}
                        </Show>
                      </box>
                    </box>
                  );
                }}
              </For>
            </Show>
          </AutoScrollBox>
        </box>

        {/* Right PR Detail Panel */}
        <box flexDirection="column" flexGrow={1} height="100%">
          <Show
            when={selectedPr()}
            fallback={
              <box padding={2}>
                <text fg={c().textMuted}>
                  Select a pull request to inspect checks, review threads, inline diffs, and AI review guides.
                </text>
              </box>
            }
          >
            {(pr) => (
              <box flexDirection="column" flexGrow={1} width="100%">
                {/* Detail Header & Tab Bar */}
                <box
                  flexDirection="column"
                  flexShrink={0}
                  paddingLeft={1}
                  paddingRight={1}
                  backgroundColor={c().surfaceRaised}
                  border={["bottom"]}
                  borderColor={c().border}
                >
                  <box flexDirection="row" justifyContent="space-between" gap={1} overflow="hidden">
                    <text fg={c().text} wrapMode="none" flexShrink={1}>
                      <a href={pr().url}>
                        <strong>{`#${pr().number} ${truncateText(pr().title, Math.max(12, splitLayout().detailWidth - 18))}`}</strong>
                      </a>
                    </text>
                    <box flexDirection="row" gap={1} flexShrink={0}>
                      <Show when={pr().isDraft}>
                        <text fg={c().textMuted}>draft</text>
                      </Show>
                      <text fg={stateColor(pr().state)}>{pr().state.toUpperCase()}</text>
                    </box>
                  </box>
                  <box flexDirection="row" justifyContent="space-between" gap={1} overflow="hidden">
                    <TabStrip
                      compact={splitLayout().detailWidth < 50}
                      items={[
                        { id: "summary" as const, label: "Info", keyHint: "1" },
                        { id: "timeline" as const, label: "Feed", keyHint: "2" },
                        {
                          id: "diff" as const,
                          label: "Diff",
                          keyHint: "3",
                          count: draftComments().length > 0 ? draftComments().length : undefined,
                        },
                        { id: "guide" as const, label: "AI", keyHint: "4" },
                      ]}
                      active={detailTab()}
                      onSelect={(t) => setDetailTab(t)}
                    />
                    <box flexDirection="row" gap={splitLayout().detailWidth < 50 ? 1 : 2} flexShrink={0}>
                      <QuietAction
                        keyHint="a"
                        label="Act"
                        color={c().accent}
                        onPress={() => setActionsMenuOpen((v) => !v)}
                      />
                      <Show when={allowedVerdicts().length > 0}>
                        <QuietAction
                          keyHint="S"
                          label={splitLayout().detailWidth < 44 ? "Rev" : "Review"}
                          color={ui.theme().semantic.success}
                          onPress={() => setReviewSubmitOpen(true)}
                        />
                      </Show>
                    </box>
                  </box>
                </box>

                {/* PR Lifecycle Actions Bar */}
                <Show when={actionsMenuOpen()}>
                  <box
                    flexDirection="row"
                    gap={2}
                    height={1}
                    flexShrink={0}
                    paddingLeft={1}
                    paddingRight={1}
                    backgroundColor={c().surfaceOverlay}
                    overflow="hidden"
                  >
                    <Show
                      when={availableActions().length > 0}
                      fallback={
                        <text fg={c().textMuted}>
                          {detail() ? "No available actions for this PR." : "Loading actions…"}
                        </text>
                      }
                    >
                      <For each={availableActions()}>
                        {(item, idx) => (
                          <QuietAction
                            keyHint={String(idx() + 1)}
                            label={item.label}
                            color={toneColor(ui.theme(), item.tone)}
                            onPress={() => void runPrAction(item.action, item.mergeMethod)}
                          />
                        )}
                      </For>
                    </Show>
                  </box>
                </Show>

                {/* Top-level Comment Input */}
                <Show when={commentOpen()}>
                  <box
                    flexDirection="row"
                    gap={1}
                    flexShrink={0}
                    paddingLeft={1}
                    paddingRight={1}
                    backgroundColor={c().surfaceOverlay}
                  >
                    <text fg={c().accent} flexShrink={0}>
                      PR Comment:
                    </text>
                    <TextInput
                      focused={true}
                      value={commentBody()}
                      onInput={(v) => setCommentBody(v)}
                      placeholder="Write comment (Enter to post, Esc to cancel)…"
                      width="100%"
                      backgroundColor={c().surface}
                    />
                  </box>
                </Show>

                {/* Inline Review Draft Composer */}
                <Show when={inlineDraftOpen()}>
                  <box
                    flexDirection="row"
                    gap={1}
                    flexShrink={0}
                    paddingLeft={1}
                    paddingRight={1}
                    backgroundColor={c().surfaceOverlay}
                  >
                    <text fg={c().accent} flexShrink={0}>
                      {`Inline (${activeDiffFile()?.path}:${activeDiffLine()?.newLine ?? activeDiffLine()?.oldLine ?? "?"}):`}
                    </text>
                    <TextInput
                      focused={true}
                      value={inlineDraftBody()}
                      onInput={(v) => setInlineDraftBody(v)}
                      placeholder="Draft inline review comment (Enter queues, Esc cancels)…"
                      width="100%"
                      backgroundColor={c().surface}
                    />
                  </box>
                </Show>

                {/* Submit Review Bar (verdict + summary + inline drafts) */}
                <Show when={reviewSubmitOpen()}>
                  <box
                    flexDirection="column"
                    flexShrink={0}
                    paddingLeft={1}
                    paddingRight={1}
                    backgroundColor={c().surfaceOverlay}
                    border={["bottom"]}
                    borderColor={ui.theme().semantic.success}
                  >
                    <box flexDirection="row" gap={2}>
                      <text fg={c().accent}>
                        <strong>Submit Review</strong> (Tab cycles verdict · Enter posts · Esc cancels)
                      </text>
                      <For each={allowedVerdicts()}>
                        {(v) => (
                          <text
                            fg={reviewVerdict() === v ? ui.theme().semantic.success : c().textMuted}
                            onMouseDown={() => setReviewVerdict(v)}
                          >
                            {reviewVerdict() === v ? <strong>{`● ${v}`}</strong> : `○ ${v}`}
                          </text>
                        )}
                      </For>
                      <text fg={c().textMuted}>{`${draftComments().length} inline draft(s)`}</text>
                    </box>
                    <TextInput
                      focused={true}
                      value={reviewSummary()}
                      onInput={(v) => setReviewSummary(v)}
                      placeholder="Optional review summary body…"
                      width="100%"
                      backgroundColor={c().surface}
                    />
                  </box>
                </Show>

                {/* Inline Reply Bar for Review Threads */}
                <Show when={replyThreadId() !== null}>
                  <box
                    flexDirection="row"
                    gap={1}
                    flexShrink={0}
                    paddingLeft={1}
                    paddingRight={1}
                    backgroundColor={c().surfaceOverlay}
                  >
                    <text fg={c().accent} flexShrink={0}>
                      Reply:
                    </text>
                    <TextInput
                      focused={true}
                      value={replyBody()}
                      onInput={(v) => setReplyBody(v)}
                      placeholder="Reply to review thread (Enter to post, Esc to cancel)…"
                      width="100%"
                      backgroundColor={c().surface}
                    />
                  </box>
                </Show>

                <AutoScrollBox flexGrow={1} width="100%">
                  <box flexDirection="column" padding={1} gap={1}>
                    {/* TAB 1: SUMMARY */}
                    <Show when={detailTab() === "summary"}>
                      <text fg={c().textMuted}>
                        {`${pr().repository} · ${pr().baseBranch} ← ${pr().headBranch} · by @${pr().author?.login ?? "unknown"} · +${detail()?.additions ?? pr().additions} -${detail()?.deletions ?? pr().deletions}`}
                      </text>
                      <Show when={detail()?.checks && detail()!.checks.length > 0}>
                        <RailBlock railColor={c().border}>
                          <text fg={c().text}>
                            <strong>{`Checks (${detail()!.checks.length})`}</strong>
                          </text>
                          <For each={detail()!.checks.slice(0, 14)}>
                            {(chk) => {
                              const pres = derivePullRequestCheckPresentation(chk.status);
                              const icon = () => ui.icons()[pres.icon];
                              return (
                                <text fg={toneColor(ui.theme(), pres.tone)}>
                                  {`${icon()} ${chk.name} · ${pres.label}${chk.required ? " (required)" : ""}`}
                                </text>
                              );
                            }}
                          </For>
                        </RailBlock>
                      </Show>
                      <Show when={detail()?.body}>
                        <MarkdownView content={detail()!.body} />
                      </Show>
                    </Show>

                    {/* TAB 2: TIMELINE & REVIEW THREADS */}
                    <Show when={detailTab() === "timeline"}>
                      <Show
                        when={
                          conversationThreads().length > 0 ||
                          (activity()?.comments.length ?? 0) > 0 ||
                          (activity()?.commits.length ?? 0) > 0
                        }
                        fallback={
                          <text fg={c().textMuted}>
                            {prActivityRes()._tag === "Initial"
                              ? "Loading PR timeline & review threads…"
                              : "No review threads, comments, or commits yet."}
                          </text>
                        }
                      >
                        <Show when={conversationThreads().length > 0}>
                          <text fg={c().text}>
                            <strong>{`Review Threads (${conversationThreads().length})`}</strong>
                          </text>
                          <For each={conversationThreads()}>
                            {(th, idx) => {
                              const selected = () => selectedThreadIdx() === idx();
                              const canReply = () => canReplyToPullRequestThread(detail());
                              const canResolve = () =>
                                canResolvePullRequestConversationThread(detail(), th);
                              return (
                                <RailBlock
                                  railColor={selected() ? c().accent : c().border}
                                  onMouseDown={() => setSelectedThreadIdx(idx())}
                                >
                                  <box flexDirection="row" justifyContent="space-between">
                                    <text fg={c().accent}>
                                      <strong>{formatConversationThreadLocation(th)}</strong>
                                    </text>
                                    <box flexDirection="row" gap={2}>
                                      <text
                                        fg={th.isResolved ? ui.theme().semantic.success : c().warning}
                                      >
                                        {th.isResolved ? `${ui.icons().done} Resolved` : `${ui.icons().running} Open`}
                                      </text>
                                      <Show when={canReply()}>
                                        <QuietAction
                                          keyHint="p"
                                          label="Reply"
                                          color={c().accent}
                                          onPress={() => setReplyThreadId(th.id)}
                                        />
                                      </Show>
                                      <Show when={canResolve()}>
                                        <QuietAction
                                          keyHint="x"
                                          label={th.isResolved ? "Reopen" : "Resolve"}
                                          onPress={() =>
                                            void toggleThreadResolution(th.id, th.isResolved)
                                          }
                                        />
                                      </Show>
                                    </box>
                                  </box>
                                  <For each={th.comments}>
                                    {(cm) => (
                                      <box flexDirection="column" paddingLeft={1}>
                                        <text fg={c().textMuted}>
                                          {`@${cm.author?.login ?? "unknown"} · ${formatRelativeTime(cm.createdAt)}`}
                                        </text>
                                        <MarkdownView content={cm.body} />
                                      </box>
                                    )}
                                  </For>
                                </RailBlock>
                              );
                            }}
                          </For>
                        </Show>

                        <Show when={(activity()?.commits.length ?? 0) > 0}>
                          <text fg={c().textMuted}>
                            <strong>{`Commits (${activity()!.commits.length})`}</strong>
                          </text>
                          <For each={activity()!.commits.slice(0, 12)}>
                            {(commit) => (
                              <text fg={c().textMuted}>
                                {`• ${commit.oid.slice(0, 7)} ${truncateText(commit.messageHeadline, 64)}`}
                              </text>
                            )}
                          </For>
                        </Show>

                        <For each={activity()?.comments ?? []}>
                          {(cm) => (
                            <box
                              flexDirection="column"
                              border={["left"]}
                              borderColor={c().border}
                              paddingLeft={1}
                            >
                              <text fg={c().accent}>
                                {`@${cm.author?.login ?? "unknown"} · ${formatRelativeTime(cm.createdAt)}`}
                              </text>
                              <MarkdownView content={cm.body} />
                            </box>
                          )}
                        </For>
                      </Show>
                    </Show>

                    {/* TAB 3: LINE-ADDRESSABLE DIFF & INLINE REVIEW DRAFTS */}
                    <Show when={detailTab() === "diff"}>
                      <Show
                        when={parsedFiles().length > 0}
                        fallback={
                          <text fg={c().textMuted}>
                            {prDiffRes()._tag === "Initial"
                              ? "Loading pull request diff…"
                              : "No diff hunks available."}
                          </text>
                        }
                      >
                        {/* Compact Single-Line File Selector Strip (never wraps even at 80 cols) */}
                        <Show when={activeDiffFile()}>
                          {(file) => (
                            <box
                              flexDirection="row"
                              justifyContent="space-between"
                              height={1}
                              flexShrink={0}
                              paddingLeft={1}
                              paddingRight={1}
                              backgroundColor={c().surfaceRaised}
                              overflow="hidden"
                            >
                              <text fg={c().accent} wrapMode="none" flexShrink={1}>
                                <strong>
                                  {`${ui.fileIcon(file().path)} ${diffFileIdx() + 1}/${parsedFiles().length}: ${truncateText(file().path, Math.max(12, splitLayout().detailWidth - 22))}`.trim()}
                                </strong>
                              </text>
                              <box flexDirection="row" gap={1} flexShrink={0}>
                                <text fg={ui.theme().semantic.success} wrapMode="none">
                                  {`+${file().insertions}`}
                                </text>
                                <text fg={c().error} wrapMode="none">
                                  {`-${file().deletions}`}
                                </text>
                                <text
                                  fg={c().textMuted}
                                  wrapMode="none"
                                  onMouseDown={() => {
                                    setDiffFileIdx((i) => Math.max(0, i - 1));
                                    setDiffLineIdx(0);
                                  }}
                                >
                                  [◀]
                                </text>
                                <text
                                  fg={c().textMuted}
                                  wrapMode="none"
                                  onMouseDown={() => {
                                    setDiffFileIdx((i) => Math.min(parsedFiles().length - 1, i + 1));
                                    setDiffLineIdx(0);
                                  }}
                                >
                                  [▶]
                                </text>
                              </box>
                            </box>
                          )}
                        </Show>

                        {/* Line-Addressable Interactive Patch View */}
                        <Show when={activeDiffFile()}>
                          {(file) => (
                            <box flexDirection="column" width="100%">
                              <For each={activeDiffLines().slice(0, 260)}>
                                {(line, idx) => {
                                  const selected = () => diffLineIdx() === idx();
                                  const bg = () =>
                                    selected()
                                      ? c().sidebarRowActive
                                      : line.kind === "added"
                                        ? ui.theme().semantic.diffAddBg
                                        : line.kind === "deleted"
                                          ? ui.theme().semantic.diffRemoveBg
                                          : undefined;
                                  const fg = () =>
                                    line.kind === "added"
                                      ? ui.theme().semantic.diffAddFg
                                      : line.kind === "deleted"
                                        ? ui.theme().semantic.diffRemoveFg
                                        : line.kind === "hunk"
                                          ? ui.theme().semantic.info
                                          : c().text;
                                  const draftsHere = () =>
                                    draftComments().filter(
                                      (d) =>
                                        d.path === file().path &&
                                        ((d.position.kind === "added" && d.position.newLine === line.newLine) ||
                                          (d.position.kind === "deleted" && d.position.oldLine === line.oldLine) ||
                                          (d.position.kind === "context" && d.position.newLine === line.newLine)),
                                    );
                                  const lnOld = line.oldLine ? String(line.oldLine).padStart(4) : "    ";
                                  const lnNew = line.newLine ? String(line.newLine).padStart(4) : "    ";
                                  return (
                                    <box flexDirection="column" width="100%">
                                      <box
                                        flexDirection="row"
                                        width="100%"
                                        backgroundColor={bg()}
                                        onMouseDown={() => setDiffLineIdx(idx())}
                                      >
                                        <text fg={c().textMuted} flexShrink={0}>
                                          {`${selected() ? ui.icons().cursor : " "}${lnOld} ${lnNew} `}
                                        </text>
                                        <text fg={fg()}>{line.text}</text>
                                      </box>
                                      <For each={draftsHere()}>
                                        {(draft) => (
                                          <box
                                            paddingLeft={4}
                                            backgroundColor={c().surfaceOverlay}
                                            border={["left"]}
                                            borderColor={c().accent}
                                          >
                                            <text fg={c().accent}>{`${ui.icons().comment} Draft: ${draft.body}`}</text>
                                          </box>
                                        )}
                                      </For>
                                    </box>
                                  );
                                }}
                              </For>
                            </box>
                          )}
                        </Show>
                      </Show>
                    </Show>

                    {/* TAB 4: AI REVIEW GUIDE */}
                    <Show when={detailTab() === "guide"}>
                      <box flexDirection="row" justifyContent="space-between">
                        <text fg={c().text}>
                          <strong>AI Review Guide</strong>
                        </text>
                        <QuietAction
                          keyHint="G"
                          label={reviewGuide().guide ? "Refresh Guide" : "Generate Guide"}
                          color={c().accent}
                          onPress={() => void triggerReviewGuide()}
                        />
                      </box>
                      <For each={reviewGuide().notices}>
                        {(notice) => (
                          <RailBlock
                            railColor={toneColor(ui.theme(), notice.tone)}
                            bg={
                              notice.kind === "failed"
                                ? c().errorSurface
                                : notice.kind === "stale"
                                  ? c().warningSurface
                                  : undefined
                            }
                          >
                            <text fg={toneColor(ui.theme(), notice.tone)}>
                              {`${ui.icons()[notice.icon]} ${notice.message}`}
                            </text>
                          </RailBlock>
                        )}
                      </For>
                      <Show
                        when={reviewGuide().guide}
                        fallback={
                          <text
                            fg={
                              reviewGuide().running
                                ? ui.theme().semantic.info
                                : reviewGuide().failure !== null
                                  ? c().error
                                  : c().textMuted
                            }
                          >
                            {`${reviewGuide().running ? `${ui.icons().running} ` : reviewGuide().failure !== null ? `${ui.icons().error} ` : ""}${reviewGuide().emptyMessage}`}
                          </text>
                        }
                      >
                        {(guide) => (
                          <For each={guide().stops}>
                            {(stop, idx) => (
                              <RailBlock railColor={stop.attention ? c().warning : c().border}>
                                <box flexDirection="row" justifyContent="space-between">
                                  <text fg={c().text}>
                                    <strong>{`${idx() + 1}. ${stop.title}`}</strong>
                                  </text>
                                  <Show when={stop.attention}>
                                    {(att) => (
                                      <text fg={c().warning}>
                                        {`${ui.icons().warning} ${att().kind.toUpperCase()}`}
                                      </text>
                                    )}
                                  </Show>
                                </box>
                                <text fg={c().textMuted}>{stop.summary}</text>
                                <Show when={stop.files.length > 0}>
                                  <text fg={c().accent}>
                                    {`Files: ${stop.files.map((f) => f.path).join(", ")}`}
                                  </text>
                                </Show>
                                <For each={stop.questions}>
                                  {(q) => <text fg={ui.theme().semantic.info}>{`? ${q}`}</text>}
                                </For>
                              </RailBlock>
                            )}
                          </For>
                        )}
                      </Show>
                    </Show>
                  </box>
                </AutoScrollBox>
              </box>
            )}
          </Show>
        </box>
      </box>

      <KeyHintsBar
        hints={
          detailTab() === "diff"
            ? [
                { key: "j/k", label: "Line" },
                { key: "[/]", label: "File" },
                { key: "i", label: "Inline Comment" },
                { key: "S", label: "Submit Review" },
                { key: "a", label: "PR Actions" },
              ]
            : [
                { key: "j/k", label: "Select" },
                { key: "f/w", label: "Filter" },
                { key: "1-4", label: "Tab" },
                { key: "a", label: "Actions" },
                { key: "S", label: "Review" },
                { key: "c", label: "Comment" },
                { key: "l", label: "Link" },
              ]
        }
      />

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
