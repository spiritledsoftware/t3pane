import { For, Show, createMemo } from "solid-js";
import {
  formatLeaderDisplay,
  getActiveContinuations,
  validateLeaderKeyChord,
  type ContinuationEntry,
} from "../../state/keybindings.ts";
import { useT3Ui } from "../context.tsx";

/**
 * Non-blocking Neovim-style `which-key` bottom popup shown when any Chord Prefix
 * (the configured Leader Key, `g`, or any custom/nested multi-chord sequence) is active.
 */
export function WhichKeyBar() {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const pending = () => ui.pendingChords();

  const items = createMemo<ReadonlyArray<ContinuationEntry>>(() => {
    const chords = pending();
    if (chords.length === 0) return [];
    return getActiveContinuations(
      chords,
      ui.appState.compiledKeybindings(),
      ui.evaluateWhenContext(),
    );
  });

  const headerTitle = createMemo(() => {
    const chords = pending();
    if (chords.length === 0) return "";
    const leaderCanonical =
      validateLeaderKeyChord(ui.appState.tuiSettings().leaderKey) ?? "space";
    const leaderLabel = formatLeaderDisplay(leaderCanonical);
    if (chords.length === 1) {
      if (chords[0] === leaderCanonical) return `${leaderLabel} · Leader`;
      if (chords[0] === "g") return "g · Go to";
      return `${chords[0]} · Prefix`;
    }
    const formatted = chords
      .map((ch) => (ch === leaderCanonical ? leaderLabel : ch))
      .join(" ");
    return `${formatted} · Prefix`;
  });

  return (
    <Show when={pending().length > 0 && items().length > 0}>
      <box
        position="absolute"
        left={1}
        right={1}
        bottom={1}
        flexDirection="column"
        border={true}
        borderStyle="rounded"
        borderColor={c().accent}
        backgroundColor={c().surfaceOverlay}
        paddingLeft={1}
        paddingRight={1}
        zIndex={85}
      >
        <box flexDirection="row" justifyContent="space-between" width="100%" height={1}>
          <text fg={c().accent}>
            <strong>{headerTitle()}</strong>
          </text>
          <text fg={c().textMuted}>Esc cancel · ? keymap</text>
        </box>
        <box flexDirection="row" flexWrap="wrap" columnGap={2} rowGap={0} width="100%">
          <For each={items()}>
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
        </box>
      </box>
    </Show>
  );
}
