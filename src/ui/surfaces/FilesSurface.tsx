import { pathToFiletype, type ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard } from "@opentui/solid";
import { AsyncResult } from "effect/reactivity";
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import { clampSelectionIndex } from "../../state/secondarySurfaces.ts";
import {
  deriveFileRowVisualState,
  resolveSelectedFilePathForCwd,
} from "../../state/workspaceSurfaces.ts";
import { truncateText, useSurfaceKeyContext, useT3Ui } from "../context.tsx";
import {
  HighlightedText,
  KeyHintsBar,
  QuietAction,
  SurfaceHeader,
  TextInput,
  ToastStack,
} from "../components/Primitives.tsx";
import { fuzzyMatch } from "../fuzzy.ts";
import { computeFilesPaneLayout } from "../paneLayout.ts";
import { usePaneWidth } from "../paneWidth.tsx";
import { clampHighlightIndices, formatSplitPath } from "../visuals.ts";

export function FilesSurface(props: { readonly focused?: boolean; readonly standalone?: boolean }) {
  const ui = useT3Ui();
  const paneWidth = usePaneWidth();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;
  const layout = createMemo(() => computeFilesPaneLayout(paneWidth()));

  const [filter, setFilter] = createSignal("");
  const [filterFocused, setFilterFocused] = createSignal(false);
  const [cursorIdx, setCursorIdx] = createSignal(0);
  const [narrowView, setNarrowView] = createSignal<"list" | "preview">("list");
  let previewScrollRef: ScrollBoxRenderable | undefined;

  useSurfaceKeyContext("files", () => ({
    active: isFocused(),
    filesFocus: isFocused(),
    editableFocus: isFocused() && filterFocused(),
  }));

  const envId = () => ui.activeThreadShell()?.environmentId ?? ui.primaryEnvId();
  const cwd = createMemo(
    () =>
      ui.activeThreadShell()?.thread.worktreePath ??
      ui.activeProject()?.project.workspaceRoot ??
      null,
  );

  const entriesRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const e = envId();
      const dir = cwd();
      if (!e || !dir) return null;
      return ui.runtime.atoms.projects.searchEntries({
        environmentId: e,
        input: { cwd: dir, query: filter().trim(), limit: 120 },
      });
    },
    AsyncResult.initial(),
  );

  const entries = createMemo(() => {
    const res = entriesRes();
    return res._tag === "Success" ? res.value.entries : [];
  });

  // Reset cursor when cwd changes across threads/projects/worktrees; stale selection clearing is handled via cwd-scoped state
  createEffect(
    on(
      cwd,
      () => {
        setCursorIdx(0);
      },
      { defer: true },
    ),
  );

  createEffect(() => {
    const count = entries().length;
    setCursorIdx((i) => clampSelectionIndex(i, count));
  });

  const activeFilePath = () =>
    resolveSelectedFilePathForCwd(
      ui.appState.selectedFilePath(),
      ui.appState.selectedFileCwd(),
      cwd(),
    );

  createEffect(() => {
    const dir = cwd();
    const rawSel = ui.appState.selectedFilePath();
    const sel = activeFilePath();
    if (rawSel !== null && sel === null) {
      ui.appState.setSelectedFilePath(null);
    }
    if (!sel) {
      const firstFile = entries().find((e) => e.kind === "file");
      if (firstFile && dir) ui.appState.setSelectedFilePath(firstFile.path, dir);
    }
  });

  createEffect(() => {
    const rel = activeFilePath();
    if (isFocused() && rel) {
      ui.appState.setSurfaceReferenceHint("files", {
        surface: "files",
        filePath: rel,
        citeText: rel,
      });
    } else {
      ui.appState.setSurfaceReferenceHint("files", null);
    }
  });
  onCleanup(() => {
    ui.appState.setSurfaceReferenceHint("files", null);
  });

  const fileContentRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const e = envId();
      const dir = cwd();
      const rel = activeFilePath();
      if (!e || !dir || !rel) return null;
      return ui.runtime.atoms.projects.readFile({
        environmentId: e,
        input: { cwd: dir, relativePath: rel },
      });
    },
    AsyncResult.initial(),
  );

  const fileContent = createMemo(() => {
    const res = fileContentRes();
    if (res._tag !== "Success") return null;
    return res.value;
  });

  const filetype = createMemo(() => {
    const rel = activeFilePath();
    if (!rel) return undefined;
    return pathToFiletype(rel) ?? undefined;
  });

  useKeyboard((key) => {
    if (key.defaultPrevented || ui.pendingChords().length > 0) return;
    if (!isFocused() || ui.appState.overlay().kind !== "none") return;

    if (filterFocused()) {
      if (key.name === "escape" || key.name === "return") {
        key.preventDefault();
        setFilterFocused(false);
      }
      return;
    }

    const noModifiers = !key.ctrl && !key.option && !key.meta && !key.super;
    if (!noModifiers) return;

    if (layout().singleColumn) {
      if (key.name === "tab") {
        key.preventDefault();
        setNarrowView((v) => (v === "list" ? "preview" : "list"));
        return;
      }
      if (narrowView() === "preview") {
        if (key.name === "escape" || key.name === "backspace" || key.name === "h") {
          key.preventDefault();
          setNarrowView("list");
          return;
        }
        if (key.name === "down" || key.name === "j") {
          key.preventDefault();
          previewScrollRef?.scrollBy(1);
          return;
        }
        if (key.name === "up" || key.name === "k") {
          key.preventDefault();
          previewScrollRef?.scrollBy(-1);
          return;
        }
        if (key.name === "pagedown") {
          key.preventDefault();
          previewScrollRef?.scrollBy(12);
          return;
        }
        if (key.name === "pageup") {
          key.preventDefault();
          previewScrollRef?.scrollBy(-12);
          return;
        }
        if (key.name === "return") {
          key.preventDefault();
          return;
        }
      }
    }

    const list = entries();
    if (key.name === "/") {
      key.preventDefault();
      if (layout().singleColumn) setNarrowView("list");
      setFilterFocused(true);
    } else if (key.name === "down" || key.name === "j") {
      key.preventDefault();
      if (list.length > 0) setCursorIdx((i) => Math.min(list.length - 1, i + 1));
    } else if (key.name === "up" || key.name === "k") {
      key.preventDefault();
      setCursorIdx((i) => Math.max(0, i - 1));
    } else if (key.name === "return") {
      const item = list[cursorIdx()];
      if (item && item.kind === "file") {
        ui.appState.setSelectedFilePath(item.path, cwd());
        if (layout().singleColumn) setNarrowView("preview");
      }
    } else if (key.name === "a") {
      const rel = activeFilePath();
      if (rel) {
        ui.appState.setComposerAttachments((prev) => (prev.includes(rel) ? prev : [...prev, rel]));
        ui.appState.pushToast(`Attached @${rel} to composer`, "success");
      }
    } else if (key.name === "e") {
      const rel = activeFilePath();
      if (rel) {
        key.preventDefault();
        void ui.openFileInEditor(rel);
      }
    }
  });

  const showTree = () => !layout().singleColumn || narrowView() === "list";
  const showPreview = () => !layout().singleColumn || narrowView() === "preview";

  const formatHeaderSubtitle = () => {
    const budget = layout().headerSubtitleMaxChars;
    if (budget <= 0) return undefined;
    const raw = activeFilePath() ?? cwd() ?? "";
    if (!raw) return undefined;
    if (raw.length <= budget) return raw;
    const split = formatSplitPath(raw, budget, truncateText);
    return `${split.dirText}${split.baseText}`;
  };

  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={c().canvas}>
      <SurfaceHeader
        title="Files"
        subtitle={formatHeaderSubtitle()}
        active={isFocused()}
        right={
          <box flexDirection="row" gap={1} flexShrink={0}>
            <Show when={layout().singleColumn}>
              <QuietAction
                keyHint="Tab"
                label={narrowView() === "preview" ? "Files" : "Preview"}
                color={c().accent}
                onPress={() => setNarrowView((v) => (v === "list" ? "preview" : "list"))}
              />
            </Show>
            <Show when={layout().showGrepAction}>
              <QuietAction
                label="grep"
                keyHint="SPC /"
                color={c().accent}
                onPress={() => void ui.surfaceManager.openOverlay({ kind: "content-search" })}
              />
            </Show>
            <text fg={c().textMuted} onMouseDown={() => void ui.dispatchCommand("rightPanel.close")}>
              {ui.icons().close}
            </text>
          </box>
        }
      />

      <box flexDirection="row" flexGrow={1} width="100%">
        {/* Left File Tree (degrades to full-width list view on narrow panes) */}
        <Show when={showTree()}>
          <box
            flexDirection="column"
            width={layout().singleColumn ? "100%" : layout().treeWidth}
            flexGrow={layout().singleColumn ? 1 : 0}
            flexShrink={0}
            height="100%"
            border={layout().singleColumn ? [] : ["right"]}
            borderColor={c().border}
            backgroundColor={c().sidebar}
          >
            <box
              flexDirection="row"
              height={1}
              paddingLeft={1}
              paddingRight={1}
              backgroundColor={filterFocused() ? c().surfaceRaised : c().sidebarControlSurface}
              onMouseDown={() => setFilterFocused(true)}
            >
              <text fg={c().sidebarMutedForeground}>{`${ui.icons().search} `}</text>
              <Show
                when={filterFocused()}
                fallback={
                  <text fg={filter() ? c().sidebarForeground : c().placeholder} wrapMode="none">
                    {truncateText(filter() || "Filter files…", Math.max(12, layout().listNameMaxChars))}
                  </text>
                }
              >
                <TextInput
                  focused={true}
                  value={filter()}
                  onInput={(v) => {
                    setFilter(v);
                    setCursorIdx(0);
                  }}
                  width="100%"
                />
              </Show>
            </box>

            <scrollbox flexGrow={1} width="100%" scrollX={false} horizontalScrollbarOptions={{ visible: false }}>
              <For each={entries()}>
                {(entry, idx) => {
                  const rowVisual = createMemo(() =>
                    deriveFileRowVisualState(
                      cursorIdx() === idx(),
                      activeFilePath() === entry.path,
                      entry.kind === "directory",
                    ),
                  );
                  const q = () => filter().trim();
                  const maxChars = () => layout().listNameMaxChars;
                  const splitPath = () => formatSplitPath(entry.path, maxChars(), truncateText);
                  const filteredMatch = createMemo(() => {
                    const query = q();
                    if (!query) return null;
                    const max = maxChars();
                    // Keep trailing basename visible for long paths when filtering
                    const display =
                      entry.path.length > max
                        ? `…${entry.path.slice(-(max - 1))}`
                        : entry.path;
                    const fm = fuzzyMatch(query, display);
                    if (!fm) return { display, indices: [] as number[] };
                    const indices =
                      entry.path.length > max
                        ? fm.indices.filter((i) => i > 0)
                        : clampHighlightIndices(fm.indices, display.length, max);
                    return { display, indices };
                  });

                  const rowBg = () => {
                    const role = rowVisual().backgroundRole;
                    return role ? c()[role] : undefined;
                  };

                  const labelFg = () => c()[rowVisual().labelFgRole];

                  return (
                    <box
                      flexDirection="row"
                      width="100%"
                      height={1}
                      border={rowVisual().showActiveRail ? ["left"] : []}
                      borderColor={c().accent}
                      paddingLeft={rowVisual().showActiveRail ? 0 : 1}
                      paddingRight={1}
                      backgroundColor={rowBg()}
                      onMouseDown={() => {
                        setCursorIdx(idx());
                        if (entry.kind === "file") {
                          ui.appState.setSelectedFilePath(entry.path, cwd());
                          if (layout().singleColumn) setNarrowView("preview");
                        }
                      }}
                    >
                      <text
                        fg={rowVisual().showCursorGlyph ? c().accent : c().sidebarMutedForeground}
                        flexShrink={0}
                        wrapMode="none"
                      >
                        {rowVisual().showCursorGlyph ? `${ui.icons().cursor}` : " "}
                      </text>
                      <text fg={entry.kind === "directory" ? c().accent : c().sidebarMutedForeground} flexShrink={0} wrapMode="none">
                        {`${ui.fileIcon(entry.path, entry.kind === "directory")} `}
                      </text>
                      <Show
                        when={filteredMatch()}
                        fallback={
                          <box flexDirection="row" gap={0} flexShrink={1} overflow="hidden">
                            <Show when={splitPath().dirText}>
                              <text fg={c().sidebarMutedForeground} flexShrink={0} wrapMode="none">
                                {splitPath().dirText}
                              </text>
                            </Show>
                            <text fg={labelFg()} wrapMode="none">
                              {rowVisual().bold ? <strong>{splitPath().baseText}</strong> : splitPath().baseText}
                            </text>
                          </box>
                        }
                      >
                        {(match) => (
                          <HighlightedText
                            text={match().display}
                            indices={match().indices}
                            fg={labelFg()}
                            matchFg={
                              entry.kind === "directory" ? ui.theme().semantic.info : c().accent
                            }
                            bold={rowVisual().bold}
                          />
                        )}
                      </Show>
                    </box>
                  );
                }}
              </For>
            </scrollbox>
          </box>
        </Show>

        {/* Right Syntax-Highlighted Code Preview (full width in narrow preview mode) */}
        <Show when={showPreview()}>
          <scrollbox
            ref={(el) => {
              previewScrollRef = el;
            }}
            flexGrow={1}
            height="100%"
            scrollX={false}
            horizontalScrollbarOptions={{ visible: false }}
            verticalScrollbarOptions={{ visible: true }}
          >
            <Show
              when={fileContent()}
              fallback={
                <box padding={2}>
                  <text fg={c().textMuted}>
                    {activeFilePath() ? "Loading file…" : "Select a file from the left tree."}
                  </text>
                </box>
              }
            >
              {(doc) => (
                <box flexDirection="column" width="100%" padding={1}>
                  <Show
                    when={typeof doc().contents === "string"}
                    fallback={<text fg={c().textMuted}>Binary or non-text file preview unavailable.</text>}
                  >
                    <code
                      content={doc().contents}
                      filetype={filetype()}
                      syntaxStyle={ui.syntaxStyle()}
                    />
                  </Show>
                </box>
              )}
            </Show>
          </scrollbox>
        </Show>
      </box>

      <KeyHintsBar
        hints={
          layout().singleColumn
            ? [
                { key: "Tab", label: narrowView() === "preview" ? "Files" : "Preview" },
                { key: "/", label: "Filter" },
                { key: "Enter", label: "Open" },
                { key: "a", label: "Attach" },
                { key: "e", label: "Editor" },
              ]
            : [
                { key: "/", label: "Filter" },
                { key: "Enter", label: "Open" },
                { key: "a", label: "Attach @file" },
                { key: "e", label: "Open Editor" },
                { key: "Alt+Shift+F", label: "Grep" },
              ]
        }
      />

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
