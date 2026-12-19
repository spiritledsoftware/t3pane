import { useKeyboard } from "@opentui/solid";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { PullRequestInvolvement, PullRequestListState } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import { formatRelativeTime, truncateText, useGlobalShortcuts, useT3Ui } from "../context.tsx";
import { KeyHintsBar, SurfaceHeader, ToastStack } from "../components/Primitives.tsx";

export function PullRequestsSurface(props: {
  readonly focused?: boolean;
  readonly standalone?: boolean;
}) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;

  const [prState, setPrState] = createSignal<PullRequestListState>("open");
  const [involvement, setInvolvement] = createSignal<PullRequestInvolvement>("all");
  const [search, setSearch] = createSignal("");
  const [searchFocused, setSearchFocused] = createSignal(false);
  const [selectedIdx, setSelectedIdx] = createSignal(0);
  const [detailTab, setDetailTab] = createSignal<"summary" | "timeline" | "diff">("summary");
  const [commentOpen, setCommentOpen] = createSignal(false);
  const [commentBody, setCommentBody] = createSignal("");

  if (props.standalone) {
    useGlobalShortcuts({ inEditor: () => searchFocused() || commentOpen() });
  }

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

  const prDiffText = createMemo(() => {
    const r = prDiffRes();
    return r._tag === "Success" ? r.value.patch : "";
  });

  const submitComment = async () => {
    const e = envId();
    const pr = selectedPr();
    const body = commentBody().trim();
    setCommentOpen(false);
    setCommentBody("");
    if (!e || !pr || !body) return;
    await runAtomCommand(ui.runtime.registry, ui.runtime.atoms.pullRequests.comment, {
      environmentId: e,
      input: {
        projectId: pr.projectId,
        repository: pr.repository,
        number: pr.number,
        body,
      },
    });
    ui.appState.pushToast(`Commented on PR #${pr.number}`, "success");
  };

  useKeyboard((key) => {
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
    } else if (key.name === "1") {
      setDetailTab("summary");
    } else if (key.name === "2") {
      setDetailTab("timeline");
    } else if (key.name === "3") {
      setDetailTab("diff");
    } else if (key.name === "c" && selectedPr()) {
      key.preventDefault();
      setCommentOpen(true);
    } else if (key.name === "o" && selectedPr()) {
      ui.openExternalUrl(selectedPr()!.url);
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

  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={c().canvas}>
      <SurfaceHeader
        title="Pull Requests"
        subtitle={`${items().length} PR(s)`}
        active={isFocused()}
        right={
          <box flexDirection="row" gap={1}>
            <For each={["open", "merged", "closed", "all"] as const}>
              {(st) => (
                <text
                  fg={prState() === st ? c().accent : c().textMuted}
                  onMouseDown={() => setPrState(st)}
                >
                  {`[${st}]`}
                </text>
              )}
            </For>
            <text fg={c().border}>|</text>
            <For each={["all", "reviewing", "authored"] as const}>
              {(inv) => (
                <text
                  fg={involvement() === inv ? c().accent : c().textMuted}
                  onMouseDown={() => setInvolvement(inv)}
                >
                  {`[${inv}]`}
                </text>
              )}
            </For>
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
        <text fg={c().textMuted}>{"/ "}</text>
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
        {/* Left PR List */}
        <box
          flexDirection="column"
          width={38}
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
                    {prListRes()._tag === "Initial" ? "Loading pull requests…" : "No pull requests match filters."}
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
                      <box flexDirection="row" justifyContent="space-between">
                        <text fg={stateColor(pr.state)}>
                          <strong>{`#${pr.number} ${truncateText(pr.title, 26)}`}</strong>
                        </text>
                        <text fg={c().textMuted}>{formatRelativeTime(pr.updatedAt)}</text>
                      </box>
                      <text fg={c().sidebarMutedForeground}>
                        {truncateText(`${pr.repository} · @${pr.author?.login ?? "unknown"}`, 34)}
                      </text>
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
                <text fg={c().textMuted}>Select a pull request to inspect details, checks, and diff.</text>
              </box>
            }
          >
            {(pr) => (
              <box flexDirection="column" flexGrow={1} width="100%">
                {/* Detail Header & Action Bar */}
                <box
                  flexDirection="column"
                  paddingLeft={1}
                  paddingRight={1}
                  backgroundColor={c().surfaceRaised}
                  border={["bottom"]}
                  borderColor={c().border}
                >
                  <box flexDirection="row" justifyContent="space-between">
                    <text fg={c().text}>
                      <strong>{`#${pr().number} ${pr().title}`}</strong>
                    </text>
                    <text fg={stateColor(pr().state)}>{pr().state.toUpperCase()}</text>
                  </box>
                  <box flexDirection="row" justifyContent="space-between">
                    <box flexDirection="row" gap={2}>
                      <text
                        fg={detailTab() === "summary" ? c().accent : c().textMuted}
                        onMouseDown={() => setDetailTab("summary")}
                      >
                        [1:Summary]
                      </text>
                      <text
                        fg={detailTab() === "timeline" ? c().accent : c().textMuted}
                        onMouseDown={() => setDetailTab("timeline")}
                      >
                        [2:Timeline]
                      </text>
                      <text
                        fg={detailTab() === "diff" ? c().accent : c().textMuted}
                        onMouseDown={() => setDetailTab("diff")}
                      >
                        [3:Diff]
                      </text>
                    </box>
                    <box flexDirection="row" gap={2}>
                      <text fg={c().accent} onMouseDown={() => setCommentOpen(true)}>
                        [c:Comment]
                      </text>
                      <text fg={c().accent} onMouseDown={() => ui.openExternalUrl(pr().url)}>
                        [o:Browser]
                      </text>
                      <text
                        fg={ui.theme().semantic.success}
                        onMouseDown={() => {
                          const e = envId();
                          if (!e) return;
                          void runAtomCommand(
                            ui.runtime.registry,
                            ui.runtime.atoms.pullRequests.submitReview,
                            {
                              environmentId: e,
                              input: {
                                projectId: pr().projectId,
                                repository: pr().repository,
                                number: pr().number,
                                verdict: "approve",
                                body: "",
                                comments: [],
                              },
                            },
                          );
                          ui.appState.pushToast(`Approved PR #${pr().number}`, "success");
                        }}
                      >
                        [Approve]
                      </text>
                    </box>
                  </box>
                </box>

                <Show when={commentOpen()}>
                  <box flexDirection="row" gap={1} paddingLeft={1} paddingRight={1} backgroundColor={c().surfaceOverlay}>
                    <text fg={c().accent}>PR Comment:</text>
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

                <scrollbox flexGrow={1} width="100%" scrollX={false} horizontalScrollbarOptions={{ visible: false }} verticalScrollbarOptions={{ visible: true }}>
                  <box flexDirection="column" padding={1} gap={1}>
                    <Show when={detailTab() === "summary"}>
                      <text fg={c().textMuted}>
                        {`${pr().repository} · ${pr().baseBranch ?? "main"} ← ${pr().headBranch ?? "branch"} · by @${pr().author?.login ?? "unknown"}`}
                      </text>
                      <Show when={detail()?.checks && detail()!.checks.length > 0}>
                        <box flexDirection="column" border={true} borderStyle="rounded" borderColor={c().border} paddingLeft={1} paddingRight={1}>
                          <text fg={c().text}>
                            <strong>{`Checks (${detail()!.checks.length})`}</strong>
                          </text>
                          <For each={detail()!.checks.slice(0, 12)}>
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
                                {`${chk.status === "success" ? "✓" : chk.status === "failure" ? "✕" : "●"} ${chk.name}`}
                              </text>
                            )}
                          </For>
                        </box>
                      </Show>
                      <Show when={detail()?.body}>
                        <markdown content={detail()!.body} syntaxStyle={ui.syntaxStyle()} conceal={false} />
                      </Show>
                    </Show>

                    <Show when={detailTab() === "timeline"}>
                      <Show
                        when={(activity()?.comments.length ?? 0) > 0 || (activity()?.commits.length ?? 0) > 0}
                        fallback={
                          <text fg={c().textMuted}>
                            {prActivityRes()._tag === "Initial"
                              ? "Loading PR timeline…"
                              : "No conversation comments or commits yet."}
                          </text>
                        }
                      >
                        <Show when={(activity()?.commits.length ?? 0) > 0}>
                          <text fg={c().textMuted}>
                            <strong>{`Commits (${activity()!.commits.length})`}</strong>
                          </text>
                          <For each={activity()!.commits.slice(0, 10)}>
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
                              <markdown content={cm.body} syntaxStyle={ui.syntaxStyle()} conceal={false} />
                            </box>
                          )}
                        </For>
                      </Show>
                    </Show>

                    <Show when={detailTab() === "diff"}>
                      <Show
                        when={prDiffText().length > 0}
                        fallback={<text fg={c().textMuted}>Loading pull request diff…</text>}
                      >
                        <diff
                          diff={prDiffText()}
                          view={ui.appState.preferences().diffLayout}
                          syntaxStyle={ui.syntaxStyle()}
                          showLineNumbers={true}
                          addedBg={ui.theme().semantic.diffAddBg}
                          removedBg={ui.theme().semantic.diffRemoveBg}
                          addedSignColor={ui.theme().semantic.diffAddFg}
                          removedSignColor={ui.theme().semantic.diffRemoveFg}
                        />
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
        hints={[
          { key: "j/k", label: "Select" },
          { key: "1/2/3", label: "Tab" },
          { key: "c", label: "Comment" },
          { key: "l", label: "Link Thread" },
          { key: "o", label: "Browser" },
          { key: "r", label: "Refresh" },
        ]}
      />

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
