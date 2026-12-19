import { pathToFiletype } from "@opentui/core";
import { useKeyboard } from "@opentui/solid";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";
import path from "node:path";
import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import { truncateText, useGlobalShortcuts, useT3Ui } from "../context.tsx";
import { KeyHintsBar, SurfaceHeader, ToastStack } from "../components/Primitives.tsx";

export function FilesSurface(props: { readonly focused?: boolean; readonly standalone?: boolean }) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;

  const [filter, setFilter] = createSignal("");
  const [filterFocused, setFilterFocused] = createSignal(false);
  const [cursorIdx, setCursorIdx] = createSignal(0);

  if (props.standalone) {
    useGlobalShortcuts({ inEditor: filterFocused });
  }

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
      const e = envId();
      const dir = cwd();
      const rel = activeFilePath();
      if (e && dir) {
        const editor = ui.activeServerConfig()?.availableEditors[0] ?? "zed";
        void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.shellCommands.openInEditor, {
          environmentId: e,
          input: { cwd: rel ? path.join(dir, rel) : dir, editor },
        });
        ui.appState.pushToast("Opened in editor", "info");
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
            <text
              fg={c().accent}
              onMouseDown={() => void ui.surfaceManager.openOverlay({ kind: "content-search" })}
            >
              [Search Contents]
            </text>
            <text fg={c().textMuted} onMouseDown={() => void ui.dispatchCommand("rightPanel.close")}>
              {`[${ui.icons().close}]`}
            </text>
          </box>
        }
      />

      <box flexDirection="row" flexGrow={1} width="100%">
        {/* Left File Tree */}
        <box
          flexDirection="column"
          width={30}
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
                return (
                  <box
                    width="100%"
                    height={1}
                    paddingLeft={1}
                    paddingRight={1}
                    backgroundColor={selected() ? c().sidebarRowActive : undefined}
                    onMouseDown={() => {
                      setCursorIdx(idx());
                      if (entry.kind === "file") ui.appState.setSelectedFilePath(entry.path);
                    }}
                  >
                    <text fg={entry.kind === "directory" ? c().accent : c().sidebarForeground}>
                      {`${ui.fileIcon(entry.path, entry.kind === "directory")} ${truncateText(entry.path, 25)}`}
                    </text>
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
