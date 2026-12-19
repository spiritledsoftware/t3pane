import { For, Show, type JSX } from "solid-js";
import { toneColor, useT3Ui, type ThreadStatusBadge } from "../context.tsx";

export function SurfaceHeader(props: {
  readonly title: string;
  readonly subtitle?: string;
  readonly right?: JSX.Element;
  readonly active?: boolean;
}) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;

  return (
    <box
      flexDirection="row"
      justifyContent="space-between"
      alignItems="center"
      width="100%"
      height={1}
      flexShrink={0}
      paddingLeft={1}
      paddingRight={1}
      backgroundColor={c().toolbar}
      overflow="hidden"
    >
      <box flexDirection="row" gap={1} flexShrink={1} overflow="hidden">
        <text fg={props.active ? c().accent : c().toolbarForeground} flexShrink={0} wrapMode="none">
          <strong>{props.title}</strong>
        </text>
        <Show when={props.subtitle}>
          <text fg={c().textMuted} flexShrink={1} wrapMode="none">
            {props.subtitle}
          </text>
        </Show>
      </box>
      <Show when={props.right}>
        <box flexDirection="row" gap={1} flexShrink={0}>
          {props.right}
        </box>
      </Show>
    </box>
  );
}

export function StatusPill(props: { readonly badge: ThreadStatusBadge; readonly compact?: boolean }) {
  const ui = useT3Ui();
  const color = () => toneColor(ui.theme(), props.badge.tone);
  return (
    <text fg={color()}>
      {props.compact ? props.badge.icon : `${props.badge.icon} ${props.badge.label}`}
    </text>
  );
}

export function SectionHeader(props: {
  readonly title: string;
  readonly count?: number;
  readonly expanded: boolean;
  readonly onToggle?: () => void;
  readonly right?: JSX.Element;
}) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;

  return (
    <box
      flexDirection="row"
      justifyContent="space-between"
      alignItems="center"
      width="100%"
      height={1}
      paddingLeft={1}
      paddingRight={1}
      onMouseDown={() => props.onToggle?.()}
    >
      <text fg={c().sidebarMutedForeground}>
        {`${props.expanded ? ui.icons().chevronDown : ui.icons().chevronRight} ${props.title}${props.count !== undefined ? ` (${props.count})` : ""}`}
      </text>
      <Show when={props.right}>{props.right}</Show>
    </box>
  );
}

export function KeyHintsBar(props: {
  readonly hints: ReadonlyArray<{ readonly key: string; readonly label: string }>;
  readonly statusRight?: string;
}) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;

  return (
    <box
      flexDirection="row"
      justifyContent="space-between"
      width="100%"
      height={1}
      flexShrink={0}
      paddingLeft={1}
      paddingRight={1}
      backgroundColor={c().chrome}
      overflow="hidden"
    >
      <box flexDirection="row" gap={2} flexShrink={1} overflow="hidden">
        <For each={props.hints}>
          {(hint) => (
            <box flexDirection="row" gap={0} flexShrink={0}>
              <text fg={c().accent} flexShrink={0}>
                {hint.key}
              </text>
              <text fg={c().textMuted} flexShrink={0}>
                {` ${hint.label}`}
              </text>
            </box>
          )}
        </For>
      </box>
      <Show when={props.statusRight}>
        <text fg={c().textMuted} flexShrink={0}>
          {` ${props.statusRight}`}
        </text>
      </Show>
    </box>
  );
}

export function ToastStack() {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const toasts = () => ui.appState.toasts();

  const colorFor = (level: "info" | "success" | "warning" | "error") => {
    switch (level) {
      case "success":
        return ui.theme().semantic.success;
      case "warning":
        return c().warning;
      case "error":
        return c().error;
      default:
        return ui.theme().semantic.info;
    }
  };

  return (
    <Show when={toasts().length > 0}>
      <box
        position="absolute"
        right={1}
        bottom={2}
        flexDirection="column"
        gap={0}
        zIndex={90}
      >
        <For each={toasts()}>
          {(toast) => (
            <box
              border={true}
              borderStyle="rounded"
              borderColor={colorFor(toast.level)}
              backgroundColor={c().surfaceOverlay}
              paddingLeft={1}
              paddingRight={1}
            >
              <text fg={colorFor(toast.level)}>{toast.message}</text>
            </box>
          )}
        </For>
      </box>
    </Show>
  );
}

export function Divider(props: { readonly label?: string }) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  return (
    <box flexDirection="row" width="100%" height={1} paddingLeft={1} paddingRight={1}>
      <text fg={c().border}>
        {props.label ? `─── ${props.label} ───────────────────────` : "────────────────────────────────────────"}
      </text>
    </box>
  );
}
