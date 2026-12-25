import { describe, expect, test } from "bun:test";
import type { MarkdownRenderable } from "@opentui/core";
import { testRender, useRenderer } from "@opentui/solid";
import { For, Show, createMemo, createSignal } from "solid-js";
import { MarkdownView, type MarkdownViewProps } from "../src/ui/components/MarkdownView.tsx";
import { T3UiContext, type T3UiContextValue } from "../src/ui/context.tsx";
import {
  buildSyntaxStyleForRenderer,
  resolveTuiTheme,
  type ResolvedTuiTheme,
} from "../src/ui/theme/palette.ts";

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
