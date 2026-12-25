import { describe, expect, test } from "bun:test";
import { ScrollBoxRenderable } from "@opentui/core";
import { testRender } from "@opentui/solid";
import { For, createSignal } from "solid-js";
import { AutoScrollBox, type AutoScrollBoxProps } from "../src/ui/components/Primitives.tsx";

const SCROLLBAR_GLYPH_RE = /[█▀▄]/;

/**
 * Checks the full rendered frame for OpenTUI scrollbar thumb glyphs (`█`, `▀`, `▄`),
 * catching both right-edge scrollbars and border-adjacent scrollbars (e.g. `█│` in split overlays).
 */
function hasScrollbarGlyph(frame: string): boolean {
  return SCROLLBAR_GLYPH_RE.test(frame);
}

/**
 * Extracts the character column at `col` across every row of a rendered frame so tests
 * can assert rendered scrollbar thumb position and length updates.
 */
function readColumn(frame: string, col: number): string {
  return frame
    .split("\n")
    .map((line) => line[col] ?? " ")
    .join("");
}

describe("AutoScrollBox overflow-aware scrollbar visibility", () => {
  test("hides vertical scrollbar on empty, short, and exact-fit lists; shows on overflow and updates thumb on scroll/growth/shrink", async () => {
    let sbRef: ScrollBoxRenderable | undefined;
    const [count, setCount] = createSignal(0);

    const harness = await testRender(
      () => (
        <AutoScrollBox
          ref={(el) => {
            sbRef = el;
          }}
          width="100%"
          height="100%"
        >
          <For each={Array.from({ length: count() }, (_, i) => i)}>
            {(i) => <text>{`Row ${i + 1}`}</text>}
          </For>
        </AutoScrollBox>
      ),
      { width: 30, height: 6 },
    );

    try {
      // Empty list
      await harness.renderOnce();
      expect(sbRef).toBeDefined();
      expect(sbRef!.verticalScrollBar.visible).toBe(false);
      expect(hasScrollbarGlyph(harness.captureCharFrame())).toBe(false);

      // Short list (3 rows in 6-row viewport)
      setCount(3);
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(false);
      expect(hasScrollbarGlyph(harness.captureCharFrame())).toBe(false);

      // Exact fit (6 rows in 6-row viewport)
      setCount(6);
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(false);
      expect(hasScrollbarGlyph(harness.captureCharFrame())).toBe(false);

      // Overflow (12 rows in 6-row viewport) -> thumb appears at top of right column
      setCount(12);
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(true);
      expect(sbRef!.scrollHeight).toBeGreaterThan(sbRef!.viewport.height);
      const topThumbCol = readColumn(harness.captureCharFrame(), 29);
      expect(hasScrollbarGlyph(topThumbCol)).toBe(true);

      // Scrolling to bottom moves the rendered thumb downward
      sbRef!.scrollTo(sbRef!.scrollHeight);
      await harness.renderOnce();
      const bottomThumbCol = readColumn(harness.captureCharFrame(), 29);
      expect(hasScrollbarGlyph(bottomThumbCol)).toBe(true);
      expect(bottomThumbCol).not.toBe(topThumbCol);

      // Growing content further (12 -> 40 rows) updates thumb length at top
      sbRef!.scrollTo(0);
      setCount(40);
      await harness.renderOnce();
      const tallTopThumbCol = readColumn(harness.captureCharFrame(), 29);
      expect(hasScrollbarGlyph(tallTopThumbCol)).toBe(true);
      expect(tallTopThumbCol).not.toBe(topThumbCol);

      // Shrink back to short list (4 rows in 6-row viewport)
      setCount(4);
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(false);
      expect(hasScrollbarGlyph(harness.captureCharFrame())).toBe(false);

      // Shrink back to empty list
      setCount(0);
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(false);
      expect(hasScrollbarGlyph(harness.captureCharFrame())).toBe(false);
    } finally {
      harness.renderer.destroy();
    }
  });

  test("toggles vertical scrollbar visibility and rendered glyphs accurately on viewport resize", async () => {
    let sbRef: ScrollBoxRenderable | undefined;

    const harness = await testRender(
      () => (
        <AutoScrollBox
          ref={(el) => {
            sbRef = el;
          }}
          width="100%"
          height="100%"
        >
          <For each={[1, 2, 3, 4, 5]}>
            {(i) => <text>{`Item ${i}`}</text>}
          </For>
        </AutoScrollBox>
      ),
      { width: 30, height: 8 },
    );

    try {
      // 5 items fit in 8 rows
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(false);
      expect(hasScrollbarGlyph(harness.captureCharFrame())).toBe(false);

      // Resize to exact fit (5 rows)
      harness.resize(30, 5);
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(false);
      expect(hasScrollbarGlyph(harness.captureCharFrame())).toBe(false);

      // Resize smaller (3 rows -> overflows)
      harness.resize(30, 3);
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(true);
      expect(sbRef!.scrollHeight).toBeGreaterThan(sbRef!.viewport.height);
      expect(hasScrollbarGlyph(harness.captureCharFrame())).toBe(true);

      // Resize larger again (10 rows -> fits)
      harness.resize(30, 10);
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(false);
      expect(hasScrollbarGlyph(harness.captureCharFrame())).toBe(false);
    } finally {
      harness.renderer.destroy();
    }
  });

  test("remains stable without layout oscillation when wrapped content sits at the viewport boundary", async () => {
    let sbRef: ScrollBoxRenderable | undefined;
    const [lines, setLines] = createSignal(3);
    const exactWidthLine = "a".repeat(20);

    const harness = await testRender(
      () => (
        <AutoScrollBox
          ref={(el) => {
            sbRef = el;
          }}
          width="100%"
          height="100%"
        >
          <For each={Array.from({ length: lines() }, (_, i) => i)}>
            {() => <text>{exactWidthLine}</text>}
          </For>
        </AutoScrollBox>
      ),
      { width: 20, height: 3 },
    );

    try {
      // 3 lines of 20 chars fit in 20x3 when scrollbar is hidden
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(false);
      expect(sbRef!.viewport.width).toBe(20);

      // Repeated frames stay stable (no oscillation)
      for (let i = 0; i < 4; i++) {
        await harness.renderOnce();
        expect(sbRef!.verticalScrollBar.visible).toBe(false);
      }

      // Grow to 4 lines -> overflows, scrollbar appears
      setLines(4);
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(true);
      for (let i = 0; i < 4; i++) {
        await harness.renderOnce();
        expect(sbRef!.verticalScrollBar.visible).toBe(true);
      }

      // Shrink back to 3 lines -> stays stable across frames without oscillating
      setLines(3);
      await harness.renderOnce();
      const boundaryState = sbRef!.verticalScrollBar.visible;
      for (let i = 0; i < 4; i++) {
        await harness.renderOnce();
        expect(sbRef!.verticalScrollBar.visible).toBe(boundaryState);
      }

      // Shrink to 1 line (fits even at 19 cols) -> scrollbar hides and restores full 20-col width
      setLines(1);
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(false);
      expect(sbRef!.viewport.width).toBe(20);
      for (let i = 0; i < 4; i++) {
        await harness.renderOnce();
        expect(sbRef!.verticalScrollBar.visible).toBe(false);
      }
    } finally {
      harness.renderer.destroy();
    }
  });

  test("preserves verticalScrollbarOptions.onChange, viewport/content onSizeChange, and stickyScroll", async () => {
    let sbRef: ScrollBoxRenderable | undefined;
    let scrollChanges = 0;
    let viewportResizes = 0;
    let contentResizes = 0;
    const [count, setCount] = createSignal(4);

    const harness = await testRender(
      () => (
        <AutoScrollBox
          ref={(el) => {
            sbRef = el;
          }}
          width="100%"
          height="100%"
          stickyScroll={true}
          stickyStart="bottom"
          verticalScrollbarOptions={{
            onChange: () => {
              scrollChanges++;
            },
          }}
          viewportOptions={{
            onSizeChange: () => {
              viewportResizes++;
            },
          }}
          contentOptions={{
            onSizeChange: () => {
              contentResizes++;
            },
          }}
        >
          <For each={Array.from({ length: count() }, (_, i) => i)}>
            {(i) => <text>{`Message ${i + 1}`}</text>}
          </For>
        </AutoScrollBox>
      ),
      { width: 30, height: 6 },
    );

    try {
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(false);

      setCount(20);
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(true);
      expect(sbRef!.scrollTop).toBeGreaterThan(0);
      expect(contentResizes).toBeGreaterThan(0);

      sbRef!.scrollTo(0);
      await harness.renderOnce();
      expect(scrollChanges).toBeGreaterThan(0);

      harness.resize(30, 8);
      await harness.renderOnce();
      expect(viewportResizes).toBeGreaterThan(0);
    } finally {
      harness.renderer.destroy();
    }
  });

  test("strips runtime visible overrides on verticalScrollbarOptions/scrollbarOptions and resets horizontal scrollbar on reactive scrollX false -> true", async () => {
    let sbRef: ScrollBoxRenderable | undefined;
    const [scrollX, setScrollX] = createSignal(false);

    // Simulate an untyped runtime caller trying to force visible: true
    const forcedVertical = { visible: true } as unknown as AutoScrollBoxProps["verticalScrollbarOptions"];
    const forcedShared = { visible: true } as unknown as AutoScrollBoxProps["scrollbarOptions"];

    const harness = await testRender(
      () => (
        <AutoScrollBox
          ref={(el) => {
            sbRef = el;
          }}
          width="100%"
          height="100%"
          scrollX={scrollX()}
          scrollbarOptions={forcedShared}
          verticalScrollbarOptions={forcedVertical}
        >
          <box width={60} height={1}>
            <text wrapMode="none">{"x".repeat(60)}</text>
          </box>
        </AutoScrollBox>
      ),
      { width: 20, height: 5 },
    );

    try {
      // With scrollX=false and 1 line of content, both scrollbars stay hidden even with runtime visible:true overrides
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(false);
      expect(sbRef!.horizontalScrollBar.visible).toBe(false);
      expect(hasScrollbarGlyph(harness.captureCharFrame())).toBe(false);

      // Toggling scrollX false -> true restores auto horizontal scrollbar visibility for wide content
      setScrollX(true);
      await harness.renderOnce();
      expect(sbRef!.scrollX).toBe(true);
      expect(sbRef!.horizontalScrollBar.visible).toBe(true);
      expect(sbRef!.verticalScrollBar.visible).toBe(false);
    } finally {
      harness.renderer.destroy();
    }
  });
});
