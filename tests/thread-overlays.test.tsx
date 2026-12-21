import { describe, expect, test } from "bun:test";
import { ScrollBoxRenderable, type Renderable } from "@opentui/core";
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
import { createComponent } from "solid-js";
import { computeSinglePaneLayout } from "../src/ui/paneLayout.ts";
import { SinglePaneShell } from "../src/ui/surfaces/SinglePaneShell.tsx";
import { ThreadSurface } from "../src/ui/surfaces/ThreadSurface.tsx";
import { createVirtualTtyHarness, dumpRenderer } from "./helpers/liveTuiHarness.ts";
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

const LONG_TITLE =
  "Implement comprehensive streaming markdown diff viewer with virtualized worktree branch switching";

function makeVisibleItems(count: number): VisibleItem[] {
  const items: VisibleItem[] = [];
  for (let i = 0; i < count; i++) {
    const isUser = i % 2 === 0;
    items.push({
      sourceThreadId: THREAD_A,
      item: {
        id: `item-${i}`,
        type: isUser ? "user_message" : "assistant_message",
        runId: RUN_A,
        messageId: MessageId.make(`msg-${i}`),
        status: "completed",
        text: isUser
          ? `User message ${i + 1}: verify scrolling and overlays`
          : `Assistant reply ${i + 1}\n\nLine A of block ${i + 1}\n\nLine B of block ${i + 1}`,
        createdAt: NOW,
        updatedAt: NOW,
      } as unknown as OrchestrationV2TurnItem,
    } as VisibleItem);
  }
  return items;
}

function makeThreadRuntime(options?: { readonly itemCount?: number }) {
  const items = makeVisibleItems(options?.itemCount ?? 18);
  const projection = {
    thread: {
      id: THREAD_A,
      projectId: PROJ_1,
      title: LONG_TITLE,
      runtimeMode: "full-access",
      interactionMode: "default",
      modelSelection: {
        instanceId: "claude-code",
        model: "claude-sonnet-4-5-20250929",
        options: { reasoningEffort: "medium" },
      },
      branch: "85-thread-header-statusline-overlays",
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
              title: "spiritledsoftware/t3pane",
              workspaceRoot: "/tmp/t3pane",
            }),
          ],
          threads: [
            makeThreadShell({
              id: THREAD_A,
              projectId: PROJ_1,
              title: LONG_TITLE,
              branch: "85-thread-header-statusline-overlays",
              runtimeMode: "full-access",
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
}

function findScrollBox(root: Renderable): ScrollBoxRenderable | null {
  if (root instanceof ScrollBoxRenderable) return root;
  for (const child of root.getChildren()) {
    const found = findScrollBox(child);
    if (found) return found;
  }
  return null;
}

describe("Mounted ThreadSurface header & statusline layout", () => {
  for (const [cols, rows] of [
    [56, 24],
    [80, 24],
    [100, 38],
    [130, 38],
  ] as const) {
    test(`renders header with >= 1-cell gap (Info visible at 80+) and non-colliding INSERT/NORMAL statusline at ${cols}x${rows}`, async () => {
      const runtime = makeThreadRuntime();
      const h = await createVirtualTtyHarness({
        runtime,
        configureAppState: (appState) => {
          appState.selectThread(ENV_LOCAL, THREAD_A);
        },
      });

      try {
        const mounted = await h.mountWithUi({
          id: `thread-layout-${cols}`,
          kind: "thread",
          cols,
          rows,
          title: "Thread",
          renderChild: () => createComponent(ThreadSurface, { standalone: true }),
        });

        await mounted.waitForText(" INSERT ");
        const insertLines = dumpRenderer(mounted.renderer).split("\n");
        const headerRow = insertLines[0]!;
        const insertStatusRow = insertLines[rows - 1]!;

        // Header checks
        expect(headerRow).toContain("…");
        if (cols >= 80) {
          expect(headerRow).toContain("Diff");
          expect(headerRow).toContain("Files");
          expect(headerRow).toContain("Term");
          expect(headerRow).toContain("Info");
          const ellipsisIdx = headerRow.indexOf("…");
          const diffIdx = headerRow.indexOf("Diff");
          // At least 1-cell space between truncated title ellipsis and Diff action icon
          expect(diffIdx - ellipsisIdx).toBeGreaterThanOrEqual(3);
        }

        // INSERT statusline never collides or clips full-access mid-word
        expect(insertStatusRow).toContain(" INSERT ");
        if (cols >= 100) {
          expect(insertStatusRow).toContain("full-access");
        }
        expect(insertStatusRow).not.toContain("full-acc…");
        expect(insertStatusRow).not.toContain("INSERT?");

        // Switch to NORMAL mode and verify block position + no collision
        mounted.emitKey({ name: "escape" });
        await mounted.waitForText(" NORMAL ");
        const normalLines = dumpRenderer(mounted.renderer).split("\n");
        const normalStatusRow = normalLines[rows - 1]!;

        expect(normalStatusRow).toContain(" NORMAL ");
        expect(normalStatusRow).toContain("[18/18]");
        expect(normalStatusRow).not.toContain("NORMAL?");
        expect(normalStatusRow).not.toContain("full-acc…");
      } finally {
        await h.cleanup();
      }
    });
  }
});

describe("Mounted SinglePaneShell WhichKeyBar anchoring", () => {
  for (const [cols, rows, openRightSplit] of [
    [130, 38, false],
    [100, 38, true],
    [80, 24, false],
  ] as const) {
    test(`opens clean rounded WhichKeyBar via <leader> and g without Sidebar/divider/scrollbar collisions at ${cols}x${rows} (rightSplit=${openRightSplit})`, async () => {
      const runtime = makeThreadRuntime();
      const h = await createVirtualTtyHarness({
        runtime,
        configureAppState: (appState) => {
          appState.selectThread(ENV_LOCAL, THREAD_A);
          appState.setFocusedRegion("main");
          if (openRightSplit) {
            appState.setSingleRightSurface("diff");
          }
        },
      });

      try {
        const mounted = await h.mountWithUi({
          id: `single-shell-wk-${cols}-${openRightSplit}`,
          kind: "single-shell",
          cols,
          rows,
          title: "t3pane",
          renderChild: () => createComponent(SinglePaneShell, {}),
        });

        await mounted.waitForText(" INSERT ");
        // Enter NORMAL mode so <leader> (Space) and g open WhichKeyBar
        mounted.emitKey({ name: "escape" });
        await mounted.waitForText(" NORMAL ");

        const layout = computeSinglePaneLayout({
          terminalWidth: cols,
          sidebarRequested: true,
          hasRightPanel: openRightSplit,
          rightMaximized: false,
        });

        for (const trigger of [
          { name: "space", sequence: " " },
          { name: "g", sequence: "g" },
        ] as const) {
          mounted.emitKey(trigger);
          await mounted.waitForText("╭");

          const lines = dumpRenderer(mounted.renderer).split("\n");
          const topIdx = lines.findIndex((l) => l.includes("╭") && l.includes("╮"));
          const bottomIdx = lines.findIndex((l) => l.includes("╰") && l.includes("╯"));
          expect(topIdx).toBeGreaterThanOrEqual(0);
          expect(bottomIdx).toBeGreaterThan(topIdx);

          const leftCol = lines[topIdx]!.indexOf("╭");
          const rightCol = lines[topIdx]!.indexOf("╮");
          expect(lines[bottomIdx]!.indexOf("╰")).toBe(leftCol);
          expect(lines[bottomIdx]!.indexOf("╯")).toBe(rightCol);

          // Never crosses Sidebar divider
          if (layout.showSidebar) {
            expect(leftCol).toBeGreaterThanOrEqual(layout.sidebarWidth + 1);
          }
          // Never overlaps Thread scrollbar or right-panel divider
          if (openRightSplit) {
            const splitCol = layout.sidebarWidth + layout.mainWidth;
            expect(rightCol).toBeLessThanOrEqual(splitCol - 2);
          } else {
            expect(rightCol).toBe(cols - 3);
          }

          // Cancel Chord Prefix before next trigger
          mounted.emitKey({ name: "escape" });
          await mounted.waitFor(() => !dumpRenderer(mounted.renderer).includes("╭"), {
            description: "WhichKeyBar closes on Escape",
          });
        }
      } finally {
        await h.cleanup();
      }
    });
  }
});

describe("Mounted ThreadSurface ↓ Latest pill vs ToastStack", () => {
  test("renders ↓ Latest and single/multi-line toasts on disjoint rows without clipping Find bar or Header", async () => {
    const runtime = makeThreadRuntime({ itemCount: 24 });
    const h = await createVirtualTtyHarness({
      runtime,
      configureAppState: (appState) => {
        appState.selectThread(ENV_LOCAL, THREAD_A);
      },
    });

    try {
      const mounted = await h.mountWithUi({
        id: "thread-toast-pill",
        kind: "thread",
        cols: 80,
        rows: 24,
        title: "Thread",
        renderChild: () => createComponent(ThreadSurface, { standalone: true }),
      });

      await mounted.waitForText("Line B of block 24");
      const sb = findScrollBox(mounted.renderer.root);
      expect(sb).not.toBeNull();

      // Scroll up to reveal the ↓ Latest pill
      mounted.emitKey({ name: "escape" });
      await mounted.waitForText(" NORMAL ");
      mounted.emitKey({ name: "u", ctrl: true });
      await mounted.waitForText("↓ Latest");

      // Push a multi-line toast and a second toast
      h.appState.pushToast("Line one failed\nLine two details\nLine three stack", "error");
      h.appState.pushToast("Prompt stashed (Ctrl+S to browse stashes)", "success");
      await mounted.waitForText("Line one failed Line two details");
      await mounted.waitForText("Prompt stashed");

      const linesWithToasts = dumpRenderer(mounted.renderer).split("\n");
      const pillRow = linesWithToasts.findIndex((l) => l.includes("↓ Latest"));
      const firstToastRow = linesWithToasts.findIndex((l) => l.includes("Line one failed"));
      const secondToastRow = linesWithToasts.findIndex((l) => l.includes("Prompt stashed"));

      expect(pillRow).toBeGreaterThan(0); // Never overwrites Header on row 0
      expect(firstToastRow).toBeGreaterThan(pillRow);
      // Multi-line toast normalized to 3 rows tall; pill sits cleanly above highest toast card
      expect(firstToastRow - pillRow).toBeGreaterThanOrEqual(4);
      expect(secondToastRow - firstToastRow).toBe(3);

      // Open Find-in-Thread bar (row 1) — ↓ Latest must stay strictly below Find bar
      h.appState.setThreadFindQuery("");
      await mounted.waitForText("· Esc");
      const linesWithFind = dumpRenderer(mounted.renderer).split("\n");
      const findRow = linesWithFind.findIndex((l) => l.includes("· Esc"));
      const pillRowWithFind = linesWithFind.findIndex((l) => l.includes("↓ Latest"));
      expect(findRow).toBe(1);
      expect(pillRowWithFind).toBeGreaterThanOrEqual(3); // top border at row >= 2, never over Find bar
    } finally {
      await h.cleanup();
    }
  });

  test("bounds long toasts inside right split panel in SinglePaneShell so ↓ Latest is never occluded", async () => {
    const runtime = makeThreadRuntime({ itemCount: 24 });
    const h = await createVirtualTtyHarness({
      runtime,
      configureAppState: (appState) => {
        appState.selectThread(ENV_LOCAL, THREAD_A);
        appState.setFocusedRegion("main");
        appState.setSingleRightSurface("diff");
      },
    });

    try {
      const mounted = await h.mountWithUi({
        id: "single-shell-toast-split",
        kind: "single-shell",
        cols: 80,
        rows: 24,
        title: "t3pane",
        renderChild: () => createComponent(SinglePaneShell, {}),
      });

      await mounted.waitForText("Line B of block 24");
      const sb = findScrollBox(mounted.renderer.root);
      expect(sb).not.toBeNull();
      mounted.emitKey({ name: "escape" });
      await mounted.waitForText(" NORMAL ");
      mounted.emitKey({ name: "u", ctrl: true });
      await mounted.waitForText("↓ Latest");

      h.appState.pushToast(
        "Prompt stashed (Ctrl+S to browse stashes) with a very long suffix that would otherwise bleed left",
        "info",
      );
      await mounted.waitForText("Prompt stashed");

      const lines = dumpRenderer(mounted.renderer).split("\n");
      const toastRow = lines.findIndex((l) => l.includes("Prompt stashed"));
      const pillRow = lines.findIndex((l) => l.includes("↓ Latest"));
      expect(toastRow).toBeGreaterThanOrEqual(0);
      expect(pillRow).toBeGreaterThanOrEqual(0);

      // At 80 cols with right split open, layout splits 40/40: toast must start strictly inside right split (>= col 41)
      const toastLeftBorder = lines[toastRow]!.lastIndexOf("│", lines[toastRow]!.indexOf("Prompt stashed"));
      expect(toastLeftBorder).toBeGreaterThanOrEqual(41);
      // Both ↓ Latest and Prompt stashed remain visible simultaneously with zero occlusion
      expect(lines[pillRow]).toContain("↓ Latest");
    } finally {
      await h.cleanup();
    }
  });
});
