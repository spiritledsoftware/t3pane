import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import {
  RGBA,
  TextAttributes,
  createCliRenderer,
  parseColor,
  type ColorInput,
  type MarkdownRenderable,
} from "@opentui/core";
import { render, testRender, useRenderer } from "@opentui/solid";
import { For, Show, createMemo, createSignal } from "solid-js";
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
    { width: options.width ?? 76, height: options.height ?? 32 },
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
    renderer: setup.renderer,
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
  const ansiTheme = resolveTuiTheme("t3-code", "dark", [], { ansiColors: true });

  test("enables syntax concealment by default and renders H1-H6 headings, emphasis, inline code, task lists, and tables cleanly", async () => {
    const content = [
      "# Top Heading",
      "",
      "## Section Heading",
      "",
      "### Subsection Heading",
      "",
      "#### Level 4 Heading",
      "",
      "##### Level 5 Heading",
      "",
      "###### Level 6 Heading",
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
      height: 36,
    });

    try {
      expect(harness.markdown.conceal).toBe(true);
      expect(harness.markdown.concealCode).toBe(false);

      const text = harness.captureText();
      // Concealed headings and inline syntax delimiters must not leak into rendered output
      expect(text).toContain("Top Heading");
      expect(text).toContain("Section Heading");
      expect(text).toContain("Subsection Heading");
      expect(text).toContain("Level 4 Heading");
      expect(text).toContain("Level 5 Heading");
      expect(text).toContain("Level 6 Heading");
      expect(text).not.toContain("# Top Heading");
      expect(text).not.toContain("## Section Heading");
      expect(text).not.toContain("### Subsection Heading");
      expect(text).not.toContain("#### Level 4 Heading");
      expect(text).not.toContain("##### Level 5 Heading");
      expect(text).not.toContain("###### Level 6 Heading");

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

      // Styled spans retain theme colors and text attributes across all 6 heading levels
      const h1Span = harness.findSpan("Top Heading");
      expect(toRgbaInts(h1Span.fg)).toEqual(toRgbaInts(darkTheme.colors.accent));
      expect(h1Span.attributes & TextAttributes.BOLD).toBeTruthy();
      expect(h1Span.attributes & TextAttributes.UNDERLINE).toBeTruthy();

      const h4Span = harness.findSpan("Level 4 Heading");
      expect(toRgbaInts(h4Span.fg)).toEqual(toRgbaInts(darkTheme.colors.text));
      expect(h4Span.attributes & TextAttributes.BOLD).toBeTruthy();

      const h5Span = harness.findSpan("Level 5 Heading");
      expect(toRgbaInts(h5Span.fg)).toEqual(toRgbaInts(darkTheme.colors.textMuted));
      expect(h5Span.attributes & TextAttributes.BOLD).toBeTruthy();

      const h6Span = harness.findSpan("Level 6 Heading");
      expect(toRgbaInts(h6Span.fg)).toEqual(toRgbaInts(darkTheme.colors.textMuted));
      expect(h6Span.attributes & TextAttributes.BOLD).toBeTruthy();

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

  test("emits real native OSC 8 hyperlinks on capable terminals without forcing inlineHook", async () => {
    const stdin = new PassThrough() as PassThrough & {
      isTTY?: boolean;
      setRawMode?: (mode: boolean) => void;
    };
    stdin.isTTY = true;
    stdin.setRawMode = () => {};

    const stdout = new PassThrough() as PassThrough & {
      isTTY?: boolean;
      columns?: number;
      rows?: number;
      hasColors?: () => boolean;
    };
    stdout.isTTY = true;
    stdout.columns = 80;
    stdout.rows = 12;
    stdout.hasColors = () => true;

    let emittedAnsi = "";
    stdout.on("data", (chunk: Buffer | string) => {
      emittedAnsi += chunk.toString();
    });

    const renderer = await createCliRenderer({
      stdin: stdin as unknown as NodeJS.ReadStream,
      stdout: stdout as unknown as NodeJS.WriteStream,
      width: 80,
      height: 12,
      remote: true,
      exitOnCtrlC: false,
      exitSignals: [],
      consoleMode: "disabled",
      externalOutputMode: "passthrough",
      openConsoleOnError: false,
      useMouse: false,
      environment: {
        TERM: "xterm-256color",
        COLORTERM: "truecolor",
        TERM_PROGRAM: "ghostty",
      },
    });

    let markdownRef: MarkdownRenderable | undefined;
    try {
      // Feed an XTVERSION response so OpenTUI's native capability detector enables OSC 8 hyperlinks
      stdin.write("\x1bP>|ghostty 1.1.0\x1b\\");
      await Bun.sleep(20);
      expect(renderer.capabilities?.hyperlinks).toBe(true);
      const [theme] = createSignal(darkTheme);
      const syntaxStyle = createMemo(() => buildSyntaxStyleForRenderer(renderer, theme()));

      await render(
        () => (
          <T3UiContext.Provider value={{ theme, syntaxStyle } as T3UiContextValue}>
            <MarkdownView
              ref={(el) => {
                markdownRef = el;
              }}
              content="See [Docs](https://example.com/docs) and [palette.ts](file:///Users/dev/t3pane/src/ui/theme/palette.ts)."
            />
          </T3UiContext.Provider>
        ),
        renderer,
      );

      // Force a synchronous frame flush to capture the real ANSI output
      (renderer as unknown as { renderNative?: () => void }).renderNative?.();
      await Bun.sleep(20);

      expect(markdownRef).toBeDefined();
      // Native OSC 8 path must not force an inlineHook onto JS prose writing
      expect(markdownRef!.inlineHook).toBeUndefined();

      // Verify real OSC 8 escape sequences are emitted to stdout
      expect(emittedAnsi).toContain("\x1b]8;");
      expect(emittedAnsi).toContain("https://example.com/docs");
      expect(emittedAnsi).toContain("file:///Users/dev/t3pane/src/ui/theme/palette.ts");

      // Strip OSC 8 & CSI sequences to verify clean visible link labels without raw URL text
      const esc = String.fromCharCode(0x1b);
      const bel = String.fromCharCode(0x07);
      const osc8Re = new RegExp(`${esc}\\]8;[^${bel}${esc}]*(?:${bel}|${esc}\\\\)`, "g");
      const csiRe = new RegExp(`${esc}\\[[0-9;?]*[ -/]*[@-~]`, "g");
      const visibleText = emittedAnsi.replace(osc8Re, "").replace(csiRe, "");
      expect(visibleText).toContain("See Docs and palette.ts.");
      expect(visibleText).not.toContain("https://example.com/docs");
      expect(visibleText).not.toContain("file:///Users/dev/t3pane/src/ui/theme/palette.ts");
    } finally {
      renderer.destroy();
      stdin.destroy();
      stdout.destroy();
    }
  });

  test("strips verbose file:// URL suffixes when OSC 8 hyperlinks are unavailable and clears hook if capabilities upgrade", async () => {
    const content =
      "Open [palette.ts](file:///Users/dev/t3pane/src/ui/theme/palette.ts) or [Docs](https://example.com/docs).";

    const harness = await mountMarkdownView(darkTheme, () => ({ content }), {
      hyperlinks: false,
    });

    try {
      expect(harness.markdown.inlineHook).toBeDefined();
      const text = harness.captureText();
      expect(text).toContain("Open palette.ts or Docs (https://example.com/docs).");
      expect(text).not.toContain("file:///Users/dev/t3pane/src/ui/theme/palette.ts");
      expect(text).not.toContain("[palette.ts]");

      // Simulate asynchronous terminal capability upgrade (e.g. XTVERSION arrives)
      if (harness.renderer.capabilities) {
        (harness.renderer.capabilities as unknown as Record<string, unknown>).hyperlinks = true;
        harness.renderer.emit("capabilities", harness.renderer.capabilities);
      }
      await harness.renderOnce();

      expect(harness.markdown.inlineHook).toBeUndefined();
      const upgradedText = harness.captureText();
      expect(upgradedText).toContain("Open palette.ts or Docs.");
      expect(upgradedText).not.toContain("https://example.com/docs");
      expect(upgradedText).not.toContain("file:///Users/dev/t3pane/src/ui/theme/palette.ts");
    } finally {
      await harness.dispose();
    }
  });

  test("binds plain fenced code block foreground to active theme on light and ANSI-16 themes instead of hardcoded white", async () => {
    const content = ["```", "plain fenced code line", "```"].join("\n");

    const lightHarness = await mountMarkdownView(lightTheme, () => ({ content }), {
      hyperlinks: true,
    });
    try {
      const codeSpan = lightHarness.findSpan("plain fenced code line");
      expect(toRgbaInts(codeSpan.fg)).toEqual(toRgbaInts(lightTheme.colors.text));
      expect(toRgbaInts(codeSpan.fg)).not.toEqual([255, 255, 255, 255]);
    } finally {
      await lightHarness.dispose();
    }

    const ansiHarness = await mountMarkdownView(ansiTheme, () => ({ content }), {
      hyperlinks: true,
    });
    try {
      expect(ansiHarness.markdown.fg?.equals(RGBA.defaultForeground())).toBe(true);
      const codeSpan = ansiHarness.findSpan("plain fenced code line");
      expect(codeSpan.fg.equals(RGBA.defaultForeground())).toBe(true);
    } finally {
      await ansiHarness.dispose();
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

  test("multiplexes capabilities listeners across 15 mounted instances without MaxListenersExceededWarning and detaches on unmount", async () => {
    const warnings: Error[] = [];
    const onWarning = (warning: Error) => {
      warnings.push(warning);
    };
    process.on("warning", onWarning);

    const [mounted, setMounted] = createSignal(true);
    const refs: MarkdownRenderable[] = [];
    const items = Array.from({ length: 15 }, (_, idx) => idx);
    let baselineListeners = 0;

    const setup = await testRender(
      () => {
        const renderer = useRenderer();
        baselineListeners = renderer.listenerCount("capabilities");
        if (renderer.capabilities) {
          (renderer.capabilities as unknown as Record<string, unknown>).hyperlinks = false;
        }
        const [theme] = createSignal(darkTheme);
        const syntaxStyle = createMemo(() => buildSyntaxStyleForRenderer(renderer, theme()));
        return (
          <T3UiContext.Provider value={{ theme, syntaxStyle } as T3UiContextValue}>
            <Show when={mounted()}>
              <box flexDirection="column">
                <For each={items}>
                  {(idx) => (
                    <MarkdownView
                      content={`Item ${idx} [file${idx}.ts](file:///tmp/file${idx}.ts)`}
                      ref={(el) => {
                        refs[idx] = el;
                      }}
                    />
                  )}
                </For>
              </box>
            </Show>
          </T3UiContext.Provider>
        );
      },
      { width: 76, height: 30 },
    );

    try {
      await setup.renderOnce();

      expect(refs).toHaveLength(15);
      // 1 shared listener from MarkdownView + at most 1 shared listener from OpenTUI MarkdownRenderable
      expect(setup.renderer.listenerCount("capabilities")).toBeLessThanOrEqual(
        baselineListeners + 2,
      );
      expect(warnings.filter((w) => w.name === "MaxListenersExceededWarning")).toHaveLength(0);
      for (const ref of refs) {
        expect(ref.inlineHook).toBeDefined();
      }

      // Reactive capability upgrade updates all 15 instances
      if (setup.renderer.capabilities) {
        (setup.renderer.capabilities as unknown as Record<string, unknown>).hyperlinks = true;
        setup.renderer.emit("capabilities", setup.renderer.capabilities);
      }
      await setup.renderOnce();
      for (const ref of refs) {
        expect(ref.inlineHook).toBeUndefined();
      }

      // Unmounting all MarkdownView instances detaches the shared capabilities listener cleanly
      setMounted(false);
      await setup.renderOnce();
      expect(setup.renderer.listenerCount("capabilities")).toBe(baselineListeners);
    } finally {
      process.off("warning", onWarning);
      await setup.dispose();
    }
  });
});

describe("Surface concealed Markdown configuration", () => {
  const markdownSurfaces = new Set([
    "ThreadSurface.tsx",
    "IssuesSurface.tsx",
    "PullRequestsSurface.tsx",
    "WorkflowsSurface.tsx",
    "ScheduledTasksSurface.tsx",
  ]);

  test("no Surface in src/ui/surfaces/*.tsx uses raw <markdown> or conceal={false}, and all 5 Markdown Surfaces use MarkdownView", () => {
    const surfacesDir = resolve(import.meta.dir, "../src/ui/surfaces");
    const files = readdirSync(surfacesDir).filter((file) => file.endsWith(".tsx"));
    expect(files.length).toBeGreaterThanOrEqual(markdownSurfaces.size);

    for (const file of files) {
      const source = readFileSync(resolve(surfacesDir, file), "utf8");
      expect(source).not.toMatch(/<markdown\b/);
      expect(source).not.toContain("conceal={false}");
      if (markdownSurfaces.has(file)) {
        expect(source).toContain("<MarkdownView");
      }
    }
  });
});
