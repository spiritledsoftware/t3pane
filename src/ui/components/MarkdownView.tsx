import type { CliRenderer, MarkdownInlineContext, MarkdownInlineSpan } from "@opentui/core";
import { useRenderer, type MarkdownProps } from "@opentui/solid";
import { createSignal, onCleanup, splitProps } from "solid-js";
import { useT3Ui } from "../context.tsx";

export type MarkdownViewProps = Omit<MarkdownProps, "syntaxStyle"> & {
  readonly syntaxStyle?: MarkdownProps["syntaxStyle"];
};

const FILE_LINK_HOOK_FILTER = ["file://"] as const;

interface RendererCapabilitySubscription {
  readonly subscribers: Set<(hyperlinks: boolean) => void>;
  readonly onCapabilities: (caps: { readonly hyperlinks?: boolean } | undefined) => void;
}

const rendererCapabilitySubscriptions = new WeakMap<
  CliRenderer,
  RendererCapabilitySubscription
>();

function subscribeRendererHyperlinks(
  renderer: CliRenderer,
  notify: (hyperlinks: boolean) => void,
): () => void {
  let entry = rendererCapabilitySubscriptions.get(renderer);
  if (!entry) {
    const subscribers = new Set<(hyperlinks: boolean) => void>();
    const onCapabilities = (caps: { readonly hyperlinks?: boolean } | undefined) => {
      const supported = caps?.hyperlinks === true;
      for (const subscriber of subscribers) {
        subscriber(supported);
      }
    };
    entry = { subscribers, onCapabilities };
    rendererCapabilitySubscriptions.set(renderer, entry);
    renderer.on("capabilities", onCapabilities);
  }
  entry.subscribers.add(notify);

  return () => {
    const current = rendererCapabilitySubscriptions.get(renderer);
    if (!current) return;
    current.subscribers.delete(notify);
    if (current.subscribers.size === 0) {
      renderer.off("capabilities", current.onCapabilities);
      rendererCapabilitySubscriptions.delete(renderer);
    }
  };
}

/**
 * Strips the verbose ` (file:///...)` suffix OpenTUI appends to concealed
 * Markdown links when the host terminal does not advertise OSC 8 hyperlinks,
 * keeping clean link labels without leaking raw `file://` URLs into prose.
 */
export function stripVerboseFileLinkSuffixes(
  spans: MarkdownInlineSpan[],
  context: MarkdownInlineContext,
): MarkdownInlineSpan[] {
  if (!context.conceal) return spans;
  let result: MarkdownInlineSpan[] | undefined;
  let i = 0;
  while (i < spans.length) {
    const prev = i > 0 ? spans[i - 1] : undefined;
    const space = spans[i];
    const open = spans[i + 1];
    const urlSpan = spans[i + 2];
    const close = spans[i + 3];
    const url = urlSpan?.link?.url;
    if (
      prev?.link?.url &&
      url === prev.link.url &&
      url.startsWith("file://") &&
      space?.text === " " &&
      !space.link &&
      open?.text === "(" &&
      open.link?.url === url &&
      urlSpan?.text === url &&
      close?.text === ")" &&
      close.link?.url === url
    ) {
      if (!result) result = spans.slice(0, i);
      i += 4;
      continue;
    }
    if (result) result.push(spans[i]!);
    i += 1;
  }
  return result ?? spans;
}

/**
 * Shared themed Markdown renderer with syntax concealment enabled by default.
 * Binds the active per-renderer `syntaxStyle` and theme foreground color,
 * enables `conceal`, and preserves OpenTUI's fast native OSC 8 hyperlink path
 * on capable terminals while stripping verbose `file://` suffixes on terminals
 * without OSC 8 support.
 */
export function MarkdownView(props: MarkdownViewProps) {
  const ui = useT3Ui();
  const renderer = useRenderer();
  const [local, rest] = splitProps(props, [
    "syntaxStyle",
    "fg",
    "conceal",
    "concealCode",
    "inlineHook",
    "inlineHookFilter",
  ]);

  const [supportsHyperlinks, setSupportsHyperlinks] = createSignal(
    renderer.capabilities?.hyperlinks === true,
  );
  onCleanup(subscribeRendererHyperlinks(renderer, setSupportsHyperlinks));

  const effectiveConceal = () => local.conceal ?? true;
  const useFileLinkHook = () =>
    effectiveConceal() && !supportsHyperlinks() && local.inlineHook === undefined;

  return (
    <markdown
      {...rest}
      syntaxStyle={local.syntaxStyle ?? ui.syntaxStyle()}
      fg={local.fg ?? ui.theme().colors.text}
      conceal={effectiveConceal()}
      concealCode={local.concealCode ?? false}
      inlineHook={
        local.inlineHook ?? (useFileLinkHook() ? stripVerboseFileLinkSuffixes : undefined)
      }
      inlineHookFilter={
        local.inlineHook !== undefined
          ? local.inlineHookFilter
          : useFileLinkHook()
            ? FILE_LINK_HOOK_FILTER
            : undefined
      }
    />
  );
}
