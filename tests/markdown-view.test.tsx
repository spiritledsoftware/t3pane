import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  TextAttributes,
  parseColor,
  type ColorInput,
  type MarkdownInlineSpan,
  type MarkdownRenderable,
} from "@opentui/core";
import { testRender, useRenderer } from "@opentui/solid";
import { createMemo, createSignal } from "solid-js";
import { MarkdownView, type MarkdownViewProps } from "../src/ui/components/MarkdownView.tsx";
import { T3UiContext, type T3UiContextValue } from "../src/ui/context.tsx";
import {
  buildSyntaxStyleForRenderer,
  resolveTuiTheme,
  type ResolvedTuiTheme,
} from "../src/ui/theme/palette.ts";

function toRgbaInts(color: ColorInput): [number, number, number, number] {
  return parseColor(color).toInts();
}

async function mountMarkdownView(
  initialTheme: ResolvedTuiTheme,
  renderProps: () => MarkdownViewProps,
  options: { readonly width?: number; readonly height?: number; readonly hyperlinks?: boolean } = {},
) {
  let markdownRef: MarkdownRenderable | undefined;
  const [theme, setTheme] = createSignal<ResolvedTuiTheme>(initialTheme);

  const setup = await testRender(
    () => {
      const renderer = useRenderer();
      if (options.hyperlinks !== undefined && renderer.capabilities) {
        (renderer.capabilities as unknown as Record<string, unknown>).hyperlinks =
          options.hyperlinks;
      }
      const syntaxStyle = createMemo(() => buildSyntaxStyleForRenderer(renderer, theme()));
      return (
        <T3UiContext.Provider value={{ theme, syntaxStyle } as T3UiContextValue}>
          <MarkdownView
            {...renderProps()}
            ref={(el) => {
              markdownRef = el;
            }}
          />
        </T3UiContext.Provider>
      );
    },
    { width: options.width ?? 76, height: options.height ?? 28 },
  );

  await setup.renderOnce();
  if (!markdownRef) throw new Error("MarkdownView ref was not attached");

  const findSpan = (needle: string) => {
    const frame = setup.captureSpans();
    for (const line of frame.lines) {
      for (const span of line.spans) {
        if (span.text.includes(needle)) {
          return span;
        }
      }
    }
    throw new Error(`Rendered span containing "${needle}" not found`);
  };

  return {
    markdown: markdownRef,
    setTheme,
    renderOnce: () => setup.renderOnce(),
    captureText: () => setup.captureCharFrame(),
    findSpan,
    dispose: () => setup.dispose(),
  };
}

describe("MarkdownView", () => {
  const darkTheme = resolveTuiTheme("t3-code", "dark");
  const lightTheme = resolveTuiTheme("t3-code", "light");

  test("enables syntax concealment by default and renders headings, emphasis, inline code, task lists, and tables cleanly", async () => {
    const content = [
      "# Top Heading",
      "",
      "## Section Heading",
      "",
      "### Subsection Heading",
      "",
      "Prose with **bold**, *italic*, `inline_code`, and ~~struck~~.",
      "",
      "- [x] Completed item",
      "- [ ] Pending item",
      "",
      "| Column A | Column B |",
      "| --- | --- |",
      "| **alpha** | `beta` |",
    ].join("\n");

    const harness = await mountMarkdownView(darkTheme, () => ({ content }), {
      hyperlinks: true,
    });

    try {
      expect(harness.markdown.conceal).toBe(true);
      expect(harness.markdown.concealCode).toBe(false);

      const text = harness.captureText();
      // Concealed headings and inline syntax delimiters must not leak into rendered output
      expect(text).toContain("Top Heading");
      expect(text).toContain("Section Heading");
      expect(text).toContain("Subsection Heading");
      expect(text).not.toContain("# Top Heading");
      expect(text).not.toContain("## Section Heading");
      expect(text).not.toContain("### Subsection Heading");

      expect(text).toContain("Prose with bold, italic, inline_code, and struck.");
      expect(text).not.toContain("**");
      expect(text).not.toContain("`");
      expect(text).not.toContain("~~");

      // Task list markers use BMP checkboxes when concealed
      expect(text).toContain("☑ Completed item");
      expect(text).toContain("☐ Pending item");

      // Table cells conceal inline emphasis and code delimiters
      expect(text).toContain("Column A");
      expect(text).toContain("alpha");
      expect(text).toContain("beta");

      // Styled spans retain theme colors and text attributes
      const headingSpan = harness.findSpan("Top Heading");
      expect(toRgbaInts(headingSpan.fg)).toEqual(toRgbaInts(darkTheme.colors.accent));
      expect(headingSpan.attributes & TextAttributes.BOLD).toBeTruthy();
      expect(headingSpan.attributes & TextAttributes.UNDERLINE).toBeTruthy();

      const boldSpan = harness.findSpan("bold");
      expect(boldSpan.attributes & TextAttributes.BOLD).toBeTruthy();

      const italicSpan = harness.findSpan("italic");
      expect(italicSpan.attributes & TextAttributes.ITALIC).toBeTruthy();

      const codeSpan = harness.findSpan("inline_code");
      expect(toRgbaInts(codeSpan.bg)).toEqual(toRgbaInts(darkTheme.colors.codeBackground));
    } finally {
      await harness.dispose();
    }
  });

  test("conceals verbose link URLs when OSC 8 hyperlinks are supported while preserving link targets", async () => {
    const capturedLinks: Array<{ readonly text: string; readonly url: string }> = [];
    const content =
      "See [Docs](https://example.com/docs) and [palette.ts](file:///Users/dev/t3pane/src/ui/theme/palette.ts).";

    const harness = await mountMarkdownView(
      darkTheme,
      () => ({
        content,
        inlineHook: (spans: MarkdownInlineSpan[]) => {
          for (const span of spans) {
            if (span.link) {
              capturedLinks.push({ text: span.text, url: span.link.url });
            }
          }
          return spans;
        },
      }),
      { hyperlinks: true },
    );

    try {
      const text = harness.captureText();
      expect(text).toContain("See Docs and palette.ts.");
      expect(text).not.toContain("https://example.com/docs");
      expect(text).not.toContain("file:///Users/dev/t3pane/src/ui/theme/palette.ts");
      expect(text).not.toContain("[Docs]");
      expect(text).not.toContain("[palette.ts]");

      expect(capturedLinks).toEqual([
        { text: "Docs", url: "https://example.com/docs" },
        { text: "palette.ts", url: "file:///Users/dev/t3pane/src/ui/theme/palette.ts" },
      ]);

      const docsSpan = harness.findSpan("Docs");
      expect(toRgbaInts(docsSpan.fg)).toEqual(toRgbaInts(darkTheme.semantic.info));
      expect(docsSpan.attributes & TextAttributes.UNDERLINE).toBeTruthy();
    } finally {
      await harness.dispose();
    }
  });

  test("renders incremental streaming chunks cleanly and commits trailing tokens when streaming finishes", async () => {
    const [content, setContent] = createSignal("");
    const [streaming, setStreaming] = createSignal(true);

    const harness = await mountMarkdownView(
      darkTheme,
      () => ({
        content: content(),
        streaming: streaming(),
      }),
      { hyperlinks: true, height: 14 },
    );

    try {
      setContent("**hel");
      await harness.renderOnce();
      expect(harness.captureText()).toContain("hel");
      expect(harness.captureText()).not.toContain("**");

      setContent("**hello**");
      await harness.renderOnce();
      expect(harness.captureText()).toContain("hello");
      expect(harness.captureText()).not.toContain("**");

      setContent("**hello** and `foo");
      await harness.renderOnce();
      expect(harness.captureText()).toContain("hello and foo");
      expect(harness.captureText()).not.toContain("`");

      setContent("**hello** and `foo` [link](https://example.com");
      await harness.renderOnce();
      expect(harness.captureText()).toContain("hello and foo");

      setContent("**hello** and `foo` [link](https://example.com)");
      await harness.renderOnce();

      // Transitioning streaming -> false commits trailing links without requiring another newline
      setStreaming(false);
      await harness.renderOnce();
      const finalText = harness.captureText();
      expect(finalText).toContain("hello and foo link");
      expect(finalText).not.toContain("[link]");
      expect(finalText).not.toContain("https://example.com");
    } finally {
      await harness.dispose();
    }
  });

  test("updates rendered styles reactively when the active theme changes", async () => {
    const harness = await mountMarkdownView(darkTheme, () => ({ content: "# Theme Heading" }), {
      hyperlinks: true,
    });

    try {
      expect(toRgbaInts(harness.findSpan("Theme Heading").fg)).toEqual(
        toRgbaInts(darkTheme.colors.accent),
      );

      harness.setTheme(lightTheme);
      await harness.renderOnce();

      expect(toRgbaInts(harness.findSpan("Theme Heading").fg)).toEqual(
        toRgbaInts(lightTheme.colors.accent),
      );
    } finally {
      await harness.dispose();
    }
  });
});

describe("Surface concealed Markdown configuration", () => {
  const surfaces = [
    "src/ui/surfaces/ThreadSurface.tsx",
    "src/ui/surfaces/IssuesSurface.tsx",
    "src/ui/surfaces/PullRequestsSurface.tsx",
    "src/ui/surfaces/WorkflowsSurface.tsx",
    "src/ui/surfaces/ScheduledTasksSurface.tsx",
  ] as const;

  test("every Markdown-rendering Surface uses MarkdownView without raw <markdown> or conceal={false}", () => {
    const repoRoot = resolve(import.meta.dir, "..");
    for (const relPath of surfaces) {
      const source = readFileSync(resolve(repoRoot, relPath), "utf8");
      expect(source).toContain("<MarkdownView");
      expect(source).not.toMatch(/<markdown\b/);
      expect(source).not.toContain("conceal={false}");
    }
  });
});
