import { For, Show, createMemo } from "solid-js";
import { getLeaderBindings } from "../../state/leader.ts";
import { useT3Ui } from "../context.tsx";

/**
 * Non-blocking Neovim-style `which-key` bottom popup shown when a `Space` or `g`
 * leader prefix is active. Single-key completion or `Esc` to cancel.
 */
export function WhichKeyBar() {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const prefix = () => ui.appState.leaderPrefix();
  const items = createMemo(() => {
    const p = prefix();
    return p ? getLeaderBindings(p) : [];
  });

  return (
    <Show when={prefix()}>
      {(p) => (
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
              <strong>{p() === "space" ? "SPC · Leader" : "g · Go to"}</strong>
            </text>
            <text fg={c().textMuted}>Esc cancel · ? keymap</text>
          </box>
          <box flexDirection="row" flexWrap="wrap" columnGap={2} rowGap={0} width="100%">
            <For each={items()}>
              {(item) => (
                <box flexDirection="row" gap={0} flexShrink={0}>
                  <text fg={c().accent} flexShrink={0}>
                    <strong>{item.key}</strong>
                  </text>
                  <text fg={c().textMuted} flexShrink={0}>
                    {` ${item.label}`}
                  </text>
                </box>
              )}
            </For>
          </box>
        </box>
      )}
    </Show>
  );
}
