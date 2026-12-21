import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { createSignal } from "solid-js";
import { compileKeybindingTable, createTuiKeyContext } from "../src/state/keybindings.ts";
import { ToastStack } from "../src/ui/components/Primitives.tsx";
import { T3UiContext, type T3UiContextValue } from "../src/ui/context.tsx";
import {
  computeJumpToLatestBottomOffset,
  computeSinglePaneLayout,
  computeWhichKeyAnchor,
} from "../src/ui/paneLayout.ts";
import { UNICODE_ICONS } from "../src/ui/theme/icons.ts";
import { resolveTuiTheme } from "../src/ui/theme/palette.ts";

function makeMockUiContext(options: {
  readonly pendingChords?: ReadonlyArray<string>;
  readonly toasts?: ReadonlyArray<{
    readonly id: string;
    readonly level: "info" | "success" | "warning" | "error";
    readonly message: string;
  }>;
}): T3UiContextValue {
  const theme = resolveTuiTheme("t3-code", "dark");
  const compiled = compileKeybindingTable([], "space").rules;
  const [pending] = createSignal(options.pendingChords ?? []);
  const [toasts] = createSignal(options.toasts ?? []);

  return {
    theme: () => theme,
    icons: () => UNICODE_ICONS,
    pendingChords: pending,
    evaluateWhenContext: () =>
      createTuiKeyContext(
        {
          normalMode: true,
          threadFocus: true,
          singlePane: true,
        },
        "space",
      ),
    appState: {
      toasts,
      compiledKeybindings: () => compiled,
      tuiSettings: () => ({ leaderKey: "space" }),
    },
  } as unknown as T3UiContextValue;
}

describe("WhichKeyBar single-pane anchoring", () => {
  for (const [width, height, expectedSidebar] of [
    [130, 38, 30],
    [80, 24, 24],
  ] as const) {
    test(`renders clean rounded frame without colliding with Sidebar dividers or Thread scrollbar at ${width}x${height}`, async () => {
      const ui = makeMockUiContext({ pendingChords: ["space"] });
      const layout = computeSinglePaneLayout({
        terminalWidth: width,
        sidebarRequested: true,
        hasRightPanel: false,
        rightMaximized: false,
      });
      const anchor = computeWhichKeyAnchor({
        containerWidth: width,
        layout,
        focusedRegion: "main",
      });

      const setup = await testRender(
        () => (
          <T3UiContext.Provider value={ui}>
            <box flexDirection="row" width="100%" height="100%">
              {/* Simulated Sidebar with right vertical divider and bottom top-hairline footer */}
              <box
                width={layout.sidebarWidth}
                height="100%"
                flexDirection="column"
                border={["right"]}
                borderColor="#555555"
              >
                <box flexGrow={1} />
                <box height={2} border={["top"]} borderColor="#555555">
                  <text>Footer</text>
                </box>
              </box>
              {/* Simulated Thread pane with rightmost vertical scrollbar column */}
              <box width={layout.mainWidth} height="100%" flexDirection="row">
                <box flexGrow={1} />
                <box width={1} height="100%">
                  <text>█</text>
                </box>
              </box>
              <ToastStack whichKeyAnchor={anchor} />
            </box>
          </T3UiContext.Provider>
        ),
        { width, height },
      );

      try {
        await setup.renderOnce();
        const lines = setup.captureCharFrame().split("\n");

        // Locate WhichKeyBar top & bottom rounded border rows
        const topRowIdx = lines.findIndex((line) => line.includes("╭") && line.includes("╮"));
        const bottomRowIdx = lines.findIndex((line) => line.includes("╰") && line.includes("╯"));
        expect(topRowIdx).toBeGreaterThanOrEqual(0);
        expect(bottomRowIdx).toBeGreaterThan(topRowIdx);

        const topRow = lines[topRowIdx]!;
        const bottomRow = lines[bottomRowIdx]!;
        const leftCornerCol = topRow.indexOf("╭");
        const rightCornerCol = topRow.indexOf("╮");

        // Starts strictly to the right of the Sidebar border (at expectedSidebar - 1)
        expect(leftCornerCol).toBe(expectedSidebar + 1);
        expect(bottomRow.indexOf("╰")).toBe(leftCornerCol);

        // Ends at least 2 cells left of viewport right edge (clearing the rightmost scrollbar column)
        expect(rightCornerCol).toBe(width - 3);
        expect(bottomRow.indexOf("╯")).toBe(rightCornerCol);

        // Sidebar's bottom horizontal divider on row height - 2 remains intact up to the Sidebar border
        const sidebarDividerRow = lines[height - 2]!;
        expect(sidebarDividerRow[0]).toBe("─");
        expect(sidebarDividerRow[expectedSidebar - 1]).not.toBe("╰");
        expect(sidebarDividerRow[expectedSidebar - 1]).not.toBe("╭");
      } finally {
        await setup.dispose();
      }
    });
  }
});

describe("Floating Jump-to-Latest pill vs ToastStack", () => {
  test("renders both the toast card and ↓ Latest pill on disjoint rows without visual overlap", async () => {
    const ui = makeMockUiContext({
      toasts: [{ id: "t1", level: "success", message: "Copied message to clipboard" }],
    });
    const width = 80;
    const height = 24;
    const pillBottom = computeJumpToLatestBottomOffset({
      toastCount: 1,
      composerLines: 1,
      isLinkedReadOnly: false,
      viewportHeight: height,
      toastOverlapsThread: true,
    });

    const setup = await testRender(
      () => (
        <T3UiContext.Provider value={ui}>
          <box position="relative" flexDirection="column" width="100%" height="100%">
            {/* Header (1 row) */}
            <box height={1} flexShrink={0}>
              <text>Header</text>
            </box>
            {/* Transcript container with floating ↓ Latest pill */}
            <box position="relative" flexGrow={1} width="100%">
              <box
                position="absolute"
                right={2}
                bottom={pillBottom}
                zIndex={40}
                border={true}
                borderStyle="rounded"
                paddingLeft={1}
                paddingRight={1}
              >
                <text wrapMode="none">↓ Latest (12/22) · G</text>
              </box>
            </box>
            {/* Composer dock (2 rows: top border + 1 line) */}
            <box height={2} flexShrink={0} border={["top"]}>
              <text>Composer</text>
            </box>
            {/* Statusline (1 row) */}
            <box height={1} flexShrink={0}>
              <text>Status</text>
            </box>
            <ToastStack />
          </box>
        </T3UiContext.Provider>
      ),
      { width, height },
    );

    try {
      await setup.renderOnce();
      const lines = setup.captureCharFrame().split("\n");

      const pillRow = lines.findIndex((line) => line.includes("↓ Latest (12/22) · G"));
      const toastRow = lines.findIndex((line) => line.includes("Copied message to clipboard"));

      expect(pillRow).toBeGreaterThanOrEqual(0);
      expect(toastRow).toBeGreaterThanOrEqual(0);
      // Both cards are 3 rows tall (border + text + border), so centers must be >= 4 rows apart (leaving >= 1 gap row)
      expect(toastRow - pillRow).toBeGreaterThanOrEqual(4);
    } finally {
      await setup.dispose();
    }
  });
});
