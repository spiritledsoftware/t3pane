import { pathToFiletype } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { AsyncResult } from "effect/reactivity";
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import { truncateText, useSurfaceKeyContext, useT3Ui } from "../context.tsx";
import {
  HighlightedText,
  KeyHintsBar,
  QuietAction,
  SurfaceHeader,
  ToastStack,
} from "../components/Primitives.tsx";
import { fuzzyMatch } from "../fuzzy.ts";
import { clampHighlightIndices, formatSplitPath } from "../visuals.ts";

export function FilesSurface(props: { readonly focused?: boolean; readonly standalone?: boolean }) {
  const ui = useT3Ui();
  const dims = useTerminalDimensions();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;

  const [filter, setFilter] = createSignal("");
  const [filterFocused, setFilterFocused] = createSignal(false);
  const [cursorIdx, setCursorIdx] = createSignal(0);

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

  createEffect(() => {
    const sel = ui.appState.selectedFilePath();
    if (!sel) {
      const firstFile = entries().find((e) => e.kind === "file");
      if (firstFile) ui.appState.setSelectedFilePath(firstFile.path);
    }
  });

  const activeFilePath = () => ui.appState.selectedFilePath();

  createEffect(() => {
    const rel = activeFilePath();
    if (isFocused() && rel) {
      ui.appState.setActiveReferenceHint({
        surface: "files",
        filePath: rel,
        citeText: rel,
      });
    } else if (ui.appState.activeReferenceHint()?.surface === "files") {
      ui.appState.setActiveReferenceHint(null);
    }
  });
  onCleanup(() => {
    if (ui.appState.activeReferenceHint()?.surface === "files") {
      ui.appState.setActiveReferenceHint(null);
    }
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

    const list = entries();
    if (key.name === "/") {
      key.preventDefault();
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
        ui.appState.setSelectedFilePath(item.path);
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

  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={c().canvas}>
      <SurfaceHeader
        title="Files"
        subtitle={activeFilePath() ? truncateText(activeFilePath()!, 48) : cwd() ?? ""}
        active={isFocused()}
        right={
          <box flexDirection="row" gap={2}>
            <QuietAction
              label="grep"
              keyHint="SPC /"
              color={c().accent}
              onPress={() => void ui.surfaceManager.openOverlay({ kind: "content-search" })}
            />
            <text fg={c().textMuted} onMouseDown={() => void ui.dispatchCommand("rightPanel.close")}>
              {ui.icons().close}
            </text>
          </box>
        }
      />

      <box flexDirection="row" flexGrow={1} width="100%">
        {/* Left File Tree (auto-narrows on small panes) */}
        <box
          flexDirection="column"
          width={dims().width < 76 ? 22 : 30}
          height="100%"
          border={["right"]}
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
                <text fg={filter() ? c().sidebarForeground : c().placeholder}>
                  {truncateText(filter() || "Filter files…", 24)}
                </text>
              }
            >
              <input
                focused={true}
                value={filter()}
                onInput={(v) => {
                  setFilter(v);
                  setCursorIdx(0);
                }}
                width="100%"
                textColor={c().text}
                backgroundColor={c().surfaceRaised}
              />
            </Show>
          </box>

          <scrollbox flexGrow={1} width="100%" scrollX={false} horizontalScrollbarOptions={{ visible: false }}>
            <For each={entries()}>
              {(entry, idx) => {
                const selected = () => cursorIdx() === idx() || activeFilePath() === entry.path;
                const treeW = () => (dims().width < 76 ? 22 : 30);
                const q = () => filter().trim();
                const maxChars = () => Math.max(10, treeW() - 5);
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

                return (
                  <box
                    flexDirection="row"
                    width="100%"
                    height={1}
                    border={selected() ? ["left"] : []}
                    borderColor={c().accent}
                    paddingLeft={selected() ? 0 : 1}
                    paddingRight={1}
                    backgroundColor={selected() ? c().sidebarRowActive : undefined}
                    onMouseDown={() => {
                      setCursorIdx(idx());
                      if (entry.kind === "file") ui.appState.setSelectedFilePath(entry.path);
                    }}
                  >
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
                          <text
                            fg={
                              entry.kind === "directory"
                                ? c().accent
                                : selected()
                                  ? c().text
                                  : c().sidebarForeground
                            }
                            wrapMode="none"
                          >
                            {selected() ? <strong>{splitPath().baseText}</strong> : splitPath().baseText}
                          </text>
                        </box>
                      }
                    >
                      {(match) => (
                        <HighlightedText
                          text={match().display}
                          indices={match().indices}
                          fg={
                            entry.kind === "directory"
                              ? c().accent
                              : selected()
                                ? c().text
                                : c().sidebarForeground
                          }
                          matchFg={
                            entry.kind === "directory" ? ui.theme().semantic.info : c().accent
                          }
                          bold={selected()}
                        />
                      )}
                    </Show>
                  </box>
                );
              }}
            </For>
          </scrollbox>
        </box>

        {/* Right Syntax-Highlighted Code Preview */}
        <scrollbox flexGrow={1} height="100%" scrollX={false} horizontalScrollbarOptions={{ visible: false }} verticalScrollbarOptions={{ visible: true }}>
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
      </box>

      <KeyHintsBar
        hints={[
          { key: "/", label: "Filter" },
          { key: "Enter", label: "Open" },
          { key: "a", label: "Attach @file" },
          { key: "e", label: "Open Editor" },
          { key: "Alt+Shift+F", label: "Grep" },
        ]}
      />

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
