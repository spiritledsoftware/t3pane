import { useKeyboard } from "@opentui/solid";
import { AsyncResult } from "effect/reactivity";
import fs from "node:fs";
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import { truncateText, useSurfaceKeyContext, useT3Ui } from "../context.tsx";
import { KeyHintsBar, QuietAction, RailBlock, SurfaceHeader, ToastStack } from "../components/Primitives.tsx";

/**
 * Preview & Media surface:
 * - Lists active browser preview sessions & discovered dev servers from the T3 Code server.
 * - Opens URLs in system browser with one keystroke (`o`).
 * - Renders viewed images/screenshots inline via OpenTUI `<image>` (Kitty graphics where supported, graceful fallback otherwise).
 */
export function PreviewSurface(props: { readonly focused?: boolean; readonly standalone?: boolean }) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;

  const [selectedUrlIdx, setSelectedUrlIdx] = createSignal(0);
  const [selectedImagePath, setSelectedImagePath] = createSignal<string | null>(null);
  const [filterText, setFilterText] = createSignal("");
  const [filterFocused, setFilterFocused] = createSignal(false);
  const [urlPromptText, setUrlPromptText] = createSignal("");
  const [urlPromptOpen, setUrlPromptOpen] = createSignal(false);
  const [refreshTick, setRefreshTick] = createSignal(0);

  useSurfaceKeyContext("preview", () => ({
    active: isFocused(),
    previewFocus: isFocused(),
    editableFocus: isFocused() && (filterFocused() || urlPromptOpen()),
  }));

  const thread = () => ui.activeThreadShell();

  const previewListRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      void refreshTick();
      const t = thread();
      if (!t) return null;
      return ui.runtime.atoms.preview.list({
        environmentId: t.environmentId,
        input: { threadId: t.thread.id },
      });
    },
    AsyncResult.initial(),
  );

  const navInfo = (nav: { readonly _tag: string; readonly url?: string; readonly title?: string }) => {
    if (nav._tag === "Loading" || nav._tag === "Success") {
      return { url: nav.url ?? "", title: nav.title ?? "" };
    }
    return { url: "", title: "" };
  };

  const sessions = createMemo(() => {
    const r = previewListRes();
    const raw = r._tag === "Success" ? r.value.sessions : [];
    const q = filterText().trim().toLowerCase();
    if (!q) return raw;
    return raw.filter((sess) => {
      const info = navInfo(sess.navStatus);
      return `${info.title} ${info.url} ${sess.tabId}`.toLowerCase().includes(q);
    });
  });

  createEffect(() => {
    const len = sessions().length;
    if (len === 0) setSelectedUrlIdx(0);
    else if (selectedUrlIdx() >= len) setSelectedUrlIdx(len - 1);
  });

  createEffect(() => {
    const sess = sessions()[selectedUrlIdx()];
    const info = sess ? navInfo(sess.navStatus) : null;
    if (isFocused() && info?.url) {
      ui.appState.setActiveReferenceHint({
        surface: "preview",
        url: info.url,
        citeText: info.url,
      });
    } else if (ui.appState.activeReferenceHint()?.surface === "preview") {
      ui.appState.setActiveReferenceHint(null);
    }
  });
  onCleanup(() => {
    if (ui.appState.activeReferenceHint()?.surface === "preview") {
      ui.appState.setActiveReferenceHint(null);
    }
  });

  let lastPreviewCommandSeq = 0;
  createEffect(() => {
    const cmd = ui.appState.previewCommand();
    if (!cmd || cmd.seq === lastPreviewCommandSeq) return;
    if (cmd.targetSurfaceId && cmd.targetSurfaceId !== ui.surface.id) return;
    lastPreviewCommandSeq = cmd.seq;
    if (cmd.kind === "refresh") {
      setRefreshTick((n) => n + 1);
      ui.appState.pushToast("Refreshed preview sessions", "info");
    } else if (cmd.kind === "focusUrl") {
      const sess = sessions()[selectedUrlIdx()];
      const info = sess ? navInfo(sess.navStatus) : null;
      setUrlPromptText(info?.url ?? "");
      setFilterFocused(false);
      setUrlPromptOpen(true);
    } else if (cmd.kind === "find") {
      setUrlPromptOpen(false);
      setFilterFocused(true);
    }
  });

  const visibleItems = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const t = thread();
      if (!t) return null;
      return ui.runtime.atoms.threadDetails.isolatedTimelineVisibleTurnItemsAtom({
        environmentId: t.environmentId,
        threadId: t.thread.id,
      });
    },
    [],
  );

  // Extract local image file paths viewed during the active thread for inline Kitty/halfblock rendering
  const viewedImages = createMemo<ReadonlyArray<string>>(() => {
    const paths = new Set<string>();
    for (const { item } of visibleItems()) {
      if (item.type === "dynamic_tool" && item.viewedImagePath && fs.existsSync(item.viewedImagePath)) {
        paths.add(item.viewedImagePath);
      }
    }
    return [...paths];
  });

  useKeyboard((key) => {
    if (key.defaultPrevented || ui.pendingChords().length > 0) return;
    if (!isFocused() || ui.appState.overlay().kind !== "none") return;
    if (urlPromptOpen()) {
      if (key.name === "escape") {
        key.preventDefault();
        setUrlPromptOpen(false);
      } else if (key.name === "return") {
        key.preventDefault();
        const rawUrl = urlPromptText().trim();
        setUrlPromptOpen(false);
        if (rawUrl) {
          const normalized = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
          try {
            const parsed = new URL(normalized);
            if (parsed.protocol === "http:" || parsed.protocol === "https:") {
              ui.openExternalUrl(parsed.toString());
            } else {
              ui.appState.pushToast("Only http:// and https:// URLs can be opened", "warning");
            }
          } catch {
            ui.appState.pushToast(`Invalid URL: ${rawUrl}`, "warning");
          }
        }
      }
      return;
    }
    if (filterFocused()) {
      if (key.name === "escape") {
        key.preventDefault();
        setFilterText("");
        setFilterFocused(false);
      } else if (key.name === "return") {
        key.preventDefault();
        setFilterFocused(false);
      }
      return;
    }
    const list = sessions();
    if (key.name === "down" || key.name === "j") {
      if (list.length > 0) setSelectedUrlIdx((i) => Math.min(list.length - 1, i + 1));
    } else if (key.name === "up" || key.name === "k") {
      setSelectedUrlIdx((i) => Math.max(0, i - 1));
    } else if (key.name === "o" || key.name === "return") {
      const sess = list[selectedUrlIdx()];
      const info = sess ? navInfo(sess.navStatus) : null;
      if (info?.url) ui.openExternalUrl(info.url);
    } else if (key.name === "/") {
      key.preventDefault();
      setFilterFocused(true);
    }
  });

  const activeImg = () => selectedImagePath() ?? viewedImages()[0] ?? null;

  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={c().canvas}>
      <SurfaceHeader
        title={`${ui.icons().preview} Preview & Media`}
        subtitle={`${sessions().length} preview(s) · ${viewedImages().length} image(s)`}
        active={isFocused()}
        right={
          <text fg={c().textMuted} onMouseDown={() => void ui.dispatchCommand("rightPanel.close")}>
            {ui.icons().close}
          </text>
        }
      />

      <Show when={urlPromptOpen()}>
        <box
          flexDirection="row"
          paddingLeft={1}
          paddingRight={1}
          border={["bottom"]}
          borderColor={c().accent}
          backgroundColor={c().surfaceRaised}
          gap={1}
        >
          <text fg={c().accent}>URL:</text>
          <input
            flexGrow={1}
            focused={urlPromptOpen()}
            value={urlPromptText()}
            placeholder="https://localhost:3000"
            textColor={c().text}
            focusedTextColor={c().text}
            backgroundColor={c().surfaceRaised}
            focusedBackgroundColor={c().surfaceRaised}
            placeholderColor={c().placeholder}
            onInput={(v: string) => setUrlPromptText(v)}
          />
        </box>
      </Show>

      <Show when={filterFocused() || filterText().length > 0}>
        <box
          flexDirection="row"
          paddingLeft={1}
          paddingRight={1}
          border={["bottom"]}
          borderColor={filterFocused() ? c().accent : c().border}
          backgroundColor={c().surfaceRaised}
          gap={1}
        >
          <text fg={c().accent}>/</text>
          <input
            flexGrow={1}
            focused={filterFocused()}
            value={filterText()}
            placeholder="Filter previews…"
            textColor={c().text}
            focusedTextColor={c().text}
            backgroundColor={c().surfaceRaised}
            focusedBackgroundColor={c().surfaceRaised}
            placeholderColor={c().placeholder}
            onInput={(v: string) => setFilterText(v)}
          />
        </box>
      </Show>

      <scrollbox flexGrow={1} width="100%" scrollX={false} horizontalScrollbarOptions={{ visible: false }} verticalScrollbarOptions={{ visible: true }}>
        <box flexDirection="column" padding={1} gap={1}>
          <text fg={c().text}>
            <strong>Active Browser Previews</strong>
          </text>
          <Show
            when={sessions().length > 0}
            fallback={
              <text fg={c().textMuted}>
                {filterText().trim()
                  ? `No preview sessions match "${filterText().trim()}". Press / then Esc to clear.`
                  : "No active browser preview sessions reported by the T3 Code server."}
              </text>
            }
          >
            <For each={sessions()}>
              {(sess, idx) => {
                const active = () => selectedUrlIdx() === idx();
                const info = () => navInfo(sess.navStatus);
                return (
                  <RailBlock
                    railColor={active() ? c().accent : c().border}
                    bg={active() ? c().sidebarRowActive : c().surfaceRaised}
                    onMouseDown={() => {
                      setSelectedUrlIdx(idx());
                      if (info().url) ui.openExternalUrl(info().url);
                    }}
                  >
                    <box flexDirection="row" justifyContent="space-between" width="100%">
                      <box flexDirection="column">
                        <text fg={c().text}>
                          <strong>{`${ui.icons().preview} ${truncateText(info().title || info().url || sess.tabId, 50)}`}</strong>
                        </text>
                        <Show
                          when={info().url}
                          fallback={<text fg={c().textMuted}>{`(${sess.navStatus._tag})`}</text>}
                        >
                          <text fg={ui.theme().semantic.info}>
                            <a href={info().url}>{info().url}</a>
                          </text>
                        </Show>
                      </box>
                      <QuietAction keyHint="o" label="Open" color={c().accent} />
                    </box>
                  </RailBlock>
                );
              }}
            </For>
          </Show>

          {/* Inline Image / Screenshot Viewer (Kitty Graphics / Halfblock fallback via OpenTUI <image>) */}
          <box flexDirection="column" paddingTop={1} gap={1}>
            <text fg={c().text}>
              <strong>Thread Media &amp; Screenshots</strong>
            </text>
            <Show
              when={viewedImages().length > 0}
              fallback={
                <text fg={c().textMuted}>
                  Screenshots and images inspected during this thread appear here (Kitty graphics supported).
                </text>
              }
            >
              <box flexDirection="row" gap={2}>
                <For each={viewedImages()}>
                  {(imgPath) => (
                    <text
                      fg={activeImg() === imgPath ? c().accent : c().textMuted}
                      onMouseDown={() => setSelectedImagePath(imgPath)}
                    >
                      {`${ui.fileIcon(imgPath)} ${truncateText(imgPath.split("/").pop() ?? imgPath, 22)}`}
                    </text>
                  )}
                </For>
              </box>
              <Show when={activeImg()}>
                {(imgPath) => (
                  <RailBlock railColor={c().border}>
                    <text fg={c().textMuted}>
                      <a href={`file://${imgPath()}`}>{imgPath()}</a>
                    </text>
                    <image source={imgPath()} width={64} height={22} />
                  </RailBlock>
                )}
              </Show>
            </Show>
          </box>
        </box>
      </scrollbox>

      <KeyHintsBar
        hints={
          urlPromptOpen()
            ? [
                { key: "Enter", label: "Open URL" },
                { key: "Esc", label: "Cancel" },
              ]
            : filterFocused()
              ? [
                  { key: "Enter", label: "Apply" },
                  { key: "Esc", label: "Clear" },
                ]
              : [
                  { key: "j/k", label: "Select" },
                  { key: "o/Enter", label: "Open" },
                  { key: "/", label: "Filter" },
                  { key: "Alt+W", label: "Close" },
                ]
        }
      />

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
