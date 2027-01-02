import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { IssueInvolvement, IssueListState } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import { clampSelectionIndex } from "../../state/secondarySurfaces.ts";
import { runCheckedAtomCommand } from "../../state/threadExecution.ts";
import {
  cycleIssueInvolvementFilter,
  cycleIssueStateFilter,
  formatIssueRowMeta,
  resolveIssueFilterKeyAction,
  resolveIssueIdentity,
} from "../../state/workspaceSurfaces.ts";
import { formatRelativeTime, truncateText, useSurfaceKeyContext, useT3Ui } from "../context.tsx";
import { MarkdownView } from "../components/MarkdownView.tsx";
import { AutoScrollBox, KeyHintsBar, QuietAction, SurfaceHeader, TabStrip, TextInput, ToastStack } from "../components/Primitives.tsx";
import { computeIssueDetailHeaderLayout, computeTwoColumnLayout } from "../paneLayout.ts";
import { usePaneWidth } from "../paneWidth.tsx";

export function IssuesSurface(props: { readonly focused?: boolean; readonly standalone?: boolean }) {
  const ui = useT3Ui();
  const dims = useTerminalDimensions();
  const paneWidth = usePaneWidth();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;
  const splitLayout = createMemo(() => computeTwoColumnLayout(paneWidth(), dims().height));
  const detailHeaderLayout = createMemo(() =>
    computeIssueDetailHeaderLayout(splitLayout().detailWidth),
  );

  const [issueState, setIssueState] = createSignal<IssueListState>("open");
  const [involvement, setInvolvement] = createSignal<IssueInvolvement>("all");
  const [search, setSearch] = createSignal("");
  const [searchFocused, setSearchFocused] = createSignal(false);
  const [selectedIdx, setSelectedIdx] = createSignal(0);
  const [commentOpen, setCommentOpen] = createSignal(false);
  const [commentBody, setCommentBody] = createSignal("");

  useSurfaceKeyContext("issues", () => ({
    active: isFocused(),
    editableFocus: isFocused() && (searchFocused() || commentOpen()),
  }));

  const envId = () => ui.primaryEnvId();

  const listRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const e = envId();
      if (!e) return null;
      return ui.runtime.atoms.issues.list({
        environmentId: e,
        input: {
          state: issueState(),
          involvement: involvement(),
          limit: 60,
          ...(search().trim() ? { query: search().trim() } : {}),
        },
      });
    },
    AsyncResult.initial(),
  );

  const items = createMemo(() => {
    const r = listRes();
    return r._tag === "Success" ? r.value.entries : [];
  });

  createEffect(() => {
    const count = items().length;
    setSelectedIdx((i) => clampSelectionIndex(i, count));
  });

  const selectedIssue = () => items()[selectedIdx()] ?? null;

  // Close and reset open comment composer when switching issues
  createEffect(
    on(
      () => resolveIssueIdentity(selectedIssue()),
      () => {
        setCommentOpen(false);
        setCommentBody("");
      },
      { defer: true },
    ),
  );

  createEffect(() => {
    const iss = selectedIssue();
    if (isFocused() && iss?.url) {
      ui.appState.setSurfaceReferenceHint("issues", {
        surface: "issues",
        url: iss.url,
        citeText: `${iss.key}: ${iss.title} (${iss.url})`,
      });
    } else {
      ui.appState.setSurfaceReferenceHint("issues", null);
    }
  });
  onCleanup(() => {
    ui.appState.setSurfaceReferenceHint("issues", null);
  });

  const detailRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const e = envId();
      const iss = selectedIssue();
      if (!e || !iss) return null;
      return ui.runtime.atoms.issues.detail({
        environmentId: e,
        input: {
          projectId: iss.projectId,
          tracker: iss.tracker,
          scope: iss.scope,
          key: iss.key,
        },
      });
    },
    AsyncResult.initial(),
  );

  const detail = createMemo(() => {
    const r = detailRes();
    return r._tag === "Success" ? r.value : null;
  });

  const launchThreadFromIssue = async () => {
    const iss = selectedIssue();
    const e = envId();
    if (!iss || !e) return;
    const prompt = `Work on issue ${iss.key}: ${iss.title}\n${iss.url}\n\n${detail()?.body ?? ""}`.trim();
    ui.startNewDraftForProject(e, iss.projectId);
    const key = ui.appState.activeDraft()?.draftId ?? "global";
    ui.appState.setDraftText(key, prompt);
    await ui.surfaceManager.openSurface("thread");
    ui.appState.pushToast(`Prepared draft thread for ${iss.key}`, "success");
  };

  let commentSubmitting = false;
  const submitComment = async () => {
    if (commentSubmitting) return;
    const e = envId();
    const iss = selectedIssue();
    const body = commentBody().trim();
    if (!e || !iss || !body) return;
    const issueIdentity = resolveIssueIdentity(iss);
    commentSubmitting = true;
    try {
      const res = await runCheckedAtomCommand({
        execute: () =>
          runAtomCommand(ui.runtime.registry, ui.runtime.atoms.issues.comment, {
            environmentId: e,
            input: {
              projectId: iss.projectId,
              tracker: iss.tracker,
              scope: iss.scope,
              key: iss.key,
              body,
            },
          }),
        errorPrefix: `Could not comment on ${iss.key}`,
        pushToast: ui.appState.pushToast,
      });
      if (!res.ok) return;
      if (resolveIssueIdentity(selectedIssue()) === issueIdentity) {
        setCommentOpen(false);
        setCommentBody("");
      }
      ui.appState.pushToast(`Commented on ${iss.key}`, "success");
    } finally {
      commentSubmitting = false;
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
        void submitComment();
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

    const filterAction = resolveIssueFilterKeyAction(key);
    if (filterAction === "cycle-state") {
      key.preventDefault();
      setIssueState((st) => cycleIssueStateFilter(st));
      return;
    }
    if (filterAction === "cycle-involvement") {
      key.preventDefault();
      setInvolvement((inv) => cycleIssueInvolvementFilter(inv));
      return;
    }

    const list = items();
    if (key.name === "down" || key.name === "j") {
      key.preventDefault();
      if (list.length > 0) setSelectedIdx((i) => Math.min(list.length - 1, i + 1));
    } else if (key.name === "up" || key.name === "k") {
      key.preventDefault();
      setSelectedIdx((i) => Math.max(0, i - 1));
    } else if (key.name === "/") {
      key.preventDefault();
      setSearchFocused(true);
    } else if (key.name === "t" && selectedIssue()) {
      key.preventDefault();
      void launchThreadFromIssue();
    } else if (key.name === "c" && selectedIssue()) {
      key.preventDefault();
      setCommentOpen(true);
    } else if (key.name === "o" && selectedIssue()) {
      ui.openExternalUrl(selectedIssue()!.url);
    }
  });

  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={c().canvas}>
      <SurfaceHeader
        title="Issues"
        subtitle={
          paneWidth() >= 86 || (paneWidth() >= 60 && paneWidth() < 76) || (paneWidth() >= 44 && paneWidth() < 56)
            ? `${items().length} issue(s)`
            : undefined
        }
        active={isFocused()}
        right={
          <box flexDirection="row" gap={paneWidth() < 86 ? 1 : 2} flexShrink={0}>
            <Show
              when={paneWidth() >= 56}
              fallback={
                <box
                  flexDirection="row"
                  gap={0}
                  flexShrink={0}
                  onMouseDown={() => setIssueState((st) => cycleIssueStateFilter(st))}
                >
                  <text fg={c().accent} flexShrink={0} wrapMode="none">f:</text>
                  <text fg={c().accent} flexShrink={0} wrapMode="none">
                    <strong>{issueState()}</strong>
                  </text>
                </box>
              }
            >
              <box flexDirection="row" gap={1} flexShrink={0}>
                <text
                  fg={c().accent}
                  flexShrink={0}
                  wrapMode="none"
                  onMouseDown={() => setIssueState((st) => cycleIssueStateFilter(st))}
                >
                  f:
                </text>
                <TabStrip
                  compact={paneWidth() < 86}
                  items={[
                    { id: "open" as const, label: "open" },
                    { id: "closed" as const, label: "closed" },
                    { id: "all" as const, label: "all" },
                  ]}
                  active={issueState()}
                  onSelect={(st) => setIssueState(st)}
                />
              </box>
            </Show>
            <Show
              when={paneWidth() >= 76}
              fallback={
                <Show when={paneWidth() >= 32}>
                  <text fg={c().border} flexShrink={0} wrapMode="none">│</text>
                  <box
                    flexDirection="row"
                    gap={0}
                    flexShrink={0}
                    onMouseDown={() => setInvolvement((inv) => cycleIssueInvolvementFilter(inv))}
                  >
                    <text fg={c().accent} flexShrink={0} wrapMode="none">w:</text>
                    <text fg={c().accent} flexShrink={0} wrapMode="none">
                      <strong>{involvement()}</strong>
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
                  onMouseDown={() => setInvolvement((inv) => cycleIssueInvolvementFilter(inv))}
                >
                  w:
                </text>
                <TabStrip
                  compact={paneWidth() < 90}
                  items={[
                    { id: "all" as const, label: "all" },
                    { id: "assigned" as const, label: "assigned" },
                    { id: "authored" as const, label: "authored" },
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
              {search() || "Filter Linear / Jira / GitHub issues…"}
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
        {/* Left Issue List */}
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
                    {listRes()._tag === "Initial" ? "Loading issues…" : "No issues found."}
                  </text>
                </box>
              }
            >
              <For each={items()}>
                {(iss, idx) => {
                  const active = () => selectedIdx() === idx();
                  const titleMax = () => Math.max(10, splitLayout().listWidth - iss.displayKey.length - 12);
                  return (
                    <box
                      flexDirection="column"
                      width="100%"
                      paddingLeft={1}
                      paddingRight={1}
                      backgroundColor={active() ? c().sidebarRowActive : undefined}
                      onMouseDown={() => setSelectedIdx(idx())}
                    >
                      <box flexDirection="row" justifyContent="space-between" gap={1} overflow="hidden">
                        <text fg={c().accent} flexShrink={1} wrapMode="none">
                          <strong>{`${ui.icons().issue} ${iss.displayKey} ${truncateText(iss.title, titleMax())}`}</strong>
                        </text>
                        <text fg={c().textMuted} flexShrink={0} wrapMode="none">{formatRelativeTime(iss.updatedAt)}</text>
                      </box>
                      <text fg={c().sidebarMutedForeground} wrapMode="none">
                        {formatIssueRowMeta(iss, Math.max(14, splitLayout().listWidth - 4))}
                      </text>
                    </box>
                  );
                }}
              </For>
            </Show>
          </AutoScrollBox>
        </box>

        {/* Right Issue Detail */}
        <box flexDirection="column" flexGrow={1} height="100%">
          <Show
            when={selectedIssue()}
            fallback={
              <box padding={2}>
                <text fg={c().textMuted}>Select an issue to inspect or launch a thread.</text>
              </box>
            }
          >
            {(iss) => (
              <box flexDirection="column" flexGrow={1} width="100%">
                <box
                  flexDirection={detailHeaderLayout().stacked ? "column" : "row"}
                  justifyContent="space-between"
                  gap={detailHeaderLayout().stacked ? 0 : 1}
                  flexShrink={0}
                  paddingLeft={1}
                  paddingRight={1}
                  backgroundColor={c().surfaceRaised}
                  border={["bottom"]}
                  borderColor={c().border}
                  overflow="hidden"
                >
                  <text fg={c().text} flexShrink={1} wrapMode="none">
                    <strong>
                      {truncateText(
                        `${iss().displayKey} · ${iss().title}`,
                        detailHeaderLayout().titleMaxChars,
                      )}
                    </strong>
                  </text>
                  <box flexDirection="row" gap={detailHeaderLayout().actionsGap} flexShrink={0}>
                    <QuietAction
                      keyHint="t"
                      label="Thread"
                      color={ui.theme().semantic.success}
                      bold={true}
                      onPress={() => void launchThreadFromIssue()}
                    />
                    <QuietAction
                      keyHint="c"
                      label="Comment"
                      color={c().accent}
                      onPress={() => setCommentOpen(true)}
                    />
                    <text
                      fg={ui.theme().semantic.info}
                      flexShrink={0}
                      wrapMode="none"
                      onMouseDown={() => ui.openExternalUrl(iss().url)}
                    >
                      <a href={iss().url}>o open</a>
                    </text>
                  </box>
                </box>

                <Show when={commentOpen()}>
                  <box flexDirection="row" gap={1} flexShrink={0} paddingLeft={1} paddingRight={1} backgroundColor={c().surfaceOverlay}>
                    <text fg={c().accent} flexShrink={0}>Comment:</text>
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

                <AutoScrollBox flexGrow={1} width="100%">
                  <box flexDirection="column" padding={1} gap={1}>
                    <text fg={c().textMuted}>
                      {`${iss().tracker} · ${iss().scope} · ${iss().state.name}`}
                    </text>
                    <Show when={detail()?.body}>
                      <MarkdownView content={detail()!.body} />
                    </Show>
                    <Show when={(detail()?.comments.length ?? 0) > 0}>
                      <text fg={c().textMuted}>
                        <strong>{`Comments (${detail()!.comments.length})`}</strong>
                      </text>
                      <For each={detail()!.comments}>
                        {(cm) => (
                          <box flexDirection="column" border={["left"]} borderColor={c().border} paddingLeft={1}>
                            <text fg={c().accent}>
                              {`${cm.author?.name ?? cm.author?.login ?? "user"} · ${formatRelativeTime(cm.createdAt)}`}
                            </text>
                            <MarkdownView content={cm.body} />
                          </box>
                        )}
                      </For>
                    </Show>
                  </box>
                </AutoScrollBox>
              </box>
            )}
          </Show>
        </box>
      </box>

      <KeyHintsBar
        hints={[
          { key: "j/k", label: "Select" },
          { key: "f/w", label: "Filter" },
          { key: "t", label: "Launch Thread" },
          { key: "c", label: "Comment" },
          { key: "o", label: "Browser" },
        ]}
      />

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
