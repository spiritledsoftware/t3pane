import { pathToFiletype } from "@opentui/core";
import { useKeyboard } from "@opentui/solid";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";
import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import { truncateText, useGlobalShortcuts, useT3Ui } from "../context.tsx";
import { KeyHintsBar, SurfaceHeader, ToastStack } from "../components/Primitives.tsx";

interface DiffFileEntry {
  readonly path: string;
  readonly insertions: number;
  readonly deletions: number;
  readonly patch: string;
}

function splitUnifiedDiffByFile(rawDiff: string): DiffFileEntry[] {
  if (!rawDiff || !rawDiff.trim()) return [];
  const chunks = rawDiff.split(/^diff --git /m).filter((s) => s.trim().length > 0);
  return chunks.map((chunk) => {
    const full = `diff --git ${chunk}`;
    const header = chunk.split("\n")[0] ?? "";
    const match = header.match(/a\/(.+?)\s+b\/(.+)$/);
    const filePath = match?.[2] ?? header.trim();
    let insertions = 0;
    let deletions = 0;
    for (const line of full.split("\n")) {
      if (line.startsWith("+") && !line.startsWith("+++")) insertions++;
      else if (line.startsWith("-") && !line.startsWith("---")) deletions++;
    }
    return { path: filePath, insertions, deletions, patch: full };
  });
}

export function DiffSurface(props: { readonly focused?: boolean; readonly standalone?: boolean }) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;

  const [selectedFileIdx, setSelectedFileIdx] = createSignal(0);
  const [localDiffText, setLocalDiffText] = createSignal<string>("");
  const [diffLoading, setDiffLoading] = createSignal(false);
  const [commitOpen, setCommitOpen] = createSignal(false);
  const [commitMessage, setCommitMessage] = createSignal("");
  const [commentOpen, setCommentOpen] = createSignal(false);
  const [commentText, setCommentText] = createSignal("");
  const [refreshTick, setRefreshTick] = createSignal(0);

  if (props.standalone) {
    useGlobalShortcuts({ inEditor: () => commitOpen() || commentOpen() });
  }

  const thread = () => ui.activeThreadShell();
  const envId = () => thread()?.environmentId ?? ui.primaryEnvId();
  const cwd = createMemo(
    () =>
      thread()?.thread.worktreePath ??
      ui.activeProject()?.project.workspaceRoot ??
      null,
  );

  const vcsStatusRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const e = envId();
      const dir = cwd();
      if (!e || !dir) return null;
      return ui.runtime.atoms.vcs.status({
        environmentId: e,
        input: { cwd: dir, omitWorkingTreeFiles: false },
      });
    },
    AsyncResult.initial(),
  );

  const checkpoints = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const t = thread();
      if (!t) return null;
      return ui.runtime.atoms.threadDetails.checkpointSummariesAtom({
        environmentId: t.environmentId,
        threadId: t.thread.id,
      });
    },
    [],
  );

  // Also query server-side fullThreadDiff when scope === "latest"
  const fullThreadDiffRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      if (ui.appState.diffScope() !== "latest") return null;
      const t = thread();
      const latestTurn = checkpoints().at(-1)?.checkpointTurnCount ?? 1;
      if (!t) return null;
      return ui.runtime.atoms.orchestration.fullThreadDiff({
        environmentId: t.environmentId,
        input: {
          threadId: t.thread.id,
          toTurnCount: latestTurn,
          ignoreWhitespace: ui.appState.preferences().diffIgnoreWhitespace,
        },
      });
    },
    AsyncResult.initial(),
  );

  // For local checkouts, read real git diff for "branch" or "unstaged" scopes
  createEffect(() => {
    const scope = ui.appState.diffScope();
    const dir = cwd();
    const ignoreWs = ui.appState.preferences().diffIgnoreWhitespace;
    void refreshTick();
    if (scope === "latest" || !dir) return;

    setDiffLoading(true);
    const args = ["git", "-C", dir, "diff", ...(ignoreWs ? ["-w"] : [])];
    if (scope === "branch") {
      const base = ui.appState.baseBranch() ?? "HEAD";
      args.push(base);
    }
    const proc = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
    void new Response(proc.stdout)
      .text()
      .then((text) => {
        setLocalDiffText(text);
        setDiffLoading(false);
      })
      .catch(() => {
        setLocalDiffText("");
        setDiffLoading(false);
      });
  });

  const rawDiff = createMemo(() => {
    if (ui.appState.diffScope() === "latest") {
      const res = fullThreadDiffRes();
      return res._tag === "Success" ? res.value.diff : "";
    }
    return localDiffText();
  });

  const files = createMemo(() => splitUnifiedDiffByFile(rawDiff()));

  createEffect(() => {
    const len = files().length;
    if (len > 0 && selectedFileIdx() >= len) {
      setSelectedFileIdx(len - 1);
    }
  });

  const activeFile = () => files()[selectedFileIdx()] ?? null;
  const activeFiletype = createMemo(() => {
    const f = activeFile();
    if (!f) return undefined;
    return pathToFiletype(f.path) ?? undefined;
  });

  const runGitLocal = async (args: string[], label: string) => {
    const dir = cwd();
    if (!dir) return;
    const proc = Bun.spawnSync(["git", "-C", dir, ...args], { stdout: "pipe", stderr: "pipe" });
    if (proc.exitCode === 0) {
      ui.appState.pushToast(label, "success");
      setRefreshTick((t) => t + 1);
      const e = envId();
      if (e) {
        void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.vcs.refreshStatus, {
          environmentId: e,
          input: { cwd: dir },
        });
      }
    } else {
      ui.appState.pushToast(`git failed: ${proc.stderr.toString("utf8").trim().slice(0, 80)}`, "error");
    }
  };

  useKeyboard((key) => {
    if (!isFocused() || ui.appState.overlay().kind !== "none") return;

    if (commitOpen()) {
      if (key.name === "escape") {
        key.preventDefault();
        setCommitOpen(false);
      } else if (key.name === "return") {
        key.preventDefault();
        const msg = commitMessage().trim();
        setCommitOpen(false);
        setCommitMessage("");
        if (msg) void runGitLocal(["commit", "-m", msg], `Committed: ${truncateText(msg, 36)}`);
      }
      return;
    }

    if (commentOpen()) {
      if (key.name === "escape") {
        key.preventDefault();
        setCommentOpen(false);
      } else if (key.name === "return") {
        key.preventDefault();
        const f = activeFile();
        const note = commentText().trim();
        setCommentOpen(false);
        setCommentText("");
        if (f && note) {
          const keyStr = thread()?.thread.id ?? ui.appState.activeDraft()?.draftId ?? "global";
          const prev = ui.appState.getDraftText(keyStr);
          const snippet = `Review comment on \`${f.path}\`:\n${note}`;
          ui.appState.setDraftText(keyStr, prev ? `${prev}\n\n${snippet}` : snippet);
          ui.appState.pushToast(`Added inline comment on ${f.path} to composer`, "success");
        }
      }
      return;
    }

    if (key.name === "down" || key.name === "j") {
      key.preventDefault();
      if (files().length > 0) setSelectedFileIdx((i) => Math.min(files().length - 1, i + 1));
    } else if (key.name === "up" || key.name === "k") {
      key.preventDefault();
      setSelectedFileIdx((i) => Math.max(0, i - 1));
    } else if (key.name === "v") {
      key.preventDefault();
      const next = ui.appState.preferences().diffLayout === "unified" ? "split" : "unified";
      ui.appState.updatePreferences({ diffLayout: next });
      ui.appState.pushToast(`Diff layout: ${next}`, "info");
    } else if (key.name === "w") {
      key.preventDefault();
      const next = !ui.appState.preferences().diffIgnoreWhitespace;
      ui.appState.updatePreferences({ diffIgnoreWhitespace: next });
      ui.appState.pushToast(next ? "Ignoring whitespace" : "Showing whitespace", "info");
    } else if (key.name === "1") {
      ui.appState.setDiffScope("branch");
    } else if (key.name === "2") {
      ui.appState.setDiffScope("unstaged");
    } else if (key.name === "3") {
      ui.appState.setDiffScope("latest");
    } else if (key.name === "r") {
      setRefreshTick((t) => t + 1);
    } else if (key.name === "s") {
      void runGitLocal(["add", "-A"], "Staged all changes");
    } else if (key.name === "u") {
      void runGitLocal(["reset"], "Unstaged all changes");
    } else if (key.name === "c" && activeFile()) {
      key.preventDefault();
      setCommentOpen(true);
    } else if (key.name === "m") {
      key.preventDefault();
      setCommitOpen(true);
    } else if (key.name === "p") {
      void runGitLocal(["push"], "Pushed branch");
    }
  });

  const totals = createMemo(() => {
    let add = 0;
    let del = 0;
    for (const f of files()) {
      add += f.insertions;
      del += f.deletions;
    }
    return { add, del };
  });

  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={c().canvas}>
      <SurfaceHeader
        title="Diffs"
        subtitle={`${files().length}f +${totals().add} -${totals().del}`}
        active={isFocused()}
        right={
          <box flexDirection="row" gap={1} flexShrink={0}>
            <text
              fg={ui.appState.diffScope() === "branch" ? c().accent : c().textMuted}
              onMouseDown={() => ui.appState.setDiffScope("branch")}
            >
              [1:Branch]
            </text>
            <text
              fg={ui.appState.diffScope() === "unstaged" ? c().accent : c().textMuted}
              onMouseDown={() => ui.appState.setDiffScope("unstaged")}
            >
              [2:Local]
            </text>
            <text
              fg={ui.appState.diffScope() === "latest" ? c().accent : c().textMuted}
              onMouseDown={() => ui.appState.setDiffScope("latest")}
            >
              [3:Turn]
            </text>
            <text
              fg={c().textMuted}
              onMouseDown={() =>
                ui.appState.updatePreferences({
                  diffLayout:
                    ui.appState.preferences().diffLayout === "unified" ? "split" : "unified",
                })
              }
            >
              {`[${ui.appState.preferences().diffLayout === "unified" ? "uni" : "spl"}]`}
            </text>
          </box>
        }
      />

      {/* Git Actions Toolbar */}
      <box
        flexDirection="row"
        justifyContent="space-between"
        height={2}
        flexShrink={0}
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={c().surfaceRaised}
        border={["bottom"]}
        borderColor={c().border}
        overflow="hidden"
      >
        <box flexDirection="row" gap={1} flexShrink={1} overflow="hidden">
          <text fg={c().textMuted} flexShrink={1} wrapMode="none">
            {truncateText(
              `⎇ ${thread()?.thread.branch ?? (vcsStatusRes()._tag === "Success" ? (vcsStatusRes() as { readonly value: { readonly branchChanges?: { readonly baseRef: string | null } } }).value.branchChanges?.baseRef ?? "working" : "working")}`,
              14,
            )}
          </text>
          <text fg={c().accent} flexShrink={0} wrapMode="none" onMouseDown={() => void runGitLocal(["add", "-A"], "Staged all")}>
            [s:Stage]
          </text>
          <text fg={c().textMuted} flexShrink={0} wrapMode="none" onMouseDown={() => void runGitLocal(["reset"], "Unstaged all")}>
            [u:Unstage]
          </text>
          <text fg={c().accent} flexShrink={0} wrapMode="none" onMouseDown={() => setCommitOpen(true)}>
            [m:Commit]
          </text>
          <text fg={c().accent} flexShrink={0} wrapMode="none" onMouseDown={() => void runGitLocal(["push"], "Pushed")}>
            [p:Push]
          </text>
          <text
            fg={c().textMuted}
            flexShrink={0}
            wrapMode="none"
            onMouseDown={() => {
              const e = envId();
              const dir = cwd();
              if (!e || !dir) return;
              void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.vcs.pull, {
                environmentId: e,
                input: { cwd: dir },
              });
              ui.appState.pushToast("Pulling branch…", "info");
            }}
          >
            [Pull]
          </text>
        </box>
        <text fg={c().textMuted} flexShrink={0} wrapMode="none" onMouseDown={() => setRefreshTick((t) => t + 1)}>
          [r:Refresh]
        </text>
      </box>

      {/* Inline Commit Prompt */}
      <Show when={commitOpen()}>
        <box flexDirection="row" gap={1} paddingLeft={1} paddingRight={1} backgroundColor={c().surfaceOverlay}>
          <text fg={c().accent}>Commit message:</text>
          <input
            focused={true}
            value={commitMessage()}
            onInput={(v) => setCommitMessage(v)}
            placeholder="feat: … (Enter to commit, Esc to cancel)"
            width="100%"
            textColor={c().text}
            backgroundColor={c().surface}
          />
        </box>
      </Show>

      {/* Inline Review Comment Prompt */}
      <Show when={commentOpen()}>
        <box flexDirection="row" gap={1} paddingLeft={1} paddingRight={1} backgroundColor={c().surfaceOverlay}>
          <text fg={c().accent}>{`Comment on ${activeFile()?.path ?? ""}:`}</text>
          <input
            focused={true}
            value={commentText()}
            onInput={(v) => setCommentText(v)}
            placeholder="Add review feedback to composer… (Enter to attach)"
            width="100%"
            textColor={c().text}
            backgroundColor={c().surface}
          />
        </box>
      </Show>

      {/* Main Split: File Tree + Syntax-Highlighted Diff Viewer */}
      <box flexDirection="row" flexGrow={1} width="100%">
        <box
          flexDirection="column"
          width={28}
          height="100%"
          border={["right"]}
          borderColor={c().border}
          backgroundColor={c().sidebar}
        >
          <scrollbox flexGrow={1} width="100%" scrollX={false} horizontalScrollbarOptions={{ visible: false }}>
            <Show
              when={files().length > 0}
              fallback={
                <box padding={1}>
                  <text fg={c().textMuted}>{diffLoading() ? "Loading diff…" : "Working tree clean."}</text>
                </box>
              }
            >
              <For each={files()}>
                {(file, idx) => {
                  const active = () => selectedFileIdx() === idx();
                  return (
                    <box
                      flexDirection="row"
                      justifyContent="space-between"
                      width="100%"
                      height={1}
                      paddingLeft={1}
                      paddingRight={1}
                      backgroundColor={active() ? c().sidebarRowActive : undefined}
                      onMouseDown={() => setSelectedFileIdx(idx())}
                    >
                      <text fg={active() ? c().text : c().sidebarForeground}>
                        {truncateText(file.path, 18)}
                      </text>
                      <box flexDirection="row" gap={1}>
                        <text fg={ui.theme().semantic.success}>{`+${file.insertions}`}</text>
                        <text fg={c().error}>{`-${file.deletions}`}</text>
                      </box>
                    </box>
                  );
                }}
              </For>
            </Show>
          </scrollbox>
        </box>

        <scrollbox flexGrow={1} height="100%" scrollX={false} horizontalScrollbarOptions={{ visible: false }} verticalScrollbarOptions={{ visible: true }}>
          <Show
            when={activeFile()}
            fallback={
              <box padding={2}>
                <text fg={c().textMuted}>No diff hunks for the selected scope.</text>
              </box>
            }
          >
            {(file) => (
              <box flexDirection="column" width="100%" padding={1}>
                <diff
                  diff={file().patch}
                  view={ui.appState.preferences().diffLayout}
                  filetype={activeFiletype()}
                  syntaxStyle={ui.syntaxStyle()}
                  showLineNumbers={true}
                  addedBg={ui.theme().semantic.diffAddBg}
                  removedBg={ui.theme().semantic.diffRemoveBg}
                  addedSignColor={ui.theme().semantic.diffAddFg}
                  removedSignColor={ui.theme().semantic.diffRemoveFg}
                />
              </box>
            )}
          </Show>
        </scrollbox>
      </box>

      <KeyHintsBar
        hints={[
          { key: "j/k", label: "File" },
          { key: "v", label: "Unified/Split" },
          { key: "w", label: "Whitespace" },
          { key: "c", label: "Review Comment" },
          { key: "Alt+W", label: "Close" },
        ]}
      />

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
