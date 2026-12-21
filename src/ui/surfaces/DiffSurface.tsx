import type { DiffRenderable, ScrollBoxRenderable } from "@opentui/core";
import { pathToFiletype } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { GitRefName } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import { resolveFullThreadDiffTurnCount } from "../../state/workspaceSurfaces.ts";
import { truncateText, useSurfaceKeyContext, useT3Ui } from "../context.tsx";
import {
  DiffStatPips,
  KeyHintsBar,
  QuietAction,
  SurfaceHeader,
  TabStrip,
  TextInput,
  ToastStack,
} from "../components/Primitives.tsx";
import { parseUnifiedPatch } from "../diff/patchParser.ts";
import { computeDiffPaneLayout, computeWorktreeDrawerLayout } from "../paneLayout.ts";
import { usePaneWidth } from "../paneWidth.tsx";
import { formatSplitPath, inferDiffFileStatus } from "../visuals.ts";

interface WorktreeItem {
  readonly path: string;
  readonly branch: string;
  readonly head: string;
  readonly isMain: boolean;
}

function listGitWorktrees(dir: string): WorktreeItem[] {
  const proc = Bun.spawnSync(["git", "-C", dir, "worktree", "list", "--porcelain"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) return [];
  const raw = proc.stdout.toString("utf8");
  const blocks = raw.split(/\n\n+/).filter((b) => b.trim().length > 0);
  const out: WorktreeItem[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i]!.split("\n");
    let wtPath = "";
    let head = "";
    let branch = "(detached)";
    for (const line of lines) {
      if (line.startsWith("worktree ")) wtPath = line.slice("worktree ".length).trim();
      else if (line.startsWith("HEAD ")) head = line.slice("HEAD ".length).trim().slice(0, 7);
      else if (line.startsWith("branch ")) {
        branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
      }
    }
    if (wtPath) {
      out.push({ path: wtPath, branch, head, isMain: i === 0 });
    }
  }
  return out;
}

export function DiffSurface(props: { readonly focused?: boolean; readonly standalone?: boolean }) {
  const ui = useT3Ui();
  const dims = useTerminalDimensions();
  const paneWidth = usePaneWidth();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;
  const layout = createMemo(() => computeDiffPaneLayout(paneWidth(), dims().height));
  const wtLayout = createMemo(() => computeWorktreeDrawerLayout(paneWidth()));

  const [selectedFileIdx, setSelectedFileIdx] = createSignal(0);
  const [localDiffText, setLocalDiffText] = createSignal<string>("");
  const [diffLoading, setDiffLoading] = createSignal(false);
  const [commitOpen, setCommitOpen] = createSignal(false);
  const [commitMessage, setCommitMessage] = createSignal("");
  const [commentOpen, setCommentOpen] = createSignal(false);
  const [commentText, setCommentText] = createSignal("");
  const [worktreeDrawerOpen, setWorktreeDrawerOpen] = createSignal(false);
  const [worktrees, setWorktrees] = createSignal<ReadonlyArray<WorktreeItem>>([]);
  const [selectedWtIdx, setSelectedWtIdx] = createSignal(0);
  const [newBranchOpen, setNewBranchOpen] = createSignal<"none" | "branch" | "worktree">("none");
  const [newBranchName, setNewBranchName] = createSignal("");
  const [refreshTick, setRefreshTick] = createSignal(0);
  const [hunkIdx, setHunkIdx] = createSignal(0);
  let diffScrollRef: ScrollBoxRenderable | undefined;
  let diffRef: DiffRenderable | undefined;

  useSurfaceKeyContext("diff", () => ({
    active: isFocused(),
    diffFocus: isFocused(),
    editableFocus: isFocused() && (commitOpen() || commentOpen() || newBranchOpen() !== "none"),
  }));

  const thread = () => ui.activeThreadShell();
  const envId = () => thread()?.environmentId ?? ui.primaryEnvId();
  const cwd = createMemo(
    () =>
      thread()?.thread.worktreePath ??
      ui.activeProject()?.project.workspaceRoot ??
      null,
  );
  const repoRoot = createMemo(
    () => ui.activeProject()?.project.workspaceRoot ?? cwd(),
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

  const fullThreadDiffTurnCount = createMemo(() =>
    resolveFullThreadDiffTurnCount(ui.appState.diffScope(), checkpoints()),
  );

  const fullThreadDiffRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const latestTurn = fullThreadDiffTurnCount();
      const t = thread();
      if (!t || latestTurn === null) return null;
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

  // Refresh worktree list whenever drawer opens or refresh tick fires
  createEffect(() => {
    void refreshTick();
    if (!worktreeDrawerOpen()) return;
    const root = repoRoot();
    if (!root) {
      setWorktrees([]);
      return;
    }
    setWorktrees(listGitWorktrees(root));
  });

  // Read local git diff for "branch" or "unstaged" scopes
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

  const files = createMemo(() => parseUnifiedPatch(rawDiff()));

  createEffect(() => {
    const len = files().length;
    if (len > 0 && selectedFileIdx() >= len) {
      setSelectedFileIdx(len - 1);
    }
  });

  const activeFile = () => files()[selectedFileIdx()] ?? null;
  const activeFileHunkCount = createMemo(() => {
    const f = activeFile();
    if (!f) return 0;
    return f.lines.filter((l) => l.kind === "hunk").length;
  });

  createEffect(() => {
    const f = activeFile();
    if (isFocused() && f?.path) {
      ui.appState.setSurfaceReferenceHint("diff", {
        surface: "diff",
        filePath: f.path,
        citeText: f.path,
      });
    } else {
      ui.appState.setSurfaceReferenceHint("diff", null);
    }
  });
  onCleanup(() => {
    ui.appState.setSurfaceReferenceHint("diff", null);
  });

  createEffect(() => {
    void activeFile()?.path;
    setHunkIdx(0);
    diffScrollRef?.scrollTo(0);
  });

  // Clamp hunkIdx whenever hunk count shrinks (e.g. switching scope or staging)
  createEffect(() => {
    const count = activeFileHunkCount();
    if (count === 0) {
      setHunkIdx(0);
    } else if (hunkIdx() >= count) {
      setHunkIdx(count - 1);
    }
  });

  const jumpHunk = (delta: 1 | -1) => {
    const count = activeFileHunkCount();
    if (count === 0) return;
    const next = Math.max(0, Math.min(count - 1, hunkIdx() + delta));
    setHunkIdx(next);
    const offsets = diffRef?.getHunkRowOffsets() ?? [];
    if (next < offsets.length) {
      // Account for 1-row top padding + 2-row file header above `<diff>` when scrolling past hunk 0
      const headerOffset = next === 0 ? 0 : 3;
      diffScrollRef?.scrollTo(Math.max(0, offsets[next]! + headerOffset));
    } else {
      diffScrollRef?.scrollTo(0);
    }
  };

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
      ui.appState.pushToast(
        `git failed: ${proc.stderr.toString("utf8").trim().slice(0, 80)}`,
        "error",
      );
    }
  };

  const submitNewBranchOrWorktree = async () => {
    const mode = newBranchOpen();
    const name = newBranchName().trim();
    const e = envId();
    const dir = repoRoot();
    setNewBranchOpen("none");
    setNewBranchName("");
    if (!e || !dir || !name) return;

    try {
      const refName = GitRefName.make(name);
      if (mode === "branch") {
        const res = await runAtomCommand(ui.runtime.registry, ui.runtime.atoms.vcs.createRef, {
          environmentId: e,
          input: { cwd: dir, refName, switchRef: true },
        });
        if (res._tag === "Success") {
          ui.appState.pushToast(`Created & switched to branch ${name}`, "success");
          setRefreshTick((t) => t + 1);
        } else {
          ui.appState.pushToast(`Could not create branch ${name}`, "error");
        }
      } else if (mode === "worktree") {
        const baseRef = GitRefName.make(thread()?.thread.branch ?? ui.appState.baseBranch() ?? "main");
        const res = await runAtomCommand(
          ui.runtime.registry,
          ui.runtime.atoms.vcs.createWorktree,
          {
            environmentId: e,
            input: { cwd: dir, refName: baseRef, newRefName: refName, path: null },
          },
        );
        if (res._tag === "Success") {
          ui.appState.pushToast(`Created worktree for ${name}`, "success");
          setRefreshTick((t) => t + 1);
        } else {
          ui.appState.pushToast(`Could not create worktree ${name}`, "error");
        }
      }
    } catch (err) {
      ui.appState.pushToast(
        `Invalid branch name: ${err instanceof Error ? err.message : String(err)}`,
        "error",
      );
    }
  };

  const confirmRemoveWorktree = (wt: WorktreeItem) => {
    const e = envId();
    const root = repoRoot();
    if (!e || !root || wt.isMain) {
      ui.appState.pushToast("Cannot remove the primary repository worktree", "warning");
      return;
    }
    ui.appState.setOverlay({
      kind: "confirm",
      title: "Remove Git Worktree",
      message: `Remove worktree "${wt.branch}" at ${wt.path}?`,
      confirmLabel: "Remove Worktree",
      onConfirm: () => {
        void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.vcs.removeWorktree, {
          environmentId: e,
          input: { cwd: root, path: wt.path },
        }).then((res) => {
          if (res._tag === "Success") {
            ui.appState.pushToast(`Removed worktree ${wt.branch}`, "success");
            setRefreshTick((t) => t + 1);
          } else {
            ui.appState.pushToast("Worktree removal failed (may have uncommitted changes)", "error");
          }
        });
      },
    });
  };

  useKeyboard((key) => {
    if (key.defaultPrevented || ui.pendingChords().length > 0) return;
    if (!isFocused() || ui.appState.overlay().kind !== "none") return;

    if (newBranchOpen() !== "none") {
      if (key.name === "escape") {
        key.preventDefault();
        setNewBranchOpen("none");
      } else if (key.name === "return") {
        key.preventDefault();
        void submitNewBranchOrWorktree();
      }
      return;
    }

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

    if (worktreeDrawerOpen()) {
      const list = worktrees();
      if (key.name === "escape" || key.name === "b") {
        key.preventDefault();
        setWorktreeDrawerOpen(false);
      } else if (key.name === "down" || key.name === "j") {
        if (list.length > 0) setSelectedWtIdx((i) => Math.min(list.length - 1, i + 1));
      } else if (key.name === "up" || key.name === "k") {
        setSelectedWtIdx((i) => Math.max(0, i - 1));
      } else if (key.name === "n") {
        key.preventDefault();
        setNewBranchOpen("branch");
      } else if (key.name === "w" && key.shift) {
        key.preventDefault();
        setNewBranchOpen("worktree");
      } else if (key.name === "d" && key.shift && list[selectedWtIdx()]) {
        key.preventDefault();
        confirmRemoveWorktree(list[selectedWtIdx()]!);
      }
      return;
    }

    // Never intercept global Ctrl/Alt/Meta/Super chords on plain-key DiffSurface bindings
    if (key.ctrl || key.option || key.meta || key.super) return;

    if (key.name === "down" || key.name === "j") {
      key.preventDefault();
      if (files().length > 0) setSelectedFileIdx((i) => Math.min(files().length - 1, i + 1));
    } else if (key.name === "up" || key.name === "k") {
      key.preventDefault();
      setSelectedFileIdx((i) => Math.max(0, i - 1));
    } else if (key.name === "b") {
      key.preventDefault();
      setWorktreeDrawerOpen((v) => !v);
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
    } else if (key.name === "]") {
      key.preventDefault();
      jumpHunk(1);
    } else if (key.name === "[") {
      key.preventDefault();
      jumpHunk(-1);
    } else if (key.name === "a" && activeFile()) {
      key.preventDefault();
      const f = activeFile()!;
      const targets = f.oldPath && f.oldPath !== f.path ? [f.oldPath, f.path] : [f.path];
      void runGitLocal(["add", "--", ...targets], `Staged ${f.path}`);
    } else if (key.name === "x" && activeFile()) {
      key.preventDefault();
      const f = activeFile()!;
      const targets = f.oldPath && f.oldPath !== f.path ? [f.oldPath, f.path] : [f.path];
      void runGitLocal(["reset", "HEAD", "--", ...targets], `Unstaged ${f.path}`);
    } else if (key.name === "s") {
      void runGitLocal(["add", "-A"], "Staged all changes");
    } else if (key.name === "u") {
      void runGitLocal(["reset"], "Unstaged all changes");
    } else if (key.name === "c" && activeFile()) {
      key.preventDefault();
      setCommentOpen(true);
    } else if (key.name === "e" && activeFile()) {
      key.preventDefault();
      const f = activeFile()!;
      const firstLine =
        f.lines.find((l) => l.kind === "added" || l.kind === "deleted")?.newLine ?? undefined;
      void ui.openFileInEditor(f.path, firstLine);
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
        subtitle={
          !layout().showHeaderSubtitle
            ? undefined
            : files().length > 0
              ? `${selectedFileIdx() + 1}/${files().length} · +${totals().add} -${totals().del}`
              : "clean"
        }
        active={isFocused()}
        right={
          <box flexDirection="row" gap={layout().compactHeaderTabs ? 1 : 2} flexShrink={0}>
            <TabStrip
              compact={layout().compactHeaderTabs}
              items={[
                { id: "branch" as const, label: paneWidth() < 34 ? "Br" : "Branch", keyHint: "1" },
                { id: "unstaged" as const, label: paneWidth() < 34 ? "Loc" : "Local", keyHint: "2" },
                { id: "latest" as const, label: paneWidth() < 34 ? "Trn" : "Turn", keyHint: "3" },
              ]}
              active={ui.appState.diffScope()}
              onSelect={(id) => ui.appState.setDiffScope(id)}
            />
            <Show when={layout().showLayoutToggleInHeader}>
              <QuietAction
                label={
                  !layout().allowSplitDiff
                    ? "uni"
                    : ui.appState.preferences().diffLayout === "unified"
                      ? "uni"
                      : "spl"
                }
                keyHint="v"
                onPress={() =>
                  ui.appState.updatePreferences({
                    diffLayout:
                      ui.appState.preferences().diffLayout === "unified" ? "split" : "unified",
                  })
                }
              />
            </Show>
          </box>
        }
      />

      {/* Git Actions Toolbar (quiet single-line rail, no `[Bracket]` pills) */}
      <box
        flexDirection="row"
        justifyContent="space-between"
        gap={1}
        height={1}
        flexShrink={0}
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={c().surfaceRaised}
        overflow="hidden"
      >
        <box flexDirection="row" gap={layout().toolbarGap} flexShrink={1} overflow="hidden">
          <Show when={layout().showBranchLabel}>
            <text
              fg={worktreeDrawerOpen() ? c().accent : c().textMuted}
              flexShrink={0}
              wrapMode="none"
              onMouseDown={() => setWorktreeDrawerOpen((v) => !v)}
            >
              {truncateText(
                `${ui.icons().branch} ${thread()?.thread.branch ?? (vcsStatusRes()._tag === "Success" ? (vcsStatusRes() as { readonly value: { readonly branchChanges?: { readonly baseRef: string | null } } }).value.branchChanges?.baseRef ?? "working" : "working")}`,
                layout().branchMaxChars,
              )}
            </text>
          </Show>
          <QuietAction
            keyHint="b"
            label={layout().worktreesLabel}
            color={worktreeDrawerOpen() ? c().accent : c().textMuted}
            onPress={() => setWorktreeDrawerOpen((v) => !v)}
          />
          <Show when={layout().showStage}>
            <QuietAction
              keyHint="s"
              label="Stage"
              color={c().accent}
              onPress={() => void runGitLocal(["add", "-A"], "Staged all")}
            />
          </Show>
          <Show when={layout().showUnstage}>
            <QuietAction
              keyHint="u"
              label="Unstage"
              onPress={() => void runGitLocal(["reset"], "Unstaged all")}
            />
          </Show>
          <Show when={layout().showCommit}>
            <QuietAction
              keyHint="m"
              label="Commit"
              color={c().accent}
              onPress={() => setCommitOpen(true)}
            />
          </Show>
          <Show when={layout().showPush}>
            <QuietAction
              keyHint="p"
              label="Push"
              color={c().accent}
              onPress={() => void runGitLocal(["push"], "Pushed")}
            />
          </Show>
        </box>
        <QuietAction
          keyHint="r"
          label={layout().refreshLabel}
          onPress={() => setRefreshTick((t) => t + 1)}
        />
      </box>

      {/* New Branch / Worktree Prompt */}
      <Show when={newBranchOpen() !== "none"}>
        <box
          flexDirection="row"
          gap={1}
          flexShrink={0}
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={c().surfaceOverlay}
        >
          <text fg={c().accent} flexShrink={0}>
            {newBranchOpen() === "worktree" ? "New Worktree Branch:" : "New Branch:"}
          </text>
          <TextInput
            focused={true}
            value={newBranchName()}
            onInput={(v) => setNewBranchName(v)}
            placeholder="feat/my-feature (Enter to create, Esc to cancel)"
            width="100%"
            backgroundColor={c().surface}
          />
        </box>
      </Show>

      {/* Worktree & Branch Manager Drawer */}
      <Show when={worktreeDrawerOpen()}>
        <box
          flexDirection="column"
          flexShrink={0}
          paddingLeft={1}
          paddingRight={1}
          paddingBottom={1}
          backgroundColor={c().surfaceRaised}
          border={["bottom"]}
          borderColor={c().accent}
          overflow="hidden"
        >
          <Show
            when={wtLayout().stackHeaderActions}
            fallback={
              <box flexDirection="row" justifyContent="space-between" gap={1} overflow="hidden">
                <text fg={c().accent} flexShrink={0} wrapMode="none">
                  <strong>{`Git Worktrees (${worktrees().length})`}</strong>
                </text>
                <box flexDirection="row" gap={2} flexShrink={0}>
                  <QuietAction keyHint="n" label="New Branch" color={c().accent} onPress={() => setNewBranchOpen("branch")} />
                  <QuietAction keyHint="W" label="+ Worktree" color={ui.theme().semantic.success} onPress={() => setNewBranchOpen("worktree")} />
                  <QuietAction
                    keyHint="D"
                    label="Remove"
                    color={c().error}
                    onPress={() => {
                      const wt = worktrees()[selectedWtIdx()];
                      if (wt) confirmRemoveWorktree(wt);
                    }}
                  />
                  <QuietAction label="Esc" onPress={() => setWorktreeDrawerOpen(false)} />
                </box>
              </box>
            }
          >
            <box flexDirection="column" width="100%">
              <box flexDirection="row" justifyContent="space-between" gap={1} overflow="hidden">
                <text fg={c().accent} flexShrink={0} wrapMode="none">
                  <strong>{`Git Worktrees (${worktrees().length})`}</strong>
                </text>
                <QuietAction label="Esc" onPress={() => setWorktreeDrawerOpen(false)} />
              </box>
              <box flexDirection="row" columnGap={wtLayout().compactActionLabels ? 1 : 2} rowGap={0} flexWrap="wrap">
                <QuietAction
                  keyHint="n"
                  label={wtLayout().compactActionLabels ? "Branch" : "New Branch"}
                  color={c().accent}
                  onPress={() => setNewBranchOpen("branch")}
                />
                <QuietAction
                  keyHint="W"
                  label={wtLayout().compactActionLabels ? "+WT" : "+ Worktree"}
                  color={ui.theme().semantic.success}
                  onPress={() => setNewBranchOpen("worktree")}
                />
                <QuietAction
                  keyHint="D"
                  label={wtLayout().compactActionLabels ? "Del" : "Remove"}
                  color={c().error}
                  onPress={() => {
                    const wt = worktrees()[selectedWtIdx()];
                    if (wt) confirmRemoveWorktree(wt);
                  }}
                />
              </box>
            </box>
          </Show>
          <For each={worktrees()}>
            {(wt, idx) => (
              <Show
                when={wtLayout().twoLineRows}
                fallback={
                  <box
                    flexDirection="row"
                    justifyContent="space-between"
                    gap={1}
                    overflow="hidden"
                    backgroundColor={selectedWtIdx() === idx() ? c().sidebarRowActive : undefined}
                    onMouseDown={() => setSelectedWtIdx(idx())}
                  >
                    <text fg={wt.isMain ? c().text : c().accent} flexShrink={1} wrapMode="none">
                      {truncateText(
                        `${selectedWtIdx() === idx() ? `${ui.icons().cursor} ` : "  "}${wt.isMain ? ui.icons().localCheckout : ui.icons().worktree} ${wt.branch}${wt.isMain ? " (main)" : ""}`,
                        wtLayout().branchMaxChars,
                      )}
                    </text>
                    <text fg={c().textMuted} flexShrink={0} wrapMode="none">
                      {`${wt.head} · ${truncateText(wt.path, wtLayout().pathMaxChars)}`}
                    </text>
                  </box>
                }
              >
                <box
                  flexDirection="column"
                  width="100%"
                  overflow="hidden"
                  backgroundColor={selectedWtIdx() === idx() ? c().sidebarRowActive : undefined}
                  onMouseDown={() => setSelectedWtIdx(idx())}
                >
                  <box flexDirection="row" justifyContent="space-between" gap={1} overflow="hidden">
                    <text fg={wt.isMain ? c().text : c().accent} flexShrink={1} wrapMode="none">
                      {truncateText(
                        `${selectedWtIdx() === idx() ? `${ui.icons().cursor} ` : "  "}${wt.isMain ? ui.icons().localCheckout : ui.icons().worktree} ${wt.branch}${wt.isMain ? " (main)" : ""}`,
                        wtLayout().branchMaxChars,
                      )}
                    </text>
                    <text fg={c().textMuted} flexShrink={0} wrapMode="none">
                      {wt.head}
                    </text>
                  </box>
                  <text fg={c().textMuted} wrapMode="none">
                    {`    ${truncateText(wt.path, wtLayout().pathMaxChars)}`}
                  </text>
                </box>
              </Show>
            )}
          </For>
        </box>
      </Show>

      {/* Inline Commit Prompt */}
      <Show when={commitOpen()}>
        <box
          flexDirection="row"
          gap={1}
          flexShrink={0}
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={c().surfaceOverlay}
        >
          <text fg={c().accent} flexShrink={0}>
            Commit message:
          </text>
          <TextInput
            focused={true}
            value={commitMessage()}
            onInput={(v) => setCommitMessage(v)}
            placeholder="feat: … (Enter to commit, Esc to cancel)"
            width="100%"
            backgroundColor={c().surface}
          />
        </box>
      </Show>

      {/* Inline Review Comment Prompt */}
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
            {`Comment on ${activeFile()?.path ?? ""}:`}
          </text>
          <TextInput
            focused={true}
            value={commentText()}
            onInput={(v) => setCommentText(v)}
            placeholder="Add review feedback to composer… (Enter to attach)"
            width="100%"
            backgroundColor={c().surface}
          />
        </box>
      </Show>

      {/* Main Split: File Tree (diffnav / lazygit style) + Syntax-Highlighted Diff Viewer */}
      <box flexDirection={layout().treeMode === "stacked" ? "column" : "row"} flexGrow={1} width="100%">
        <box
          flexDirection="column"
          width={layout().treeMode === "stacked" ? "100%" : layout().treeWidth}
          height={
            layout().treeMode === "stacked"
              ? Math.min(Math.max(2, files().length), layout().stackedTreeMaxHeight)
              : "100%"
          }
          flexShrink={0}
          border={layout().treeMode === "stacked" ? ["bottom"] : ["right"]}
          borderColor={c().border}
          backgroundColor={c().sidebar}
        >
          <scrollbox
            flexGrow={1}
            width="100%"
            scrollX={false}
            horizontalScrollbarOptions={{ visible: false }}
          >
            <Show
              when={files().length > 0}
              fallback={
                <box padding={1}>
                  <text fg={c().textMuted}>
                    {diffLoading()
                      ? "Loading diff…"
                      : ui.appState.diffScope() === "latest" && fullThreadDiffTurnCount() === null
                        ? "No thread checkpoints yet."
                        : "Working tree clean."}
                  </text>
                </box>
              }
            >
              <For each={files()}>
                {(file, idx) => {
                  const active = () => selectedFileIdx() === idx();
                  const status = inferDiffFileStatus(
                    file.oldPath,
                    file.path,
                    file.lines.filter((l) => l.kind === "meta").map((l) => l.text),
                  );
                  const statusColor = () =>
                    status === "A"
                      ? ui.theme().semantic.success
                      : status === "D"
                        ? c().error
                        : status === "R"
                          ? ui.theme().semantic.indigo
                          : c().warning;
                  const treeWidth = () => layout().treeWidth;
                  const showPips = () => treeWidth() >= 32;
                  const nameBudget = () => Math.max(10, treeWidth() - (showPips() ? 14 : 11));
                  const splitPath = () => formatSplitPath(file.path, nameBudget(), truncateText);

                  return (
                    <box
                      flexDirection="row"
                      justifyContent="space-between"
                      width="100%"
                      height={1}
                      border={active() ? ["left"] : []}
                      borderColor={c().accent}
                      paddingLeft={active() ? 0 : 1}
                      paddingRight={1}
                      backgroundColor={active() ? c().sidebarRowActive : undefined}
                      onMouseDown={() => setSelectedFileIdx(idx())}
                    >
                      <box flexDirection="row" gap={0} flexShrink={1} overflow="hidden">
                        <text fg={statusColor()} flexShrink={0} wrapMode="none">
                          <strong>{`${status} `}</strong>
                        </text>
                        <Show when={ui.fileIcon(file.path).trim().length > 0}>
                          <text fg={active() ? c().accent : c().sidebarMutedForeground} flexShrink={0} wrapMode="none">
                            {`${ui.fileIcon(file.path)} `}
                          </text>
                        </Show>
                        <Show when={splitPath().dirText}>
                          <text fg={c().sidebarMutedForeground} wrapMode="none">
                            {splitPath().dirText}
                          </text>
                        </Show>
                        <text fg={active() ? c().text : c().sidebarForeground} wrapMode="none">
                          {active() ? <strong>{splitPath().baseText}</strong> : splitPath().baseText}
                        </text>
                      </box>
                      <box flexDirection="row" gap={1} flexShrink={0}>
                        <Show
                          when={showPips()}
                          fallback={
                            <box flexDirection="row" gap={0} flexShrink={0}>
                              <text fg={ui.theme().semantic.success} wrapMode="none">
                                {`+${file.insertions}`}
                              </text>
                              <text fg={c().error} wrapMode="none">
                                {` -${file.deletions}`}
                              </text>
                            </box>
                          }
                        >
                          <DiffStatPips
                            insertions={file.insertions}
                            deletions={file.deletions}
                            maxPips={5}
                          />
                        </Show>
                      </box>
                    </box>
                  );
                }}
              </For>
            </Show>
          </scrollbox>
        </box>

        <scrollbox
          ref={(el) => {
            diffScrollRef = el;
          }}
          flexGrow={1}
          height="100%"
          scrollX={false}
          horizontalScrollbarOptions={{ visible: false }}
          verticalScrollbarOptions={{ visible: true }}
        >
          <Show
            when={activeFile()}
            fallback={
              <box padding={2}>
                <text fg={c().textMuted}>No diff hunks for the selected scope.</text>
              </box>
            }
          >
            {(file) => (
              <box flexDirection="column" width="100%" padding={1} gap={0}>
                <box flexDirection="row" justifyContent="space-between" gap={1} width="100%" paddingBottom={1} overflow="hidden">
                  <box flexDirection="row" gap={1} flexShrink={1} overflow="hidden">
                    <text fg={c().text} wrapMode="none">
                      <strong>
                        {truncateText(
                          file().path,
                          Math.max(12, layout().diffAreaWidth - (layout().showDiffHeaderPips ? 26 : 16)),
                        )}
                      </strong>
                    </text>
                    <Show when={activeFileHunkCount() > 0 && layout().diffAreaWidth >= 42}>
                      <text fg={c().textMuted} flexShrink={0} wrapMode="none">
                        {`hunk ${Math.min(activeFileHunkCount(), hunkIdx() + 1)}/${activeFileHunkCount()}`}
                      </text>
                    </Show>
                  </box>
                  <box flexDirection="row" gap={1} flexShrink={0}>
                    <text fg={ui.theme().semantic.success} wrapMode="none">{`+${file().insertions}`}</text>
                    <text fg={c().error} wrapMode="none">{`-${file().deletions}`}</text>
                    <Show when={layout().showDiffHeaderPips}>
                      <DiffStatPips
                        insertions={file().insertions}
                        deletions={file().deletions}
                        maxPips={8}
                      />
                    </Show>
                  </box>
                </box>
                <diff
                  ref={(el: DiffRenderable) => {
                    diffRef = el;
                  }}
                  diff={file().rawPatch}
                  view={layout().allowSplitDiff ? ui.appState.preferences().diffLayout : "unified"}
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
          { key: "[/]", label: "Hunk" },
          { key: "a/x", label: "Stage/Unstage file" },
          { key: "e", label: "$EDITOR" },
          { key: "v", label: "Uni/Split" },
          { key: "c", label: "Comment" },
        ]}
      />

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
