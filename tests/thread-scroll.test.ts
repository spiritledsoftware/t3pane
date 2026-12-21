import { describe, expect, test } from "bun:test";
import { ScrollBoxRenderable, type Renderable } from "@opentui/core";
import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import {
  ApprovalRequestId,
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
import { AsyncResult, Atom } from "effect/reactivity";
import { createComponent } from "solid-js";
import { isLocalUiSlashCommand } from "../src/ui/context.tsx";
import { ThreadSurface } from "../src/ui/surfaces/ThreadSurface.tsx";
import {
  isTranscriptScrolledAboveBottom,
  resolveBlockCursorOnTimelineChange,
} from "../src/ui/thread/timeline.ts";
import { createVirtualTtyHarness } from "./helpers/liveTuiHarness.ts";
import {
  createStubRuntime,
  makeProjectShell,
  makeRuntimeCommand,
  makeShellSnapshot,
  makeThreadShell,
} from "./helpers/mockRuntime.ts";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");
const PROJ_1 = ProjectId.make("proj-1");
const THREAD_A = ThreadId.make("thread-a");
const THREAD_B = ThreadId.make("thread-b");
const RUN_A = RunId.make("run-a");
const RUN_B = RunId.make("run-b");
const NOW = DateTime.makeUnsafe("2026-12-20T12:00:00.000Z");

type VisibleItem = OrchestrationV2ThreadProjection["visibleTurnItems"][number];

function makeAssistantItem(
  threadId: ThreadId,
  runId: RunId,
  id: string,
  text: string,
  status: "running" | "completed" = "running",
): VisibleItem {
  const item = {
    id,
    type: "assistant_message",
    runId,
    messageId: MessageId.make(`msg-${id}`),
    status,
    text,
    createdAt: NOW,
    updatedAt: NOW,
  } as unknown as OrchestrationV2TurnItem;
  return {
    sourceThreadId: threadId,
    item,
  } as VisibleItem;
}

function makeUserItem(threadId: ThreadId, runId: RunId, id: string, text: string): VisibleItem {
  const item = {
    id,
    type: "user_message",
    runId,
    messageId: MessageId.make(`msg-${id}`),
    status: "completed",
    text,
    createdAt: NOW,
    updatedAt: NOW,
  } as unknown as OrchestrationV2TurnItem;
  return {
    sourceThreadId: threadId,
    item,
  } as VisibleItem;
}

function makeReasoningItem(
  threadId: ThreadId,
  runId: RunId,
  id: string,
  text: string,
  status: "running" | "completed" = "running",
): VisibleItem {
  const item = {
    id,
    type: "reasoning",
    runId,
    status,
    text,
    createdAt: NOW,
    updatedAt: NOW,
  } as unknown as OrchestrationV2TurnItem;
  return {
    sourceThreadId: threadId,
    item,
  } as VisibleItem;
}

function makeCommandWorkItem(
  threadId: ThreadId,
  runId: RunId,
  id: string,
  command: string,
  status: "running" | "completed" = "running",
): VisibleItem {
  const item = {
    id,
    type: "command_execution",
    runId,
    status,
    command,
    input: command,
    createdAt: NOW,
    updatedAt: NOW,
  } as unknown as OrchestrationV2TurnItem;
  return {
    sourceThreadId: threadId,
    item,
  } as VisibleItem;
}

function makeStreamingProjection(
  threadId: ThreadId,
  runId: RunId,
  items: ReadonlyArray<VisibleItem>,
  status: "running" | "completed" = "running",
): OrchestrationV2ThreadProjection {
  return {
    thread: {
      id: threadId,
      projectId: PROJ_1,
      title: `Thread ${threadId}`,
      runtimeMode: "auto",
      interactionMode: "default",
      modelSelection: null,
      branch: "main",
      worktreePath: null,
      activeProviderThreadId: null,
      createdAt: NOW,
      updatedAt: NOW,
    },
    runs: [
      {
        id: runId,
        status,
        requestedAt: NOW,
        startedAt: NOW,
        completedAt: status === "completed" ? NOW : null,
      },
    ],
    messages: [],
    turnItems: items.map((entry) => entry.item),
    visibleTurnItems: [...items],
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
}

function findScrollBox(root: Renderable): ScrollBoxRenderable | null {
  if (root instanceof ScrollBoxRenderable) return root;
  for (const child of root.getChildren()) {
    const found = findScrollBox(child);
    if (found) return found;
  }
  return null;
}

function linesText(prefix: string, count: number): string {
  return Array.from({ length: count }, (_, i) => `${prefix}-line-${i + 1}`).join("\n\n");
}

function isAtBottom(sb: ScrollBoxRenderable): boolean {
  const maxTop = Math.max(0, sb.scrollHeight - sb.viewport.height);
  return maxTop > 0 && sb.scrollTop >= maxTop - 0.5;
}

describe("transcript scroll helpers", () => {
  test("isTranscriptScrolledAboveBottom detects even 1-row upward scroll while absorbing float epsilon", () => {
    expect(isTranscriptScrolledAboveBottom(0, 8, 10)).toBe(false);
    expect(isTranscriptScrolledAboveBottom(0, 10, 10)).toBe(false);
    expect(isTranscriptScrolledAboveBottom(20, 30, 10)).toBe(false);
    expect(isTranscriptScrolledAboveBottom(19.9, 30, 10)).toBe(false);
    expect(isTranscriptScrolledAboveBottom(19, 30, 10)).toBe(true);
    expect(isTranscriptScrolledAboveBottom(0, 11, 10)).toBe(true);
    expect(isTranscriptScrolledAboveBottom(1, 11, 10)).toBe(false);
  });

  test("resolveBlockCursorOnTimelineChange follows tail when at bottom and preserves manual selection", () => {
    // Initial transcript load jumps cursor to latest block
    expect(
      resolveBlockCursorOnTimelineChange({
        currentCursor: 0,
        prevLength: 0,
        nextLength: 6,
        scrolledAboveBottom: false,
      }),
    ).toBe(5);

    // Appending while at tail and at bottom follows newly streamed block
    expect(
      resolveBlockCursorOnTimelineChange({
        currentCursor: 5,
        prevLength: 6,
        nextLength: 7,
        scrolledAboveBottom: false,
      }),
    ).toBe(6);

    // Appending while user moved cursor up preserves inspected block
    expect(
      resolveBlockCursorOnTimelineChange({
        currentCursor: 2,
        prevLength: 6,
        nextLength: 7,
        scrolledAboveBottom: false,
      }),
    ).toBe(2);

    // Appending while user scrolled above bottom does not jump cursor
    expect(
      resolveBlockCursorOnTimelineChange({
        currentCursor: 5,
        prevLength: 6,
        nextLength: 7,
        scrolledAboveBottom: true,
      }),
    ).toBe(5);

    // Shrinking clamps cursor within bounds
    expect(
      resolveBlockCursorOnTimelineChange({
        currentCursor: 8,
        prevLength: 9,
        nextLength: 3,
        scrolledAboveBottom: false,
      }),
    ).toBe(2);
    expect(
      resolveBlockCursorOnTimelineChange({
        currentCursor: 2,
        prevLength: 3,
        nextLength: 0,
        scrolledAboveBottom: false,
      }),
    ).toBe(0);
  });

  test("isLocalUiSlashCommand matches local UI slash commands without matching normal prompts", () => {
    expect(isLocalUiSlashCommand("/diff")).toBe(true);
    expect(isLocalUiSlashCommand("  /model  ")).toBe(true);
    expect(isLocalUiSlashCommand("/files")).toBe(true);
    expect(isLocalUiSlashCommand("/diff explain this")).toBe(false);
    expect(isLocalUiSlashCommand("hello world")).toBe(false);
  });
});

describe("ThreadSurface streaming auto-scroll lock", () => {
  test("stays locked across INSERT/NORMAL modes, yields on scroll-up, re-locks on scroll-down/G/prompt/thread-switch, and ignores local slash commands", async () => {
    const streamItemId = "asst-stream-1";
    const initialTextA = linesText("chunkA", 14);
    const initialItemsA = [
      makeUserItem(THREAD_A, RUN_A, "user-1", "Please stream a long answer"),
      makeAssistantItem(THREAD_A, RUN_A, streamItemId, initialTextA, "running"),
    ];

    const visibleItemsAtomA = Atom.make<VisibleItem[]>(initialItemsA);
    const liveTextAtomA = Atom.make<string | null>(initialTextA);
    const threadDetailAtomA = Atom.make({
      environmentId: ENV_LOCAL,
      projection: makeStreamingProjection(THREAD_A, RUN_A, initialItemsA, "running"),
    });

    const initialTextB = linesText("threadB", 18);
    const initialItemsB = [
      makeUserItem(THREAD_B, RUN_B, "user-b-1", "Thread B prompt"),
      makeAssistantItem(THREAD_B, RUN_B, "asst-b-1", initialTextB, "running"),
    ];
    const visibleItemsAtomB = Atom.make<VisibleItem[]>(initialItemsB);
    const liveTextAtomB = Atom.make<string | null>(initialTextB);
    const threadDetailAtomB = Atom.make({
      environmentId: ENV_LOCAL,
      projection: makeStreamingProjection(THREAD_B, RUN_B, initialItemsB, "running"),
    });

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          snapshot: makeShellSnapshot({
            projects: [makeProjectShell({ id: PROJ_1, title: "t3pane", workspaceRoot: "/t3pane" })],
            threads: [
              makeThreadShell({
                id: THREAD_A,
                projectId: PROJ_1,
                title: "Streaming Thread A",
                status: "running",
                latestRunId: RUN_A,
                latestRunStartedAt: NOW,
              }),
              makeThreadShell({
                id: THREAD_B,
                projectId: PROJ_1,
                title: "Streaming Thread B",
                status: "running",
                latestRunId: RUN_B,
                latestRunStartedAt: NOW,
              }),
            ],
          }),
        },
      ],
      threadDetails: {
        threadAtom: (ref: ScopedThreadRef) =>
          ref.threadId === THREAD_B ? threadDetailAtomB : threadDetailAtomA,
        isolatedTimelineVisibleTurnItemsAtom: (ref: ScopedThreadRef) =>
          ref.threadId === THREAD_B ? visibleItemsAtomB : visibleItemsAtomA,
        assistantMessageTextAtom: (ref: ScopedThreadRef, itemId: string) => {
          if (ref.threadId === THREAD_B && itemId === "asst-b-1") return liveTextAtomB;
          if (ref.threadId === THREAD_A && itemId === streamItemId) return liveTextAtomA;
          return Atom.make<string | null>(null);
        },
      },
      threadCommands: {
        startTurn: makeRuntimeCommand("startTurn", () => undefined),
      },
    });

    const h = await createVirtualTtyHarness({
      runtime,
      configureAppState: (appState) => {
        appState.selectThread(ENV_LOCAL, THREAD_A);
      },
    });

    try {
      const mounted = await h.mountWithUi({
        id: "thread-scroll-test",
        kind: "thread",
        cols: 80,
        rows: 16,
        title: "Thread",
        renderChild: () => createComponent(ThreadSurface, { standalone: true }),
      });

      await mounted.waitForText("chunkA-line-14");
      const sb = findScrollBox(mounted.renderer.root);
      expect(sb).not.toBeNull();
      expect(sb!.stickyScroll).toBe(true);
      await mounted.waitFor(() => isAtBottom(sb!), {
        description: "initial thread render locks to bottom",
      });

      // 1. Stream additional lines while in INSERT mode -> stays locked to bottom
      runtime.registry.set(liveTextAtomA, linesText("chunkA", 22));
      await mounted.waitForText("chunkA-line-22");
      expect(isAtBottom(sb!)).toBe(true);

      // 2. Press Esc to enter NORMAL mode -> stickyScroll stays true and continues following stream
      mounted.emitKey({ name: "escape" });
      await mounted.waitForText(" NORMAL ");
      expect(sb!.stickyScroll).toBe(true);

      runtime.registry.set(liveTextAtomA, linesText("chunkA", 30));
      await mounted.waitForText("chunkA-line-30");
      expect(isAtBottom(sb!)).toBe(true);
      expect(mounted.getScreen()).not.toContain("Streaming below");

      // 2b. Appending a brand-new timeline block while locked at bottom in NORMAL mode follows tail
      const withSecondAssistant = [
        ...initialItemsA,
        makeAssistantItem(THREAD_A, RUN_A, "asst-stream-2", linesText("block2", 8), "running"),
      ];
      runtime.registry.set(visibleItemsAtomA, withSecondAssistant);
      await mounted.waitForText("block2-line-8");
      expect(isAtBottom(sb!)).toBe(true);
      expect(mounted.getScreen()).not.toContain("Streaming below");

      // 3. Scroll up via Ctrl+u / k -> detaches auto-scroll and shows Streaming below pill
      mounted.emitKey({ name: "u", ctrl: true });
      await mounted.waitFor(() => !isAtBottom(sb!), {
        description: "Ctrl+u scrolls transcript upward",
      });
      const detachedTop = sb!.scrollTop;
      await mounted.waitForText("Streaming below · G");

      // Stream grows while scrolled up -> viewport does NOT yank user back to bottom
      runtime.registry.set(liveTextAtomA, linesText("chunkA", 38));
      await mounted.waitFor(() => sb!.scrollHeight > detachedTop + sb!.viewport.height + 10, {
        description: "stream grows while scrolled up",
      });
      expect(sb!.scrollTop).toBe(detachedTop);

      // 3b. Scrolling back down to bottom via scrollBy clears pill & re-engages tail-follow
      sb!.scrollBy(1000);
      await mounted.waitFor(
        () => isAtBottom(sb!) && !mounted.getScreen().includes("Streaming below"),
        { description: "scrolling back down to bottom clears Streaming below pill" },
      );

      // Appending a third block after scrolling back to bottom keeps tail-follow active
      runtime.registry.set(visibleItemsAtomA, [
        ...withSecondAssistant,
        makeAssistantItem(THREAD_A, RUN_A, "asst-stream-3", linesText("block3", 6), "running"),
      ]);
      await mounted.waitForText("block3-line-6");
      expect(isAtBottom(sb!)).toBe(true);
      expect(mounted.getScreen()).not.toContain("Streaming below");

      // Restore single streaming item for subsequent live-text checks
      runtime.registry.set(visibleItemsAtomA, initialItemsA);
      await mounted.waitForText("chunkA-line-38");
      expect(isAtBottom(sb!)).toBe(true);

      // 4. Scroll to top via `gg`, then press `G` -> snaps to bottom and re-locks onto subsequent streaming
      mounted.emitKey({ name: "g" });
      mounted.emitKey({ name: "g" });
      await mounted.waitFor(() => sb!.scrollTop === 0, {
        description: "gg scrolls transcript to top",
      });
      await mounted.waitForText("Streaming below · G");

      mounted.emitKey({ name: "g", shift: true });
      await mounted.waitForText("chunkA-line-38");
      await mounted.waitFor(() => isAtBottom(sb!), {
        description: "G jumps to bottom",
      });

      runtime.registry.set(liveTextAtomA, linesText("chunkA", 46));
      await mounted.waitForText("chunkA-line-46");
      expect(isAtBottom(sb!)).toBe(true);

      // 5. Scroll up, return to INSERT mode -> pill visible; local UI slash command does NOT yank to bottom
      mounted.emitKey({ name: "k" });
      mounted.emitKey({ name: "k" });
      await mounted.waitFor(() => !isAtBottom(sb!), {
        description: "scrolled above bottom before entering INSERT",
      });
      const topBeforeSlash = sb!.scrollTop;
      mounted.emitKey({ name: "i" });
      await mounted.waitForText(" INSERT ");
      await mounted.waitForText("Streaming below");
      expect(mounted.getScreen()).not.toContain("Streaming below · G");

      mounted.sendKeys("/diff\r");
      await Bun.sleep(40);
      expect(sb!.scrollTop).toBe(topBeforeSlash);
      expect(isAtBottom(sb!)).toBe(false);

      // Submitting a real prompt while scrolled up snaps back to bottom and locks onto streaming
      mounted.sendKeys("follow up prompt\r");
      await mounted.waitFor(() => isAtBottom(sb!), {
        description: "submitting prompt re-locks transcript to bottom",
      });

      runtime.registry.set(liveTextAtomA, linesText("chunkA", 54));
      await mounted.waitForText("chunkA-line-54");
      expect(isAtBottom(sb!)).toBe(true);

      // 6. Scroll up in Thread A, switch to Thread B -> opens Thread B at bottom and locks onto Thread B stream
      sb!.scrollTo(2);
      await mounted.waitFor(() => sb!.scrollTop === 2, {
        description: "scrolled near top of Thread A",
      });

      h.appState.selectThread(ENV_LOCAL, THREAD_B);
      await mounted.waitForText("threadB-line-18");
      await mounted.waitFor(() => isAtBottom(sb!), {
        description: "switching to Thread B opens at bottom",
      });

      runtime.registry.set(liveTextAtomB, linesText("threadB", 26));
      await mounted.waitForText("threadB-line-26");
      expect(isAtBottom(sb!)).toBe(true);
    } finally {
      await h.cleanup();
    }
  });

  test("non-overflowing thread does not show false Streaming below pill when moving block cursor", async () => {
    const shortItems = [
      makeUserItem(THREAD_A, RUN_A, "short-u1", "Short question"),
      makeAssistantItem(THREAD_A, RUN_A, "short-a1", "Short reply", "running"),
    ];
    const visibleItemsAtom = Atom.make<VisibleItem[]>(shortItems);
    const threadDetailAtom = Atom.make({
      environmentId: ENV_LOCAL,
      projection: makeStreamingProjection(THREAD_A, RUN_A, shortItems, "running"),
    });

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          snapshot: makeShellSnapshot({
            projects: [makeProjectShell({ id: PROJ_1, title: "t3pane", workspaceRoot: "/t3pane" })],
            threads: [
              makeThreadShell({
                id: THREAD_A,
                projectId: PROJ_1,
                title: "Short Streaming Thread",
                status: "running",
                latestRunId: RUN_A,
                latestRunStartedAt: NOW,
              }),
            ],
          }),
        },
      ],
      threadDetails: {
        threadAtom: () => threadDetailAtom,
        isolatedTimelineVisibleTurnItemsAtom: () => visibleItemsAtom,
      },
    });

    const h = await createVirtualTtyHarness({
      runtime,
      configureAppState: (appState) => {
        appState.selectThread(ENV_LOCAL, THREAD_A);
      },
    });

    try {
      const mounted = await h.mountWithUi({
        id: "thread-short-scroll-test",
        kind: "thread",
        cols: 80,
        rows: 24,
        title: "Short Thread",
        renderChild: () => createComponent(ThreadSurface, { standalone: true }),
      });

      await mounted.waitForText("Short reply");
      mounted.emitKey({ name: "escape" });
      await mounted.waitForText(" NORMAL ");
      mounted.emitKey({ name: "k" });
      await mounted.waitForText("[1/2]");
      expect(mounted.getScreen()).not.toContain("Streaming below");
      expect(mounted.getScreen()).not.toContain("Latest");
    } finally {
      await h.cleanup();
    }
  });

  test("unfocused pane stays locked while streaming work-group/reasoning items and updates on viewport resize", async () => {
    const workItems = [
      makeUserItem(THREAD_A, RUN_A, "u-work", "Run checks"),
      makeReasoningItem(THREAD_A, RUN_A, "r-1", "Thinking step 1", "running"),
      ...Array.from({ length: 12 }, (_, i) =>
        makeCommandWorkItem(THREAD_A, RUN_A, `cmd-${i + 1}`, `step-cmd-${i + 1}`, "running"),
      ),
    ];
    const visibleItemsAtom = Atom.make<VisibleItem[]>(workItems);
    const reasoningAtom = Atom.make<string | null>("Thinking step 1");
    const threadDetailAtom = Atom.make({
      environmentId: ENV_LOCAL,
      projection: makeStreamingProjection(THREAD_A, RUN_A, workItems, "running"),
    });

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          snapshot: makeShellSnapshot({
            projects: [makeProjectShell({ id: PROJ_1, title: "t3pane", workspaceRoot: "/t3pane" })],
            threads: [
              makeThreadShell({
                id: THREAD_A,
                projectId: PROJ_1,
                title: "Unfocused Work Thread",
                status: "running",
                latestRunId: RUN_A,
                latestRunStartedAt: NOW,
              }),
            ],
          }),
        },
      ],
      threadDetails: {
        threadAtom: () => threadDetailAtom,
        isolatedTimelineVisibleTurnItemsAtom: () => visibleItemsAtom,
        reasoningTextAtom: () => reasoningAtom,
      },
    });

    const h = await createVirtualTtyHarness({
      runtime,
      configureAppState: (appState) => {
        appState.selectThread(ENV_LOCAL, THREAD_A);
      },
    });

    try {
      const mounted = await h.mountWithUi({
        id: "thread-unfocused-scroll-test",
        kind: "thread",
        cols: 80,
        rows: 14,
        title: "Unfocused Thread",
        renderChild: () => createComponent(ThreadSurface, { focused: false, standalone: false }),
      });

      await mounted.waitForText("step-cmd-12");
      const sb = findScrollBox(mounted.renderer.root);
      expect(sb).not.toBeNull();
      await mounted.waitFor(() => isAtBottom(sb!), {
        description: "unfocused pane starts locked to bottom",
      });

      // Stream additional work steps while unfocused
      const moreWorkItems = [
        ...workItems,
        ...Array.from({ length: 8 }, (_, i) =>
          makeCommandWorkItem(THREAD_A, RUN_A, `cmd-${i + 13}`, `step-cmd-${i + 13}`, "running"),
        ),
      ];
      runtime.registry.set(visibleItemsAtom, moreWorkItems);
      await mounted.waitForText("step-cmd-20");
      expect(isAtBottom(sb!)).toBe(true);

      // Scroll up, then shrink viewport -> pill stays visible; expand viewport past content -> pill clears
      sb!.scrollTo(0);
      await mounted.waitForText("Streaming below");
      mounted.resize(80, 10);
      await mounted.waitForText("Streaming below");
      mounted.resize(80, 50);
      await mounted.waitFor(() => !mounted.getScreen().includes("Streaming below"), {
        description: "expanding viewport past content clears Streaming below pill",
      });
    } finally {
      await h.cleanup();
    }
  });

  test("approval feedback submission while scrolled up re-locks transcript to bottom", async () => {
    const initialText = linesText("approval", 16);
    const items = [
      makeUserItem(THREAD_A, RUN_A, "u-ap", "Edit files"),
      makeAssistantItem(THREAD_A, RUN_A, "a-ap", initialText, "running"),
    ];
    const pendingAtom = Atom.make<PendingThreadRequests | null>({
      approvals: [
        {
          requestId: ApprovalRequestId.make("req-approval-1"),
          requestKind: "command",
          detail: "rm -rf tmp",
          reason: "Cleanup",
          createdAt: NOW,
          responseCapability: "live",
          supportsFeedback: true,
        } as unknown as PendingThreadRequests["approvals"][number],
      ],
      userInputs: [],
    });

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          snapshot: makeShellSnapshot({
            projects: [makeProjectShell({ id: PROJ_1, title: "t3pane", workspaceRoot: "/t3pane" })],
            threads: [
              makeThreadShell({
                id: THREAD_A,
                projectId: PROJ_1,
                title: "Approval Thread",
                status: "running",
                latestRunId: RUN_A,
                latestRunStartedAt: NOW,
              }),
            ],
          }),
        },
      ],
      threadDetails: {
        threadAtom: () =>
          Atom.make({
            environmentId: ENV_LOCAL,
            projection: makeStreamingProjection(THREAD_A, RUN_A, items, "running"),
          }),
        isolatedTimelineVisibleTurnItemsAtom: () => Atom.make(items),
        pendingRequestsAtom: () => pendingAtom,
      },
      threadCommands: {
        respondToApproval: makeRuntimeCommand("respondToApproval", () => undefined),
      },
    });

    const h = await createVirtualTtyHarness({
      runtime,
      configureAppState: (appState) => {
        appState.selectThread(ENV_LOCAL, THREAD_A);
      },
    });

    try {
      const mounted = await h.mountWithUi({
        id: "thread-approval-scroll-test",
        kind: "thread",
        cols: 80,
        rows: 18,
        title: "Approval Thread",
        renderChild: () => createComponent(ThreadSurface, { standalone: true }),
      });

      await mounted.waitForText("approval-line-16");
      const sb = findScrollBox(mounted.renderer.root);
      expect(sb).not.toBeNull();
      sb!.scrollTo(0);
      await mounted.waitFor(() => !isAtBottom(sb!), {
        description: "scrolled above bottom before approval feedback",
      });

      mounted.sendKeys("Use safe directory instead\r");
      await mounted.waitFor(() => isAtBottom(sb!), {
        description: "approval feedback snaps transcript back to bottom",
      });
    } finally {
      await h.cleanup();
    }
  });

  test("read-only linked threads stay locked to bottom while streaming", async () => {
    const initialItems = [
      makeUserItem(THREAD_A, RUN_A, "linked-u1", "Linked prompt"),
      makeAssistantItem(THREAD_A, RUN_A, "linked-a1", linesText("linked", 16), "running"),
    ];
    const linkedViewAtom = Atom.make(
      AsyncResult.success({
        thread: {
          projection: makeStreamingProjection(THREAD_A, RUN_A, initialItems, "running"),
        },
      }),
    );

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          snapshot: makeShellSnapshot({
            projects: [makeProjectShell({ id: PROJ_1, title: "t3pane", workspaceRoot: "/t3pane" })],
            threads: [],
          }),
        },
      ],
      peerLinks: {
        threadView: () => linkedViewAtom,
      },
    });

    const h = await createVirtualTtyHarness({
      runtime,
      configureAppState: (appState) => {
        appState.selectThread(ENV_REMOTE, THREAD_A, true, true, {
          viaEnvironmentId: ENV_LOCAL,
          label: "RemoteBox",
        });
      },
    });

    try {
      const mounted = await h.mountWithUi({
        id: "thread-linked-scroll-test",
        kind: "thread",
        cols: 80,
        rows: 16,
        title: "Linked Thread",
        renderChild: () => createComponent(ThreadSurface, { standalone: true }),
      });

      await mounted.waitForText("linked-line-16");
      const sb = findScrollBox(mounted.renderer.root);
      expect(sb).not.toBeNull();
      expect(sb!.stickyScroll).toBe(true);
      await mounted.waitFor(() => isAtBottom(sb!), {
        description: "linked thread opens at bottom",
      });

      const updatedItems = [
        makeUserItem(THREAD_A, RUN_A, "linked-u1", "Linked prompt"),
        makeAssistantItem(THREAD_A, RUN_A, "linked-a1", linesText("linked", 24), "running"),
      ];
      runtime.registry.set(
        linkedViewAtom,
        AsyncResult.success({
          thread: {
            projection: makeStreamingProjection(THREAD_A, RUN_A, updatedItems, "running"),
          },
        }),
      );

      await mounted.waitForText("linked-line-24");
      expect(isAtBottom(sb!)).toBe(true);
    } finally {
      await h.cleanup();
    }
  });
});
