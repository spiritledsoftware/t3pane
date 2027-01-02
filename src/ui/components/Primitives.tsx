import type { ColorInput } from "@opentui/core";
import { useTerminalDimensions, type InputProps, type ScrollBoxProps } from "@opentui/solid";
import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  splitProps,
  type Accessor,
  type JSX,
} from "solid-js";
import { toneColor, useT3Ui, type ThreadStatusBadge } from "../context.tsx";
import { splitHighlightSegments } from "../fuzzy.ts";
import {
  TOAST_STACK_BOTTOM,
  computeToastMaxCardWidth,
  fitKeyHints,
  formatToastMessage,
  type WhichKeyAnchor,
} from "../paneLayout.ts";
import { usePaneWidth } from "../paneWidth.tsx";
import { computeDiffStatPips, computeShimmerCenter } from "../visuals.ts";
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
        gap={1}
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
  readonly compact?: boolean;
}) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;

  return (
    <box flexDirection="row" gap={props.compact ? 1 : 2} flexShrink={0} overflow="hidden">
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
  const paneWidth = usePaneWidth();
  const c = () => ui.theme().colors;
  const hidden = () =>
    !props.alwaysShow &&
    ui.compactChrome() &&
    (dims().height < 18 || (ui.surfaceManager.isNativeSplitMode && paneWidth() < 70));

  const visibleHints = createMemo(() => {
    const rightReserve = props.statusRight ? props.statusRight.length + 2 : 0;
    const available = Math.max(0, paneWidth() - 2 - rightReserve);
    return fitKeyHints(props.hints, available, 2);
  });

  return (
    <Show when={!hidden()}>
      <box
        flexDirection="row"
        justifyContent="space-between"
        gap={1}
        width="100%"
        height={1}
        flexShrink={0}
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={ui.compactChrome() ? c().canvas : c().chrome}
        overflow="hidden"
      >
        <box flexDirection="row" gap={2} flexShrink={1} overflow="hidden">
          <For each={visibleHints()}>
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

export function ToastStack(
  props: {
    readonly whichKeyAnchor?: WhichKeyAnchor;
    readonly maxToastWidth?: number;
  } = {},
) {
  const ui = useT3Ui();
  const dims = useTerminalDimensions();
  const c = () => ui.theme().colors;
  const toasts = () => ui.appState.toasts();
  const maxCardWidth = () =>
    props.maxToastWidth ?? computeToastMaxCardWidth(dims().width);

  const styleFor = (level: "info" | "success" | "warning" | "error") => {
    switch (level) {
      case "success":
        return { color: ui.theme().semantic.success, icon: ui.icons().done };
      case "warning":
        return { color: c().warning, icon: ui.icons().warning };
      case "error":
        return { color: c().error, icon: ui.icons().error };
      default:
        return { color: ui.theme().semantic.info, icon: ui.icons().info };
    }
  };

  return (
    <>
      <WhichKeyBar anchor={props.whichKeyAnchor} />
      <Show when={toasts().length > 0}>
        <box
          position="absolute"
          right={1}
          bottom={TOAST_STACK_BOTTOM}
          flexDirection="column"
          alignItems="flex-end"
          gap={0}
          zIndex={90}
        >
          <For each={toasts()}>
            {(toast) => {
              const st = () => styleFor(toast.level);
              return (
                <box
                  border={true}
                  borderStyle="rounded"
                  borderColor={st().color}
                  backgroundColor={c().surfaceOverlay}
                  paddingLeft={1}
                  paddingRight={1}
                >
                  <box flexDirection="row" gap={0}>
                    <text fg={st().color} flexShrink={0} wrapMode="none">
                      <strong>{st().icon}</strong>
                    </text>
                    <text fg={c().text} wrapMode="none">
                      {` ${formatToastMessage(toast.message, maxCardWidth())}`}
                    </text>
                  </box>
                </box>
              );
            }}
          </For>
        </box>
      </Show>
    </>
  );
}

/**
 * Renders text with bold accented fuzzy-match character highlights (`fzf` / `television` style).
 */
export function HighlightedText(props: {
  readonly text: string;
  readonly indices?: ReadonlyArray<number>;
  readonly fg?: ColorInput;
  readonly matchFg?: ColorInput;
  readonly bold?: boolean;
}) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const segments = createMemo(() => splitHighlightSegments(props.text, props.indices ?? []));

  return (
    <box flexDirection="row" gap={0} flexShrink={1} overflow="hidden">
      <For each={segments()}>
        {(seg) =>
          seg.matched ? (
            <text fg={props.matchFg ?? c().accent} flexShrink={0} wrapMode="none">
              <strong>{seg.text}</strong>
            </text>
          ) : (
            <text fg={props.fg ?? c().text} flexShrink={0} wrapMode="none">
              {props.bold ? <strong>{seg.text}</strong> : seg.text}
            </text>
          )
        }
      </For>
    </box>
  );
}

/**
 * Subtle Charm Crush–style sweeping highlight band across an active running label.
 * Zero CPU overhead when `active` is false; gracefully degrades to static accent text.
 */
export function ShimmerText(props: {
  readonly text: string;
  readonly active: boolean;
  readonly baseFg?: ColorInput;
  readonly peakFg?: ColorInput;
  readonly midFg?: ColorInput;
}) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const [tick, setTick] = createSignal(0);

  createEffect(() => {
    if (!props.active) return;
    const timer = setInterval(() => {
      setTick((t) => t + 1);
    }, 95);
    onCleanup(() => clearInterval(timer));
  });

  const parts = createMemo(() => {
    const str = props.text;
    if (!props.active || str.length === 0) {
      return { before: str, midLeft: "", peak: "", midRight: "", after: "" };
    }
    const center = computeShimmerCenter(tick(), str.length);
    const sliceRange = (start: number, end: number) => {
      const s = Math.max(0, Math.min(str.length, start));
      const e = Math.max(s, Math.min(str.length, end));
      return str.slice(s, e);
    };
    return {
      before: sliceRange(0, center - 2),
      midLeft: sliceRange(center - 2, center - 1),
      peak: sliceRange(center - 1, center + 2),
      midRight: sliceRange(center + 2, center + 3),
      after: sliceRange(center + 3, str.length),
    };
  });

  const base = () => props.baseFg ?? c().textMuted;
  const mid = () => props.midFg ?? ui.theme().semantic.info;
  const peak = () => props.peakFg ?? c().accent;

  return (
    <box flexDirection="row" gap={0} flexShrink={1} overflow="hidden">
      <Show when={parts().before}>
        <text fg={base()} flexShrink={0} wrapMode="none">
          {parts().before}
        </text>
      </Show>
      <Show when={parts().midLeft}>
        <text fg={mid()} flexShrink={0} wrapMode="none">
          {parts().midLeft}
        </text>
      </Show>
      <Show when={parts().peak}>
        <text fg={peak()} flexShrink={0} wrapMode="none">
          <strong>{parts().peak}</strong>
        </text>
      </Show>
      <Show when={parts().midRight}>
        <text fg={mid()} flexShrink={0} wrapMode="none">
          {parts().midRight}
        </text>
      </Show>
      <Show when={parts().after}>
        <text fg={base()} flexShrink={0} wrapMode="none">
          {parts().after}
        </text>
      </Show>
    </box>
  );
}

/**
 * Compact proportional `+++--` colored diff-stat pips inspired by `diffnav` and `git diff --stat`.
 */
export function DiffStatPips(props: {
  readonly insertions: number;
  readonly deletions: number;
  readonly maxPips?: number;
}) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const model = createMemo(() =>
    computeDiffStatPips(props.insertions, props.deletions, props.maxPips ?? 5),
  );

  return (
    <Show when={model().total > 0}>
      <box flexDirection="row" gap={0} flexShrink={0}>
        <Show when={model().plus}>
          <text fg={ui.theme().semantic.success} flexShrink={0} wrapMode="none">
            {model().plus}
          </text>
        </Show>
        <Show when={model().minus}>
          <text fg={c().error} flexShrink={0} wrapMode="none">
            {model().minus}
          </text>
        </Show>
      </box>
    </Show>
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

/**
 * Theme-aware single-line text input wrapping OpenTUI's raw `<input>`.
 * Automatically binds all 5 color props to the active theme so focused and
 * placeholder states never fall back to OpenTUI's dark-only defaults in light mode.
 * `focusedTextColor` and `focusedBackgroundColor` cascade from caller-provided
 * `textColor` / `backgroundColor` overrides before falling back to theme defaults.
 */
export function TextInput(props: InputProps) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const [colors, rest] = splitProps(props, [
    "textColor",
    "focusedTextColor",
    "backgroundColor",
    "focusedBackgroundColor",
    "placeholderColor",
  ]);

  const textColor = () => colors.textColor ?? c().text;
  const backgroundColor = () => colors.backgroundColor ?? c().surfaceRaised;

  return (
    <input
      {...rest}
      textColor={textColor()}
      focusedTextColor={colors.focusedTextColor ?? textColor()}
      backgroundColor={backgroundColor()}
      focusedBackgroundColor={colors.focusedBackgroundColor ?? backgroundColor()}
      placeholderColor={colors.placeholderColor ?? c().placeholder}
    />
  );
}

export function InlinePromptBar(props: {
  readonly label: string;
  readonly value: string;
  readonly onInput: (value: string) => void;
  readonly placeholder: string;
}) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;

  return (
    <box
      flexDirection="row"
      gap={1}
      flexShrink={0}
      paddingLeft={1}
      paddingRight={1}
      backgroundColor={c().surfaceOverlay}
    >
      <text fg={c().accent} flexShrink={0}>
        {props.label}
      </text>
      <TextInput
        focused={true}
        value={props.value}
        onInput={(value) => props.onInput(value)}
        placeholder={props.placeholder}
        width="100%"
        backgroundColor={c().surface}
      />
    </box>
  );
}

type AutoScrollbarOptions<T> = Omit<NonNullable<T>, "visible"> & {
  readonly visible?: never;
};

export type AutoScrollBoxProps = Omit<
  ScrollBoxProps,
  "verticalScrollbarOptions" | "scrollbarOptions"
> & {
  readonly verticalScrollbarOptions?: AutoScrollbarOptions<
    ScrollBoxProps["verticalScrollbarOptions"]
  >;
  readonly scrollbarOptions?: AutoScrollbarOptions<ScrollBoxProps["scrollbarOptions"]>;
};

const HIDDEN_HORIZONTAL_SCROLLBAR = { visible: false } as const;
const AUTO_HORIZONTAL_SCROLLBAR = { visible: undefined } as const;

function stripScrollbarVisible<T extends { readonly visible?: unknown }>(
  options: T | undefined,
): Omit<T, "visible"> | undefined {
  if (!options) return undefined;
  if (!("visible" in options)) return options;
  const { visible: _ignored, ...clean } = options;
  return clean;
}

/**
 * Overflow-aware vertical scrollbox wrapping OpenTUI's `<scrollbox>`.
 * Leaves vertical scrollbar visibility on OpenTUI's native `"auto"` policy so
 * the vertical scrollbar is hidden whenever content fits (`scrollHeight <= viewport.height`)
 * and appears automatically when vertical scrolling is available.
 * Defaults horizontal scrolling and horizontal scrollbar to disabled unless overridden.
 */
export function AutoScrollBox(props: AutoScrollBoxProps) {
  const [local, rest] = splitProps(props, [
    "scrollX",
    "scrollbarOptions",
    "horizontalScrollbarOptions",
    "verticalScrollbarOptions",
  ]);

  const scrollX = () => local.scrollX ?? false;
  const scrollbarOptions = createMemo(() => stripScrollbarVisible(local.scrollbarOptions));
  const verticalScrollbarOptions = createMemo(() =>
    stripScrollbarVisible(local.verticalScrollbarOptions),
  );
  const horizontalScrollbarOptions = createMemo(() => {
    const custom = local.horizontalScrollbarOptions;
    if (scrollX()) {
      return custom ? { visible: undefined, ...custom } : AUTO_HORIZONTAL_SCROLLBAR;
    }
    return custom ? { visible: false, ...custom } : HIDDEN_HORIZONTAL_SCROLLBAR;
  });

  return (
    <scrollbox
      {...rest}
      scrollX={scrollX()}
      scrollbarOptions={scrollbarOptions()}
      horizontalScrollbarOptions={horizontalScrollbarOptions()}
      verticalScrollbarOptions={verticalScrollbarOptions()}
    />
  );
}
