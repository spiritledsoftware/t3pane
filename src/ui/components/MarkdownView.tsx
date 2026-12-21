import type { MarkdownProps } from "@opentui/solid";
import { splitProps } from "solid-js";
import { useT3Ui } from "../context.tsx";

export type MarkdownViewProps = Omit<MarkdownProps, "syntaxStyle"> & {
  readonly syntaxStyle?: MarkdownProps["syntaxStyle"];
};

/**
 * Shared themed Markdown renderer with syntax concealment enabled by default.
 * Binds the active per-renderer `syntaxStyle` and enables `conceal` across all
 * Surfaces so headings, emphasis, inline code, links (OSC 8 where supported),
 * task lists, and tables render cleanly without raw Markdown delimiters.
 */
export function MarkdownView(props: MarkdownViewProps) {
  const ui = useT3Ui();
  const [local, rest] = splitProps(props, ["syntaxStyle", "conceal", "concealCode"]);

  return (
    <markdown
      {...rest}
      syntaxStyle={local.syntaxStyle ?? ui.syntaxStyle()}
      conceal={local.conceal ?? true}
      concealCode={local.concealCode ?? false}
    />
  );
}
