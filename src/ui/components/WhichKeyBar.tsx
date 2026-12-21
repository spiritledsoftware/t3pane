import { useTerminalDimensions } from "@opentui/solid";
import { For, Show, createMemo } from "solid-js";
import {
  formatPrefixHeader,
  getActiveContinuations,
  type ContinuationEntry,
} from "../../state/keybindings.ts";
import { useT3Ui } from "../context.tsx";
import {
  computeWhichKeyAnchor,
  truncateToDisplayWidth,
  type WhichKeyAnchor,
} from "../paneLayout.ts";

/**
 * Non-blocking Neovim-style `which-key` bottom popup shown when any Chord Prefix
 * (the configured Leader Key, `g`, or any custom/nested multi-chord sequence) is active.
 */
export function WhichKeyBar(props: { readonly anchor?: WhichKeyAnchor }) {
  const ui = useT3Ui();
  const dims = useTerminalDimensions();
  const c = () => ui.theme().colors;
  const pending = () => ui.pendingChords();

  const anchor = createMemo<WhichKeyAnchor>(
    () => props.anchor ?? computeWhichKeyAnchor({ containerWidth: dims().width }),
  );

  const items = createMemo<ReadonlyArray<ContinuationEntry>>(() => {
    const chords = pending();
    if (chords.length === 0) return [];
    return getActiveContinuations(
      chords,
      ui.appState.compiledKeybindings(),
      ui.evaluateWhenContext(),
    );
  });

  const maxVisibleItems = () => (dims().height < 26 ? 12 : 24);
  const visibleItems = createMemo(() => items().slice(0, maxVisibleItems()));
  const hiddenCount = () => Math.max(0, items().length - visibleItems().length);

  const headerTitle = createMemo(() =>
    formatPrefixHeader(pending(), ui.appState.tuiSettings().leaderKey),
  );

  const showCancelHint = () => anchor().width >= 50;

  return (
    <Show when={pending().length > 0 && items().length > 0}>
      <box
        position="absolute"
        left={anchor().left}
        right={anchor().right}
        bottom={anchor().bottom}
        flexDirection="column"
        border={true}
        borderStyle="rounded"
        borderColor={c().accent}
        backgroundColor={c().surfaceOverlay}
        paddingLeft={1}
        paddingRight={1}
        zIndex={85}
      >
        <box flexDirection="row" justifyContent="space-between" width="100%" height={1} gap={1}>
          <text fg={c().accent} wrapMode="none">
            <strong>
              {truncateToDisplayWidth(
                headerTitle(),
                Math.max(12, anchor().width - (showCancelHint() ? 27 : 6)),
              )}
            </strong>
          </text>
          <Show when={showCancelHint()}>
            <text fg={c().textMuted} flexShrink={0} wrapMode="none">
              Esc cancel · ? keymap
            </text>
          </Show>
        </box>
        <box flexDirection="row" flexWrap="wrap" columnGap={2} rowGap={0} width="100%">
          <For each={visibleItems()}>
            {(item) => (
              <box flexDirection="row" gap={0} flexShrink={0}>
                <text fg={c().accent} flexShrink={0}>
                  <strong>{item.chord}</strong>
                </text>
                <text
                  fg={item.kind === "group" ? ui.theme().semantic.info : c().textMuted}
                  flexShrink={0}
                >
                  {item.kind === "group"
                    ? ` ${item.groupLabel} (${item.count})`
                    : ` ${item.label}`}
                </text>
              </box>
            )}
          </For>
          <Show when={hiddenCount() > 0}>
            <text fg={c().textMuted} flexShrink={0}>
              {`+${hiddenCount()} more (? keymap)`}
            </text>
          </Show>
        </box>
      </box>
    </Show>
  );
}
