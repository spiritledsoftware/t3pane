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
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import { formatRelativeTime, truncateText, useSurfaceKeyContext, useT3Ui } from "../context.tsx";
import { KeyHintsBar, QuietAction, SurfaceHeader, TabStrip, ToastStack } from "../components/Primitives.tsx";
import {
  lineToPullRequestReviewPosition,
  parseUnifiedPatch,
  type ParsedPatchLine,
} from "../diff/patchParser.ts";

type PrDetailTab = "summary" | "timeline" | "diff" | "guide";

export function PullRequestsSurface(props: {
  readonly focused?: boolean;
  readonly standalone?: boolean;
}) {
  const ui = useT3Ui();
  const dims = useTerminalDimensions();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;

  const [prState, setPrState] = createSignal<PullRequestListState>("open");
  const [involvement, setInvolvement] = createSignal<PullRequestInvolvement>("all");
  const [search, setSearch] = createSignal("");
  const [searchFocused, setSearchFocused] = createSignal(false);
  const [selectedIdx, setSelectedIdx] = createSignal(0);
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

  createEffect(() => {
    const wanted = ui.appState.selectedPrUrl();
    if (wanted) {
      const idx = items().findIndex((p) => p.url === wanted);
      if (idx >= 0) setSelectedIdx(idx);
    }
  });

  const selectedPr = () => items()[selectedIdx()] ?? null;

  // Clear inline draft state when switching PRs
  createEffect(() => {
    void selectedPr()?.url;
    setDiffFileIdx(0);
    setDiffLineIdx(0);
    setSelectedThreadIdx(0);
    setDraftComments([]);
    setActionsMenuOpen(false);
  });

  // Publish active PR reference hint while focused; clear on blur/unmount
  createEffect(() => {
    const pr = selectedPr();
    if (isFocused() && pr) {
      ui.appState.setActiveReferenceHint({
        surface: "pull-requests",
        url: pr.url,
        prNumber: pr.number,
        citeText: `PR #${pr.number}: ${pr.title} (${pr.url})`,
      });
    } else if (ui.appState.activeReferenceHint()?.surface === "pull-requests") {
      ui.appState.setActiveReferenceHint(null);
    }
  });
  onCleanup(() => {
    if (ui.appState.activeReferenceHint()?.surface === "pull-requests") {
      ui.appState.setActiveReferenceHint(null);
    }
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

  const reviewGuideState = createMemo(() => {
    const r = prReviewGuideRes();
    return r._tag === "Success" ? r.value : null;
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

  const submitTopComment = async () => {
    const e = envId();
    const ref = prRef();
    const body = commentBody().trim();
    setCommentOpen(false);
    setCommentBody("");
    if (!e || !ref || !body) return;
    await runAtomCommand(ui.runtime.registry, ui.runtime.atoms.pullRequests.comment, {
      environmentId: e,
      input: { ...ref, body },
    });
    ui.appState.pushToast(`Commented on PR #${ref.number}`, "success");
  };

  const submitThreadReply = async () => {
    const e = envId();
    const ref = prRef();
    const tid = replyThreadId();
    const body = replyBody().trim();
    setReplyThreadId(null);
    setReplyBody("");
    if (!e || !ref || !tid || !body) return;
    const res = await runAtomCommand(
      ui.runtime.registry,
      ui.runtime.atoms.pullRequests.replyToThread,
      {
        environmentId: e,
        input: { ...ref, threadId: tid, body },
      },
    );
    if (res._tag === "Success") {
      ui.appState.pushToast("Replied to review thread", "success");
    } else {
      ui.appState.pushToast("Failed to reply to review thread", "error");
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

  const submitFullReview = async () => {
    const e = envId();
    const ref = prRef();
    const d = detail();
    const body = reviewSummary().trim();
    const verdict = reviewVerdict();
    const comments = draftComments();
    setReviewSubmitOpen(false);
    setReviewSummary("");
    if (!e || !ref) return;
    if (verdict === "comment" && !body && comments.length === 0) {
      ui.appState.pushToast("Add a review summary or inline draft comment first", "warning");
      return;
    }
    const res = await runAtomCommand(
      ui.runtime.registry,
      ui.runtime.atoms.pullRequests.submitReview,
      {
        environmentId: e,
        input: {
          ...ref,
          ...(d?.headSha ? { expectedHeadSha: d.headSha } : {}),
          verdict,
          body,
          comments: [...comments],
        },
      },
    );
    if (res._tag === "Success") {
      setDraftComments([]);
      ui.appState.pushToast(
        `Submitted ${verdict} review on PR #${ref.number} (${comments.length} inline)`,
        "success",
      );
    } else {
      ui.appState.pushToast("Review submission failed", "error");
    }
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
        setReviewVerdict((v) =>
          v === "comment" ? "approve" : v === "approve" ? "request-changes" : "comment",
        );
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

    const list = items();
    if (key.name === "down" || key.name === "j") {
      key.preventDefault();
      if (detailTab() === "diff" && activeDiffLines().length > 0) {
        setDiffLineIdx((i) => Math.min(activeDiffLines().length - 1, i + 1));
      } else if (detailTab() === "timeline" && (activity()?.reviewThreads.length ?? 0) > 0 && key.shift) {
        setSelectedThreadIdx((i) => Math.min(activity()!.reviewThreads.length - 1, i + 1));
      } else if (list.length > 0) {
        setSelectedIdx((i) => Math.min(list.length - 1, i + 1));
      }
    } else if (key.name === "up" || key.name === "k") {
      key.preventDefault();
      if (detailTab() === "diff" && activeDiffLines().length > 0) {
        setDiffLineIdx((i) => Math.max(0, i - 1));
      } else if (detailTab() === "timeline" && (activity()?.reviewThreads.length ?? 0) > 0 && key.shift) {
        setSelectedThreadIdx((i) => Math.max(0, i - 1));
      } else {
        setSelectedIdx((i) => Math.max(0, i - 1));
      }
    } else if (key.name === "[" && detailTab() === "diff") {
      setDiffFileIdx((i) => Math.max(0, i - 1));
      setDiffLineIdx(0);
    } else if (key.name === "]" && detailTab() === "diff") {
      setDiffFileIdx((i) => Math.min(Math.max(0, parsedFiles().length - 1), i + 1));
      setDiffLineIdx(0);
    } else if (key.name === "i" && detailTab() === "diff" && activeDiffLine()) {
      key.preventDefault();
      if (!lineToPullRequestReviewPosition(activeDiffLine()!)) {
        ui.appState.pushToast("Select an added, deleted, or context code line", "warning");
      } else {
        setInlineDraftOpen(true);
      }
    } else if (key.name === "s" && key.shift && selectedPr()) {
      key.preventDefault();
      setReviewSubmitOpen(true);
    } else if (key.name === "a" && selectedPr()) {
      key.preventDefault();
      setActionsMenuOpen((v) => !v);
    } else if (key.name === "x" && detailTab() === "timeline") {
      const th = activity()?.reviewThreads[selectedThreadIdx()];
      if (th) void toggleThreadResolution(th.id, th.isResolved);
    } else if (key.name === "g" && detailTab() === "guide" && selectedPr()) {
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
      setCommentOpen(true);
    } else if (key.name === "o" && selectedPr()) {
      ui.openExternalUrl(selectedPr()!.url);
    } else if (key.name === "e" && detailTab() === "diff" && activeDiffFile()) {
      key.preventDefault();
      const file = activeDiffFile()!;
      const row = activeDiffLine();
      const line = row?.newLine ?? row?.oldLine ?? undefined;
      void ui.openFileInEditor(file.path, line);
    } else if (key.name === "l" && selectedPr()) {
      const t = ui.activeThreadShell();
      const pr = selectedPr()!;
      if (t) {
        void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.linkPullRequest, {
          environmentId: t.environmentId,
          input: {
            threadId: t.thread.id,
            host: pr.host,
            repository: pr.repository,
            number: pr.number,
            url: pr.url,
            source: "manual",
          },
        });
        ui.appState.pushToast(`Linked PR #${pr.number} to active thread`, "success");
      }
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

  const preferredMergeMethod = (): PullRequestMergeMethod => {
    const mc = detail()?.mergeCapabilities;
    if (mc?.squash) return "squash";
    if (mc?.merge) return "merge";
    if (mc?.rebase) return "rebase";
    return "squash";
  };

  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={c().canvas}>
      <SurfaceHeader
        title="Pull Requests"
        subtitle={`${items().length} PR(s)`}
        active={isFocused()}
        right={
          <box flexDirection="row" gap={2} flexShrink={0}>
            <TabStrip
              items={[
                { id: "open" as const, label: "open" },
                { id: "merged" as const, label: "merged" },
                { id: "closed" as const, label: "closed" },
                { id: "all" as const, label: "all" },
              ]}
              active={prState()}
              onSelect={(st) => setPrState(st)}
            />
            <Show when={dims().width >= 88}>
              <text fg={c().border}>│</text>
              <TabStrip
                items={[
                  { id: "all" as const, label: "all" },
                  { id: "reviewing" as const, label: "review" },
                  { id: "authored" as const, label: "mine" },
                ]}
                active={involvement()}
                onSelect={(inv) => setInvolvement(inv)}
              />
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
          <input
            focused={true}
            value={search()}
            onInput={(v) => setSearch(v)}
            width="100%"
            textColor={c().text}
            backgroundColor={c().surfaceRaised}
          />
        </Show>
      </box>

      <box flexDirection="row" flexGrow={1} width="100%">
        {/* Left PR List (auto-narrows on small panes) */}
        <box
          flexDirection="column"
          width={dims().width < 76 ? 22 : 30}
          height="100%"
          border={["right"]}
          borderColor={c().border}
          backgroundColor={c().sidebar}
        >
          <scrollbox flexGrow={1} width="100%" scrollX={false} horizontalScrollbarOptions={{ visible: false }}>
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
                {(pr, idx) => {
                  const active = () => selectedIdx() === idx();
                  return (
                    <box
                      flexDirection="column"
                      width="100%"
                      paddingLeft={1}
                      paddingRight={1}
                      backgroundColor={active() ? c().sidebarRowActive : undefined}
                      onMouseDown={() => setSelectedIdx(idx())}
                    >
                      <box flexDirection="row" justifyContent="space-between" gap={1}>
                        <text fg={stateColor(pr.state)} wrapMode="none" flexShrink={1}>
                          <strong>{`${ui.icons().pullRequest} #${pr.number} ${truncateText(pr.title, 15)}`}</strong>
                        </text>
                        <text fg={c().textMuted} flexShrink={0}>
                          {formatRelativeTime(pr.updatedAt)}
                        </text>
                      </box>
                      <box flexDirection="row" justifyContent="space-between">
                        <text fg={c().sidebarMutedForeground} wrapMode="none">
                          {truncateText(`${pr.repository} · @${pr.author?.login ?? "unknown"}`, 22)}
                        </text>
                        <Show when={pr.stack}>
                          {(st) => (
                            <text fg={ui.theme().semantic.indigo} flexShrink={0}>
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
          </scrollbox>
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
                        <strong>{`#${pr().number} ${truncateText(pr().title, 48)}`}</strong>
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
                    <box flexDirection="row" gap={2} flexShrink={0}>
                      <QuietAction
                        keyHint="a"
                        label="Act"
                        color={c().accent}
                        onPress={() => setActionsMenuOpen((v) => !v)}
                      />
                      <QuietAction
                        keyHint="S"
                        label="Review"
                        color={ui.theme().semantic.success}
                        onPress={() => setReviewSubmitOpen(true)}
                      />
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
                    <Show when={pr().state === "open"}>
                      <QuietAction
                        label={`merge:${preferredMergeMethod()}`}
                        color={ui.theme().semantic.success}
                        onPress={() => void runPrAction("merge", preferredMergeMethod())}
                      />
                      <QuietAction
                        label={pr().isDraft ? "ready" : "draft"}
                        color={c().accent}
                        onPress={() => void runPrAction(pr().isDraft ? "ready" : "draft")}
                      />
                      <QuietAction
                        label="sync"
                        color={c().accent}
                        onPress={() => void runPrAction("update-branch")}
                      />
                      <QuietAction
                        label={detail()?.autoMergeEnabled ? "auto:on" : "auto:off"}
                        onPress={() =>
                          void runPrAction(
                            detail()?.autoMergeEnabled ? "disable-auto-merge" : "enable-auto-merge",
                            preferredMergeMethod(),
                          )
                        }
                      />
                      <QuietAction
                        label="close"
                        color={c().error}
                        onPress={() => void runPrAction("close")}
                      />
                    </Show>
                    <Show when={pr().state === "closed"}>
                      <QuietAction
                        label="reopen"
                        color={ui.theme().semantic.success}
                        onPress={() => void runPrAction("reopen")}
                      />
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
                    <input
                      focused={true}
                      value={commentBody()}
                      onInput={(v) => setCommentBody(v)}
                      placeholder="Write comment (Enter to post, Esc to cancel)…"
                      width="100%"
                      textColor={c().text}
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
                    <input
                      focused={true}
                      value={inlineDraftBody()}
                      onInput={(v) => setInlineDraftBody(v)}
                      placeholder="Draft inline review comment (Enter queues, Esc cancels)…"
                      width="100%"
                      textColor={c().text}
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
                      <For each={["approve", "request-changes", "comment"] as const}>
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
                    <input
                      focused={true}
                      value={reviewSummary()}
                      onInput={(v) => setReviewSummary(v)}
                      placeholder="Optional review summary body…"
                      width="100%"
                      textColor={c().text}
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
                    <input
                      focused={true}
                      value={replyBody()}
                      onInput={(v) => setReplyBody(v)}
                      placeholder="Reply to review thread (Enter to post, Esc to cancel)…"
                      width="100%"
                      textColor={c().text}
                      backgroundColor={c().surface}
                    />
                  </box>
                </Show>

                <scrollbox
                  flexGrow={1}
                  width="100%"
                  scrollX={false}
                  horizontalScrollbarOptions={{ visible: false }}
                  verticalScrollbarOptions={{ visible: true }}
                >
                  <box flexDirection="column" padding={1} gap={1}>
                    {/* TAB 1: SUMMARY */}
                    <Show when={detailTab() === "summary"}>
                      <text fg={c().textMuted}>
                        {`${pr().repository} · ${pr().baseBranch} ← ${pr().headBranch} · by @${pr().author?.login ?? "unknown"} · +${detail()?.additions ?? pr().additions} -${detail()?.deletions ?? pr().deletions}`}
                      </text>
                      <Show when={detail()?.checks && detail()!.checks.length > 0}>
                        <box
                          flexDirection="column"
                          border={true}
                          borderStyle="rounded"
                          borderColor={c().border}
                          paddingLeft={1}
                          paddingRight={1}
                        >
                          <text fg={c().text}>
                            <strong>{`Checks (${detail()!.checks.length})`}</strong>
                          </text>
                          <For each={detail()!.checks.slice(0, 14)}>
                            {(chk) => (
                              <text
                                fg={
                                  chk.status === "success"
                                    ? ui.theme().semantic.success
                                    : chk.status === "failure"
                                      ? c().error
                                      : c().warning
                                }
                              >
                                {`${chk.status === "success" ? ui.icons().done : chk.status === "failure" ? ui.icons().error : ui.icons().running} ${chk.name}${chk.required ? " (required)" : ""}`}
                              </text>
                            )}
                          </For>
                        </box>
                      </Show>
                      <Show when={detail()?.body}>
                        <markdown
                          content={detail()!.body}
                          syntaxStyle={ui.syntaxStyle()}
                          conceal={false}
                        />
                      </Show>
                    </Show>

                    {/* TAB 2: TIMELINE & REVIEW THREADS */}
                    <Show when={detailTab() === "timeline"}>
                      <Show
                        when={
                          (activity()?.reviewThreads.length ?? 0) > 0 ||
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
                        <Show when={(activity()?.reviewThreads.length ?? 0) > 0}>
                          <text fg={c().text}>
                            <strong>{`Review Threads (${activity()!.reviewThreads.length})`}</strong>
                          </text>
                          <For each={activity()!.reviewThreads}>
                            {(th, idx) => {
                              const selected = () => selectedThreadIdx() === idx();
                              return (
                                <box
                                  flexDirection="column"
                                  border={true}
                                  borderStyle="rounded"
                                  borderColor={selected() ? c().accent : c().border}
                                  paddingLeft={1}
                                  paddingRight={1}
                                  onMouseDown={() => setSelectedThreadIdx(idx())}
                                >
                                  <box flexDirection="row" justifyContent="space-between">
                                    <text fg={c().accent}>
                                      <strong>{`${th.path}${th.line ? `:${th.line}` : ""}`}</strong>
                                    </text>
                                    <box flexDirection="row" gap={2}>
                                      <text
                                        fg={th.isResolved ? ui.theme().semantic.success : c().warning}
                                      >
                                        {th.isResolved ? `${ui.icons().done} Resolved` : `${ui.icons().running} Open`}
                                      </text>
                                      <text
                                        fg={c().accent}
                                        onMouseDown={() => setReplyThreadId(th.id)}
                                      >
                                        [Reply]
                                      </text>
                                      <text
                                        fg={c().textMuted}
                                        onMouseDown={() =>
                                          void toggleThreadResolution(th.id, th.isResolved)
                                        }
                                      >
                                        {th.isResolved ? "[x:Reopen]" : "[x:Resolve]"}
                                      </text>
                                    </box>
                                  </box>
                                  <For each={th.comments}>
                                    {(cm) => (
                                      <box flexDirection="column" paddingLeft={1}>
                                        <text fg={c().textMuted}>
                                          {`@${cm.author?.login ?? "unknown"} · ${formatRelativeTime(cm.createdAt)}`}
                                        </text>
                                        <markdown
                                          content={cm.body}
                                          syntaxStyle={ui.syntaxStyle()}
                                          conceal={false}
                                        />
                                      </box>
                                    )}
                                  </For>
                                </box>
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
                              <markdown
                                content={cm.body}
                                syntaxStyle={ui.syntaxStyle()}
                                conceal={false}
                              />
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
                                  {`${ui.fileIcon(file().path)} ${diffFileIdx() + 1}/${parsedFiles().length}: ${truncateText(file().path, 34)}`.trim()}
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
                        <text fg={c().accent} onMouseDown={() => void triggerReviewGuide()}>
                          [g:Generate / Refresh Guide]
                        </text>
                      </box>
                      <Show
                        when={reviewGuideState()?.guide}
                        fallback={
                          <text fg={c().textMuted}>
                            {reviewGuideState()?.run?._tag === "Running"
                              ? "Generating AI Review Guide…"
                              : "No review guide generated yet for this PR. Press `g` to generate one."}
                          </text>
                        }
                      >
                        {(guide) => (
                          <For each={guide().stops}>
                            {(stop, idx) => (
                              <box
                                flexDirection="column"
                                border={true}
                                borderStyle="rounded"
                                borderColor={stop.attention ? c().warning : c().border}
                                paddingLeft={1}
                                paddingRight={1}
                              >
                                <box flexDirection="row" justifyContent="space-between">
                                  <text fg={c().text}>
                                    <strong>{`${idx() + 1}. ${stop.title}`}</strong>
                                  </text>
                                  <Show when={stop.attention}>
                                    {(att) => (
                                      <text fg={c().warning}>{`[${att().kind.toUpperCase()}]`}</text>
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
                              </box>
                            )}
                          </For>
                        )}
                      </Show>
                    </Show>
                  </box>
                </scrollbox>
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
