import { useKeyboard } from "@opentui/solid";
import { AsyncResult } from "effect/reactivity";
import fs from "node:fs";
import { For, Show, createMemo, createSignal } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import { truncateText, useGlobalShortcuts, useT3Ui } from "../context.tsx";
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

  if (props.standalone) {
    useGlobalShortcuts({ inEditor: () => false });
  }

  const thread = () => ui.activeThreadShell();

  const previewListRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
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
    return r._tag === "Success" ? r.value.sessions : [];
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
    if (!isFocused() || ui.appState.overlay().kind !== "none") return;
    if (ui.appState.leaderPrefix() !== null) return;
    const list = sessions();
    if (key.name === "down" || key.name === "j") {
      if (list.length > 0) setSelectedUrlIdx((i) => Math.min(list.length - 1, i + 1));
    } else if (key.name === "up" || key.name === "k") {
      setSelectedUrlIdx((i) => Math.max(0, i - 1));
    } else if (key.name === "o" || key.name === "return") {
      const sess = list[selectedUrlIdx()];
      const info = sess ? navInfo(sess.navStatus) : null;
      if (info?.url) ui.openExternalUrl(info.url);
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

      <scrollbox flexGrow={1} width="100%" scrollX={false} horizontalScrollbarOptions={{ visible: false }} verticalScrollbarOptions={{ visible: true }}>
        <box flexDirection="column" padding={1} gap={1}>
          <text fg={c().text}>
            <strong>Active Browser Previews</strong>
          </text>
          <Show
            when={sessions().length > 0}
            fallback={
              <text fg={c().textMuted}>
                No active browser preview sessions reported by the T3 Code server.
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
        hints={[
          { key: "j/k", label: "Select Preview" },
          { key: "o/Enter", label: "Open in Browser" },
          { key: "Alt+W", label: "Close" },
        ]}
      />

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
