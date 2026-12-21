import { describe, expect, test } from "bun:test";
import { ScrollBoxRenderable, type Renderable } from "@opentui/core";
import { testRender } from "@opentui/solid";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";
import { For, createComponent, createSignal } from "solid-js";
import { AutoScrollBox } from "../src/ui/components/Primitives.tsx";
import { OverlaySurface } from "../src/ui/surfaces/OverlaySurface.tsx";
import { PreviewSurface } from "../src/ui/surfaces/PreviewSurface.tsx";
import { SidebarSurface } from "../src/ui/surfaces/SidebarSurface.tsx";
import { ThreadSurface } from "../src/ui/surfaces/ThreadSurface.tsx";
import { createVirtualTtyHarness } from "./helpers/liveTuiHarness.ts";
import {
  createStubRuntime,
  makeProjectShell,
  makeShellSnapshot,
  makeThreadShell,
} from "./helpers/mockRuntime.ts";

const ENV_LOCAL = EnvironmentId.make("env-local");
const PROJ_1 = ProjectId.make("proj-1");
const THREAD_A = ThreadId.make("thread-a");
const RUN_A = RunId.make("run-a");
const NOW = DateTime.makeUnsafe("2026-12-20T12:00:00.000Z");

type VisibleItem = OrchestrationV2ThreadProjection["visibleTurnItems"][number];

function hasRightEdgeScrollbar(frame: string): boolean {
  const lines = frame.split("\n");
  return lines.some((line) => {
    const trimmedEnd = line.replace(/ +$/, "");
    const lastChar = trimmedEnd.at(-1);
    return lastChar === "█" || lastChar === "▀" || lastChar === "▄";
  });
}

function findScrollBoxes(root: Renderable): ScrollBoxRenderable[] {
  const found: ScrollBoxRenderable[] = [];
  const visit = (node: Renderable) => {
    if (node instanceof ScrollBoxRenderable) {
      found.push(node);
    }
    for (const child of node.getChildren()) {
      visit(child);
    }
  };
  visit(root);
  return found;
}

function makeVisibleItems(count: number): VisibleItem[] {
  const items: VisibleItem[] = [];
  for (let i = 0; i < count; i++) {
    items.push({
      sourceThreadId: THREAD_A,
      item: {
        id: `item-${i}`,
        type: i % 2 === 0 ? "user_message" : "assistant_message",
        runId: RUN_A,
        messageId: MessageId.make(`msg-${i}`),
        status: "completed",
        text: `Message ${i + 1}\n\nLine detail ${i + 1}`,
        createdAt: NOW,
        updatedAt: NOW,
      } as unknown as OrchestrationV2TurnItem,
    } as VisibleItem);
  }
  return items;
}

describe("AutoScrollBox overflow-aware scrollbar visibility", () => {
  test("hides vertical scrollbar on empty, short, and exact-fit lists; shows on overflow and updates on growth/shrink", async () => {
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
      expect(hasRightEdgeScrollbar(harness.captureCharFrame())).toBe(false);

      // Short list (3 rows in 6-row viewport)
      setCount(3);
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(false);
      expect(hasRightEdgeScrollbar(harness.captureCharFrame())).toBe(false);

      // Exact fit (6 rows in 6-row viewport)
      setCount(6);
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(false);
      expect(hasRightEdgeScrollbar(harness.captureCharFrame())).toBe(false);

      // Overflow (12 rows in 6-row viewport)
      setCount(12);
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(true);
      expect(sbRef!.scrollHeight).toBeGreaterThan(sbRef!.viewport.height);
      expect(hasRightEdgeScrollbar(harness.captureCharFrame())).toBe(true);

      // Shrink back to short list (4 rows in 6-row viewport)
      setCount(4);
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(false);
      expect(hasRightEdgeScrollbar(harness.captureCharFrame())).toBe(false);

      // Shrink back to empty list
      setCount(0);
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(false);
      expect(hasRightEdgeScrollbar(harness.captureCharFrame())).toBe(false);
    } finally {
      harness.renderer.destroy();
    }
  });

  test("toggles vertical scrollbar visibility accurately on viewport resize", async () => {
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

      // Resize to exact fit (5 rows)
      harness.resize(30, 5);
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(false);

      // Resize smaller (3 rows -> overflows)
      harness.resize(30, 3);
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(true);
      expect(sbRef!.scrollHeight).toBeGreaterThan(sbRef!.viewport.height);

      // Resize larger again (10 rows -> fits)
      harness.resize(30, 10);
      await harness.renderOnce();
      expect(sbRef!.verticalScrollBar.visible).toBe(false);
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
});

describe("Surface and Overlay scrollbar visibility integration", () => {
  test("SidebarSurface hides vertical scrollbar for short lists and shows it when overflowing or resized small", async () => {
    const project = makeProjectShell({
      id: PROJ_1,
      title: "t3pane",
      workspaceRoot: "/repo/t3pane",
    });
    const shortThreads = [
      makeThreadShell({ id: THREAD_A, projectId: PROJ_1, title: "Short thread 1" }),
      makeThreadShell({ id: ThreadId.make("thread-b"), projectId: PROJ_1, title: "Short thread 2" }),
    ];
    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          snapshot: makeShellSnapshot({ projects: [project], threads: shortThreads }),
        },
      ],
    });

    const h = await createVirtualTtyHarness({ runtime });

    try {
      const mounted = await h.mountWithUi({
        id: "sidebar-auto-sb",
        kind: "sidebar",
        cols: 34,
        rows: 24,
        title: "Sidebar",
        renderChild: () => createComponent(SidebarSurface, { focused: true, standalone: true }),
      });

      await mounted.waitForText("Short thread 1");
      const scrollboxes = findScrollBoxes(mounted.renderer.root);
      expect(scrollboxes.length).toBe(1);
      expect(scrollboxes[0]!.verticalScrollBar.visible).toBe(false);

      // Resize very short so the sidebar rows overflow
      mounted.resize(34, 6);
      await mounted.waitFor(() => scrollboxes[0]!.verticalScrollBar.visible === true);
      expect(scrollboxes[0]!.verticalScrollBar.visible).toBe(true);

      // Resize back tall so content fits again
      mounted.resize(34, 24);
      await mounted.waitFor(() => scrollboxes[0]!.verticalScrollBar.visible === false);
      expect(scrollboxes[0]!.verticalScrollBar.visible).toBe(false);
    } finally {
      await h.cleanup();
    }
  });

  test("ThreadSurface hides vertical scrollbar for a short transcript and shows it for an overflowing transcript", async () => {
    const makeRuntimeForCount = (itemCount: number) => {
      const items = makeVisibleItems(itemCount);
      const projection = {
        thread: {
          id: THREAD_A,
          projectId: PROJ_1,
          title: "Short thread test",
          runtimeMode: "full-access",
          interactionMode: "default",
          modelSelection: {
            instanceId: "claude-code",
            model: "claude-sonnet-4-5-20250929",
            options: { reasoningEffort: "medium" },
          },
          branch: "main",
          worktreePath: null,
          activeProviderThreadId: null,
          createdAt: NOW,
          updatedAt: NOW,
        },
        runs: [
          {
            id: RUN_A,
            status: "completed",
            requestedAt: NOW,
            startedAt: NOW,
            completedAt: NOW,
          },
        ],
        messages: [],
        turnItems: items.map((entry) => entry.item),
        visibleTurnItems: items,
        activities: [],
        subagents: [],
        providerThreads: [],
        providerSessions: [],
        providerTurns: [],
        approvals: [],
        userInputRequests: [],
        checkpoints: [],
        checkpointScopes: [],
      } as unknown as OrchestrationV2ThreadProjection;

      const detailAtom = Atom.make({ projection });
      const visibleItemsAtom = Atom.make<VisibleItem[]>(items);

      return createStubRuntime({
        environments: [
          {
            environmentId: ENV_LOCAL,
            snapshot: makeShellSnapshot({
              projects: [
                makeProjectShell({
                  id: PROJ_1,
                  title: "t3pane",
                  workspaceRoot: "/repo/t3pane",
                }),
              ],
              threads: [
                makeThreadShell({
                  id: THREAD_A,
                  projectId: PROJ_1,
                  title: "Short thread test",
                  latestRunId: RUN_A,
                  latestRunStartedAt: NOW,
                }),
              ],
            }),
          },
        ],
        threadDetails: {
          threadAtom: (_ref: ScopedThreadRef) => detailAtom,
          isolatedTimelineVisibleTurnItemsAtom: (_ref: ScopedThreadRef) => visibleItemsAtom,
        },
      });
    };

    // Short transcript (1 message in 32-row terminal) -> hidden scrollbar
    const shortH = await createVirtualTtyHarness({
      runtime: makeRuntimeForCount(1),
      configureAppState: (appState) => {
        appState.selectThread(ENV_LOCAL, THREAD_A);
      },
    });
    try {
      const mounted = await shortH.mountWithUi({
        id: "thread-short-sb",
        kind: "thread",
        cols: 100,
        rows: 32,
        title: "Thread",
        renderChild: () => createComponent(ThreadSurface, { focused: true, standalone: true }),
      });
      await mounted.waitForText("Message 1");
      const scrollboxes = findScrollBoxes(mounted.renderer.root);
      expect(scrollboxes.length).toBe(1);
      expect(scrollboxes[0]!.verticalScrollBar.visible).toBe(false);
    } finally {
      await shortH.cleanup();
    }

    // Overflowing transcript (20 messages in 24-row terminal) -> visible scrollbar
    const longH = await createVirtualTtyHarness({
      runtime: makeRuntimeForCount(20),
      configureAppState: (appState) => {
        appState.selectThread(ENV_LOCAL, THREAD_A);
      },
    });
    try {
      const mounted = await longH.mountWithUi({
        id: "thread-long-sb",
        kind: "thread",
        cols: 100,
        rows: 24,
        title: "Thread",
        renderChild: () => createComponent(ThreadSurface, { focused: true, standalone: true }),
      });
      await mounted.waitForText("Message 20");
      const scrollboxes = findScrollBoxes(mounted.renderer.root);
      expect(scrollboxes.length).toBe(1);
      expect(scrollboxes[0]!.verticalScrollBar.visible).toBe(true);
    } finally {
      await longH.cleanup();
    }
  });

  test("OverlaySurface short pickers (effort picker and empty filter state) hide vertical scrollbars", async () => {
    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          snapshot: makeShellSnapshot({
            projects: [
              makeProjectShell({
                id: PROJ_1,
                title: "t3pane",
                workspaceRoot: "/repo/t3pane",
              }),
            ],
            threads: [
              makeThreadShell({
                id: THREAD_A,
                projectId: PROJ_1,
                title: "Alpha thread",
              }),
            ],
          }),
        },
      ],
    });

    const h = await createVirtualTtyHarness({
      runtime,
      configureAppState: (appState) => {
        appState.setOverlay({ kind: "effort-picker" });
      },
    });

    try {
      const mounted = await h.mountWithUi({
        id: "overlay-auto-sb",
        kind: "overlay",
        cols: 100,
        rows: 28,
        title: "Overlay",
        renderChild: () => createComponent(OverlaySurface, { standalone: true }),
      });

      await mounted.waitFor(() => findScrollBoxes(mounted.renderer.root).length > 0);
      const effortScrollboxes = findScrollBoxes(mounted.renderer.root);
      for (const sb of effortScrollboxes) {
        expect(sb.verticalScrollBar.visible).toBe(false);
      }

      // Switch to thread switcher -> short 1-item list + preview have hidden scrollbars
      h.appState.setOverlay({ kind: "thread-switcher" });
      await mounted.waitForText("Alpha thread");
      const pickerScrollboxes = findScrollBoxes(mounted.renderer.root);
      expect(pickerScrollboxes.length).toBeGreaterThan(0);
      for (const sb of pickerScrollboxes) {
        expect(sb.verticalScrollBar.visible).toBe(false);
      }

      // Switch to file picker (empty filter/workspace state) -> hidden scrollbars
      h.appState.setOverlay({ kind: "file-picker" });
      await mounted.waitForText("0/0");
      const emptyScrollboxes = findScrollBoxes(mounted.renderer.root);
      expect(emptyScrollboxes.length).toBeGreaterThan(0);
      for (const sb of emptyScrollboxes) {
        expect(sb.verticalScrollBar.visible).toBe(false);
      }
    } finally {
      await h.cleanup();
    }
  });

  test("secondary Surface (PreviewSurface) hides vertical scrollbar when empty/short", async () => {
    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          snapshot: makeShellSnapshot({
            projects: [
              makeProjectShell({
                id: PROJ_1,
                title: "t3pane",
                workspaceRoot: "/repo/t3pane",
              }),
            ],
            threads: [
              makeThreadShell({
                id: THREAD_A,
                projectId: PROJ_1,
                title: "Alpha thread",
              }),
            ],
          }),
        },
      ],
    });

    const h = await createVirtualTtyHarness({ runtime });

    try {
      const mounted = await h.mountWithUi({
        id: "preview-auto-sb",
        kind: "preview",
        cols: 100,
        rows: 26,
        title: "Preview",
        renderChild: () => createComponent(PreviewSurface, { focused: true, standalone: true }),
      });

      await mounted.waitForText("Active Browser Previews");
      const scrollboxes = findScrollBoxes(mounted.renderer.root);
      expect(scrollboxes.length).toBe(1);
      expect(scrollboxes[0]!.verticalScrollBar.visible).toBe(false);
    } finally {
      await h.cleanup();
    }
  });
});
