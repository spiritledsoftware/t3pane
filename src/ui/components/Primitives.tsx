import type { ColorInput } from "@opentui/core";
import { useTerminalDimensions } from "@opentui/solid";
import {
  For,
  Show,
  createEffect,
  createSignal,
  onCleanup,
  type Accessor,
  type JSX,
} from "solid-js";
import { toneColor, useT3Ui, type ThreadStatusBadge } from "../context.tsx";
import { WhichKeyBar } from "./WhichKeyBar.tsx";

export const BRAILLE_SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

/**
 * Animated Braille spinner frame reactive accessor.
 * Only schedules a timer when `active()` is true (0 CPU overhead when idle).
 */
export function useSpinnerFrame(active: Accessor<boolean>): Accessor<string> {
  const [frame, setFrame] = createSignal(0);

  createEffect(() => {
    if (!active()) return;
    const timer = setInterval(() => {
      setFrame((f) => (f + 1) % BRAILLE_SPINNER_FRAMES.length);
    }, 90);
    onCleanup(() => clearInterval(timer));
  });

  return () => BRAILLE_SPINNER_FRAMES[frame()]!;
}

/**
 * 1-second reactive clock tick, active only while `active()` is true.
 * Used to animate live elapsed turn timers in the statusline and sidebar rows.
 */
export function useElapsedClock(active: Accessor<boolean>): Accessor<number> {
  const [now, setNow] = createSignal(Date.now());

  createEffect(() => {
    if (!active()) return;
    setNow(Date.now());
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    onCleanup(() => clearInterval(timer));
  });

  return now;
}

export function SurfaceHeader(props: {
  readonly title: string;
  readonly subtitle?: string;
  readonly right?: JSX.Element;
  readonly active?: boolean;
  readonly hideInShortPane?: boolean;
}) {
  const ui = useT3Ui();
  const dims = useTerminalDimensions();
  const c = () => ui.theme().colors;
  const hidden = () => Boolean(props.hideInShortPane && ui.compactChrome() && dims().height < 14);

  return (
    <Show when={!hidden()}>
      <box
        flexDirection="row"
        justifyContent="space-between"
        alignItems="center"
        width="100%"
        height={1}
        flexShrink={0}
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={ui.compactChrome() ? c().canvas : c().toolbar}
        overflow="hidden"
      >
        <box flexDirection="row" gap={1} flexShrink={1} overflow="hidden">
          <text
            fg={props.active ? c().accent : c().toolbarForeground}
            flexShrink={0}
            wrapMode="none"
          >
            <strong>{props.title}</strong>
          </text>
          <Show when={props.subtitle}>
            <text fg={c().textMuted} flexShrink={1} wrapMode="none">
              {props.subtitle}
            </text>
          </Show>
        </box>
        <Show when={props.right}>
          <box flexDirection="row" gap={2} flexShrink={0}>
            {props.right}
          </box>
        </Show>
      </box>
    </Show>
  );
}

/**
 * Quiet typographic tab strip — no noisy `[Bracket]` buttons.
 * Active tab is bold + accented with a subtle leading dot; all tabs remain clickable.
 */
export function TabStrip<T extends string>(props: {
  readonly items: ReadonlyArray<{
    readonly id: T;
    readonly label: string;
    readonly keyHint?: string;
    readonly count?: number;
  }>;
  readonly active: T;
  readonly onSelect: (id: T) => void;
}) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;

  return (
    <box flexDirection="row" gap={2} flexShrink={0} overflow="hidden">
      <For each={props.items}>
        {(item) => {
          const isActive = () => props.active === item.id;
          return (
            <box
              flexDirection="row"
              gap={0}
              flexShrink={0}
              onMouseDown={() => props.onSelect(item.id)}
            >
              <Show when={item.keyHint}>
                <text fg={isActive() ? c().accent : c().border} flexShrink={0} wrapMode="none">
                  {`${item.keyHint}:`}
                </text>
              </Show>
              <text
                fg={isActive() ? c().accent : c().textMuted}
                flexShrink={0}
                wrapMode="none"
              >
                {isActive() ? (
                  <strong>{`${item.label}${item.count !== undefined ? ` ${item.count}` : ""}`}</strong>
                ) : (
                  `${item.label}${item.count !== undefined ? ` ${item.count}` : ""}`
                )}
              </text>
            </box>
          );
        }}
      </For>
    </box>
  );
}

/**
 * Quiet clickable text action — zero `[Bracket]` pill chrome, optional key hint.
 */
export function QuietAction(props: {
  readonly label: string;
  readonly keyHint?: string;
  readonly color?: ColorInput;
  readonly bold?: boolean;
  readonly onPress?: () => void;
}) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;

  return (
    <box
      flexDirection="row"
      gap={0}
      flexShrink={0}
      onMouseDown={() => props.onPress?.()}
    >
      <Show when={props.keyHint}>
        <text fg={c().accent} flexShrink={0} wrapMode="none">
          {`${props.keyHint} `}
        </text>
      </Show>
      <text fg={props.color ?? c().textMuted} flexShrink={0} wrapMode="none">
        {props.bold ? <strong>{props.label}</strong> : props.label}
      </text>
    </box>
  );
}

/**
 * Borderless left-rail container (`┃` via 1-cell left border) replacing nested rounded boxes.
 */
export function RailBlock(props: {
  readonly railColor?: ColorInput;
  readonly bg?: ColorInput;
  readonly paddingLeft?: number;
  readonly paddingRight?: number;
  readonly paddingTop?: number;
  readonly paddingBottom?: number;
  readonly marginLeft?: number;
  readonly marginRight?: number;
  readonly gap?: number;
  readonly onMouseDown?: () => void;
  readonly children: JSX.Element;
}) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;

  return (
    <box
      flexDirection="column"
      width="100%"
      border={["left"]}
      borderColor={props.railColor ?? c().border}
      backgroundColor={props.bg}
      paddingLeft={props.paddingLeft ?? 1}
      paddingRight={props.paddingRight ?? 1}
      paddingTop={props.paddingTop ?? 0}
      paddingBottom={props.paddingBottom ?? 0}
      marginLeft={props.marginLeft ?? 0}
      marginRight={props.marginRight ?? 0}
      gap={props.gap ?? 0}
      onMouseDown={props.onMouseDown}
    >
      {props.children}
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
  readonly alwaysShow?: boolean;
}) {
  const ui = useT3Ui();
  const dims = useTerminalDimensions();
  const c = () => ui.theme().colors;
  const hidden = () =>
    !props.alwaysShow &&
    ui.compactChrome() &&
    (dims().height < 18 || (ui.surfaceManager.isNativeSplitMode && dims().width < 70));

  return (
    <Show when={!hidden()}>
      <box
        flexDirection="row"
        justifyContent="space-between"
        width="100%"
        height={1}
        flexShrink={0}
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={ui.compactChrome() ? c().canvas : c().chrome}
        overflow="hidden"
      >
        <box flexDirection="row" gap={2} flexShrink={1} overflow="hidden">
          <For each={props.hints}>
            {(hint) => (
              <box flexDirection="row" gap={0} flexShrink={0}>
                <text fg={c().accent} flexShrink={0} wrapMode="none">
                  {hint.key}
                </text>
                <text fg={c().textMuted} flexShrink={0} wrapMode="none">
                  {` ${hint.label}`}
                </text>
              </box>
            )}
          </For>
        </box>
        <Show when={props.statusRight}>
          <text fg={c().textMuted} flexShrink={0} wrapMode="none">
            {` ${props.statusRight}`}
          </text>
        </Show>
      </box>
    </Show>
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
    <>
      <WhichKeyBar />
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
    </>
  );
}

export function Divider(props: { readonly label?: string }) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  return (
    <box flexDirection="row" width="100%" height={1} paddingLeft={1} paddingRight={1} overflow="hidden">
      <text fg={c().border} wrapMode="none">
        {props.label ? `── ${props.label} ────────────────────────` : "────────────────────────────────────────"}
      </text>
    </box>
  );
}
