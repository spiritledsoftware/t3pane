import { useKeyboard } from "@opentui/solid";
import { AsyncResult } from "effect/reactivity";
import fs from "node:fs";
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import { truncateText, useSurfaceKeyContext, useT3Ui } from "../context.tsx";
import { AutoScrollBox, KeyHintsBar, QuietAction, RailBlock, SurfaceHeader, TextInput, ToastStack } from "../components/Primitives.tsx";
import { usePaneWidth } from "../paneWidth.tsx";

const EXPLICIT_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const HOST_PORT_SHORTHAND_RE =
  /^(?:localhost|[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+):\d{1,5}(?:[/?#]|$)/i;

export type ParsedPreviewUrlResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly reason: "unsupported-scheme" | "invalid" };

/**
 * Validates and normalizes user-entered URLs in the Preview surface URL prompt.
 * Explicit non-http(s) schemes (e.g. `ftp://`, `file://`, `javascript:`, `data:`) are
 * rejected instead of being masked with a prepended `https://`, while schemeless hosts
 * and `host:port` shorthands (e.g. `localhost:3000`, `example.com`) default to `https://`.
 */
export function parsePreviewExternalUrl(rawInput: string): ParsedPreviewUrlResult {
  const raw = rawInput.trim();
  if (!raw) return { ok: false, reason: "invalid" };

  const hasExplicitScheme = EXPLICIT_SCHEME_RE.test(raw) && !HOST_PORT_SHORTHAND_RE.test(raw);
  const candidate = hasExplicitScheme ? raw : `https://${raw}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      if (hasExplicitScheme && !/^https?:\/\//i.test(raw)) {
        return { ok: false, reason: "invalid" };
      }
      if (!parsed.hostname) return { ok: false, reason: "invalid" };
      return { ok: true, url: parsed.toString() };
    }
    return { ok: false, reason: "unsupported-scheme" };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}

/**
 * Preview & Media surface:
 * - Lists active browser preview sessions & discovered dev servers from the T3 Code server.
 * - Opens URLs in system browser with one keystroke (`o`).
 * - Renders viewed images/screenshots inline via OpenTUI `<image>` (Kitty graphics where supported, graceful fallback otherwise).
 */
export function PreviewSurface(props: { readonly focused?: boolean; readonly standalone?: boolean }) {
  const ui = useT3Ui();
  const paneWidth = usePaneWidth();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;
  const imageWidth = () => Math.max(12, Math.min(64, paneWidth() - 6));
  const imageHeight = () => Math.max(8, Math.min(22, Math.round(imageWidth() * 0.35)));
  const rowTextBudget = () => Math.max(12, paneWidth() - 16);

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
  const threadScopeKey = createMemo(() => {
    const t = thread();
    return t ? `${t.environmentId}:${t.thread.id}` : null;
  });

  // Reset image selection whenever the active thread changes (CODING_STANDARDS.md §2.3)
  createEffect(
    on(threadScopeKey, () => {
      setSelectedImagePath(null);
    }),
  );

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
      ui.appState.setSurfaceReferenceHint("preview", {
        surface: "preview",
        url: info.url,
        citeText: info.url,
      });
    } else {
      ui.appState.setSurfaceReferenceHint("preview", null);
    }
  });
  onCleanup(() => {
    ui.appState.setSurfaceReferenceHint("preview", null);
  });

  let lastPreviewCommandSeq = 0;
  createEffect(() => {
    const cmd = ui.appState.previewCommand();
    if (!cmd || cmd.seq === lastPreviewCommandSeq) return;
    if (cmd.targetSurfaceId && cmd.targetSurfaceId !== ui.surface.id) return;
    lastPreviewCommandSeq = cmd.seq;
    ui.appState.consumePreviewCommand(cmd.seq);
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
          const parsed = parsePreviewExternalUrl(rawUrl);
          if (parsed.ok) {
            ui.openExternalUrl(parsed.url);
          } else if (parsed.reason === "unsupported-scheme") {
            ui.appState.pushToast("Only http:// and https:// URLs can be opened", "warning");
          } else {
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

  const activeImg = () => {
    const selected = selectedImagePath();
    const images = viewedImages();
    if (selected && images.includes(selected)) return selected;
    return images[0] ?? null;
  };

  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={c().canvas}>
      <SurfaceHeader
        title={paneWidth() < 36 ? `${ui.icons().preview} Preview` : `${ui.icons().preview} Preview & Media`}
        subtitle={
          paneWidth() < 46
            ? undefined
            : `${sessions().length} preview(s) · ${viewedImages().length} image(s)`
        }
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
          <TextInput
            flexGrow={1}
            focused={urlPromptOpen()}
            value={urlPromptText()}
            placeholder="https://localhost:3000"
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
          <TextInput
            flexGrow={1}
            focused={filterFocused()}
            value={filterText()}
            placeholder="Filter previews…"
            onInput={(v: string) => setFilterText(v)}
          />
        </box>
      </Show>

      <AutoScrollBox flexGrow={1} width="100%">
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
                    <box flexDirection="row" justifyContent="space-between" gap={1} width="100%" overflow="hidden">
                      <box flexDirection="column" flexShrink={1} overflow="hidden">
                        <text fg={c().text} wrapMode="none">
                          <strong>{`${ui.icons().preview} ${truncateText(info().title || info().url || sess.tabId, rowTextBudget())}`}</strong>
                        </text>
                        <Show
                          when={info().url}
                          fallback={<text fg={c().textMuted} wrapMode="none">{`(${sess.navStatus._tag})`}</text>}
                        >
                          <text fg={ui.theme().semantic.info} wrapMode="none">
                            <a href={info().url}>{truncateText(info().url, rowTextBudget())}</a>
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
              <box flexDirection="row" columnGap={2} rowGap={0} flexWrap="wrap">
                <For each={viewedImages()}>
                  {(imgPath) => (
                    <text
                      fg={activeImg() === imgPath ? c().accent : c().textMuted}
                      flexShrink={0}
                      wrapMode="none"
                      onMouseDown={() => setSelectedImagePath(imgPath)}
                    >
                      {`${ui.fileIcon(imgPath)} ${truncateText(imgPath.split("/").pop() ?? imgPath, Math.min(22, Math.max(10, paneWidth() - 8)))}`}
                    </text>
                  )}
                </For>
              </box>
              <Show when={activeImg()}>
                {(imgPath) => (
                  <RailBlock railColor={c().border}>
                    <text fg={c().textMuted} wrapMode="none">
                      <a href={`file://${imgPath()}`}>{truncateText(imgPath(), Math.max(12, paneWidth() - 6))}</a>
                    </text>
                    <image source={imgPath()} width={imageWidth()} height={imageHeight()} />
                  </RailBlock>
                )}
              </Show>
            </Show>
          </box>
        </box>
      </AutoScrollBox>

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
