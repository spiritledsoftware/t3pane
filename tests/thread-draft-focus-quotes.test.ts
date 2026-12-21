import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";
import { composerScopeKeyForTarget, createAppState } from "../src/state/appState.ts";
import { resolveComposerFocusOnRouteChange } from "../src/ui/thread/threadInputRouting.ts";
import { UNICODE_ICONS } from "../src/ui/theme/icons.ts";
import {
  REASONING_SUMMARY_PREFIX,
  computeWorkItemTitleBudgets,
  splitReasoningSummaryAndBody,
  summarizeWorkItem,
} from "../src/ui/thread/timeline.ts";
import { createVirtualTtyHarness } from "./helpers/liveTuiHarness.ts";
import {
  createStubRuntime,
  makeProjectShell,
  makeRuntimeCommand,
  makeShellSnapshot,
  makeThreadProjection,
  makeThreadShell,
} from "./helpers/mockRuntime.ts";

const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-draft-quotes-test-"));
const prevXdgConfig = process.env.XDG_CONFIG_HOME;
const prevXdgState = process.env.XDG_STATE_HOME;
const prevT3Home = process.env.T3_HOME;

process.env.XDG_CONFIG_HOME = path.join(isolatedRoot, "config");
process.env.XDG_STATE_HOME = path.join(isolatedRoot, "state");
process.env.T3_HOME = path.join(isolatedRoot, "t3home");

afterAll(() => {
  if (prevXdgConfig === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = prevXdgConfig;
  if (prevXdgState === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = prevXdgState;
  if (prevT3Home === undefined) delete process.env.T3_HOME;
  else process.env.T3_HOME = prevT3Home;
  fs.rmSync(isolatedRoot, { recursive: true, force: true });
});

const ENV1 = EnvironmentId.make("env-1");
const ENV2 = EnvironmentId.make("env-2");
const PROJ1 = ProjectId.make("proj-1");
const PROJ2 = ProjectId.make("proj-2");
const T1 = ThreadId.make("thread-1");
const T2 = ThreadId.make("thread-2");

async function createThreadSurfaceFixture(options: {
  readonly threadId?: ThreadId;
  readonly title?: string;
  readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly reasoningTextAtom?: Atom.Writable<string | null, string | null>;
  readonly onStartTurn?: (input: unknown) => void;
  readonly nativeSplitMode?: boolean;
}) {
  const envId = EnvironmentId.make("env-local");
  const projectId = ProjectId.make("proj-1");
  const threadId = options.threadId ?? ThreadId.make("thread-fixture");
  const runId = RunId.make("run-fixture");
  const now = DateTime.makeUnsafe("2026-12-21T12:00:00.000Z");

  const threadShell = makeThreadShell({
    id: threadId,
    projectId,
    title: options.title ?? "Fixture thread",
    latestRunId: runId,
    latestRunRequestedAt: now,
    latestRunStartedAt: now,
    latestRunCompletedAt: now,
    latestUserMessageAt: now,
    itemCount: options.items.length,
    visibleItemCount: options.items.length,
    createdAt: now,
    updatedAt: now,
  });

  const visibleItems: OrchestrationV2ThreadProjection["visibleTurnItems"] = options.items.map(
    (item, position) => ({
      position,
      visibility: "local" as const,
      sourceThreadId: threadId,
      sourceItemId: item.id,
      item,
    }),
  );

  const runtime = createStubRuntime({
    environments: [
      {
        environmentId: envId,
        label: "Local",
        snapshot: makeShellSnapshot({
          projects: [
            makeProjectShell({ id: projectId, title: "t3pane", workspaceRoot: "/t3pane" }),
          ],
          threads: [threadShell],
        }),
      },
    ],
    threadDetails: {
      threadAtom: () =>
        Atom.make({
          environmentId: envId,
          projection: makeThreadProjection({
            thread: {
              id: threadId,
              projectId,
              title: options.title ?? "Fixture thread",
              createdAt: now,
              updatedAt: now,
            },
            turnItems: [...options.items],
            visibleTurnItems: visibleItems,
            updatedAt: now,
          }),
        }),
      isolatedTimelineVisibleTurnItemsAtom: () => Atom.make(visibleItems),
      ...(options.reasoningTextAtom
        ? { reasoningTextAtom: () => options.reasoningTextAtom! }
        : {}),
    },
    ...(options.onStartTurn
      ? {
          threadCommands: {
            startTurn: makeRuntimeCommand("stub:thread:startTurn", (input) => {
              options.onStartTurn!(input);
              return {};
            }),
          },
        }
      : {}),
  });

  const h = await createVirtualTtyHarness({
    runtime,
    configureAppState: (appState) => {
      appState.selectThread(envId, threadId);
    },
  });

  const focusedSurfaceIds: string[] = [];
  if (options.nativeSplitMode) {
    Object.defineProperty(h.surfaceManager, "isNativeSplitMode", {
      get: () => true,
      configurable: true,
    });
    h.surfaceManager.focusSurface = async (surfaceId: string) => {
      focusedSurfaceIds.push(surfaceId);
      return true;
    };
  }

  return { h, envId, projectId, threadId, runId, now, focusedSurfaceIds };
}

describe("per-thread and per-draft quote and attachment scoping", () => {
  test("composerScopeKeyForTarget builds distinct keys for threads, drafts, and global", () => {
    expect(composerScopeKeyForTarget({ environmentId: ENV1, threadId: T1 }, null)).toBe(
      `thread:${ENV1}:${T1}`,
    );
    expect(composerScopeKeyForTarget(null, "draft-1")).toBe("draft:draft-1");
    expect(composerScopeKeyForTarget(null, null)).toBe("global");
  });

  test("quoting and attaching in one thread never leaks to another thread or a new draft", () => {
    const app = createAppState();

    app.selectThread(ENV1, T1);
    app.setReplyQuote("Quoted from thread 1");
    app.setComposerAttachments(["src/a.ts", "src/b.ts"]);
    expect(app.replyQuote()).toBe("Quoted from thread 1");
    expect(app.composerAttachments()).toEqual(["src/a.ts", "src/b.ts"]);

    // Switching to another thread isolates quote and attachments
    app.selectThread(ENV1, T2);
    expect(app.replyQuote()).toBeNull();
    expect(app.composerAttachments()).toEqual([]);

    // Starting a new draft thread isolates quote and attachments
    app.startNewDraft(ENV1, PROJ1);
    expect(app.replyQuote()).toBeNull();
    expect(app.composerAttachments()).toEqual([]);

    // Quoting in the draft does not affect thread 1 or a subsequent draft
    app.setReplyQuote("Draft-local quote");
    app.setComposerAttachments(["src/draft.ts"]);
    expect(app.replyQuote()).toBe("Draft-local quote");
    expect(app.composerAttachments()).toEqual(["src/draft.ts"]);

    app.startNewDraft(ENV1, PROJ1);
    expect(app.replyQuote()).toBeNull();
    expect(app.composerAttachments()).toEqual([]);

    // Returning to thread 1 restores thread 1's scoped context until cleared
    app.selectThread(ENV1, T1);
    expect(app.replyQuote()).toBe("Quoted from thread 1");
    expect(app.composerAttachments()).toEqual(["src/a.ts", "src/b.ts"]);

    app.clearComposerContext();
    expect(app.replyQuote()).toBeNull();
    expect(app.composerAttachments()).toEqual([]);
  });

  test("retargetActiveDraft clears project-relative attachments when project or environment changes", () => {
    const app = createAppState();
    app.startNewDraft(ENV1, PROJ1);
    app.setReplyQuote("Draft quote");
    app.setComposerAttachments(["src/a.ts"]);

    // Same project/env is a no-op and preserves attachments
    app.retargetActiveDraft(ENV1, PROJ1);
    expect(app.composerAttachments()).toEqual(["src/a.ts"]);

    // Switching project clears stale project-relative attachments
    app.retargetActiveDraft(ENV1, PROJ2);
    expect(app.composerAttachments()).toEqual([]);
    expect(app.replyQuote()).toBe("Draft quote");

    // Switching environment also clears stale attachments
    app.setComposerAttachments(["src/b.ts"]);
    app.retargetActiveDraft(ENV2, PROJ2);
    expect(app.composerAttachments()).toEqual([]);
  });

  test("startNewDraft focuses main region, enters insert mode, and clears stale threadFindQuery without selectThread clearing it", () => {
    const app = createAppState();
    app.selectThread(ENV1, T1);
    app.setFocusedRegion("sidebar");
    app.setThreadMode("normal");
    app.setThreadFindQuery("pinned pane search");

    // Switching threads does not clobber a Find bar (e.g. in a pinned split)
    app.selectThread(ENV1, T2);
    expect(app.threadFindQuery()).toBe("pinned pane search");

    // Activating a draft clears Find so INSERT mode is immediately interactive
    app.startNewDraft(ENV1, PROJ1);
    expect(app.focusedRegion()).toBe("main");
    expect(app.singleMainView()).toBe("thread");
    expect(app.threadMode()).toBe("insert");
    expect(app.threadFindQuery()).toBeNull();
  });
});

describe("resolveComposerFocusOnRouteChange", () => {
  test("enters INSERT mode when switching to a draft route from NORMAL mode", () => {
    expect(
      resolveComposerFocusOnRouteChange({
        currentFocused: false,
        isDraftRoute: true,
        isLinkedReadOnly: false,
      }),
    ).toBe(true);
  });

  test("preserves NORMAL or INSERT mode when switching between non-draft threads", () => {
    expect(
      resolveComposerFocusOnRouteChange({
        currentFocused: false,
        isDraftRoute: false,
        isLinkedReadOnly: false,
      }),
    ).toBe(false);
    expect(
      resolveComposerFocusOnRouteChange({
        currentFocused: true,
        isDraftRoute: false,
        isLinkedReadOnly: false,
      }),
    ).toBe(true);
  });

  test("always unfocuses composer for linked read-only threads", () => {
    expect(
      resolveComposerFocusOnRouteChange({
        currentFocused: true,
        isDraftRoute: true,
        isLinkedReadOnly: true,
      }),
    ).toBe(false);
  });
});

describe("splitReasoningSummaryAndBody and computeWorkItemTitleBudgets", () => {
  test("returns null summary and body for empty or whitespace reasoning text", () => {
    expect(splitReasoningSummaryAndBody("")).toEqual({ summarySnippet: null, body: null });
    expect(splitReasoningSummaryAndBody("   \n\t  ")).toEqual({
      summarySnippet: null,
      body: null,
    });
  });

  test("omits duplicate body when single-sentence reasoning fits in the summary header", () => {
    const res = splitReasoningSummaryAndBody("Inspecting ThreadSurface.tsx for focus handling.");
    expect(res).toEqual({
      summarySnippet: "Inspecting ThreadSurface.tsx for focus handling.",
      body: null,
    });
  });

  test("separates opening sentence from subsequent sentences without duplicating it", () => {
    const res = splitReasoningSummaryAndBody(
      "Inspecting ThreadSurface.tsx for focus handling. Composer stays unfocused in NORMAL mode when creating a draft.",
    );
    expect(res.summarySnippet).toBe("Inspecting ThreadSurface.tsx for focus handling.");
    expect(res.body).toBe(
      "Composer stays unfocused in NORMAL mode when creating a draft.",
    );
  });

  test("does not split prematurely on numbered lists, abbreviations, or unbalanced bold, and preserves single newlines", () => {
    const numbered = splitReasoningSummaryAndBody("1. Inspecting focus transitions.\n2. Verifying quotes.");
    expect(numbered.summarySnippet).toBe("1. Inspecting focus transitions.");
    expect(numbered.body).toBe("2. Verifying quotes.");

    const abbrev = splitReasoningSummaryAndBody("Checking e.g. appState and context. Next line follows.");
    expect(abbrev.summarySnippet).toBe("Checking e.g. appState and context.");
    expect(abbrev.body).toBe("Next line follows.");

    const boldSpan = splitReasoningSummaryAndBody("**Checking focus. More bold**\nFollow-up line.");
    expect(boldSpan.summarySnippet).toBe("**Checking focus. More bold**");
    expect(boldSpan.body).toBe("Follow-up line.");

    const singleNewline = splitReasoningSummaryAndBody("Sentence one. Sentence two.\nLine two.");
    expect(singleNewline.summarySnippet).toBe("Sentence one.");
    expect(singleNewline.body).toBe("Sentence two.\nLine two.");
  });

  test("splits an overlong opening sentence cleanly at a word boundary without repeating the prefix", () => {
    const longText =
      "Let me inspect all the places where replyQuote and composerAttachments are read, written, or cleared across appState and ThreadSurface";
    const res = splitReasoningSummaryAndBody(longText, 50);
    expect(res.summarySnippet).not.toBeNull();
    expect(res.summarySnippet!.length).toBeLessThanOrEqual(50);
    expect(res.summarySnippet!.endsWith("…")).toBe(true);
    expect(res.body).not.toBeNull();
    expect(res.body!.startsWith("…")).toBe(true);
    const reconstructed = `${res.summarySnippet!.slice(0, -1)} ${res.body!.slice(1)}`;
    expect(reconstructed).toBe(longText);
  });

  test("computeWorkItemTitleBudgets prevents narrow panes (< 44 cols) from dropping characters between header and body", () => {
    for (const width of [24, 30, 38, 43, 44, 100, 140]) {
      const budgets = computeWorkItemTitleBudgets(width);
      const longText =
        "Evaluating aesthetic directions across narrow panes so no characters are dropped between header and body";
      const res = splitReasoningSummaryAndBody(longText, budgets.reasoningSummaryMaxChars);
      expect(res.summarySnippet).not.toBeNull();
      expect(REASONING_SUMMARY_PREFIX.length + res.summarySnippet!.length).toBeLessThanOrEqual(
        budgets.titleMaxChars,
      );
      expect(res.body).not.toBeNull();
    }
  });

  test("summarizeWorkItem uses splitReasoningSummaryAndBody for Thought header", () => {
    const summary = summarizeWorkItem(
      {
        id: "r-1",
        type: "reasoning",
        text: "First sentence here. Second sentence follows.",
        status: "completed",
      } as never,
      UNICODE_ICONS,
    );
    expect(summary.title).toBe("Thought · First sentence here.");
  });
});

describe("ThreadSurface draft focus, quote isolation, wrap spacing, and reasoning deduplication", () => {
  test("quoting in NORMAL mode then triggering New Thread via <leader> n or Ctrl+N enters INSERT mode with zero leaked quote and compact quick-start wrap spacing", async () => {
    const now = DateTime.makeUnsafe("2026-12-21T12:00:00.000Z");
    const runId = RunId.make("run-quote-src");
    const { h } = await createThreadSurfaceFixture({
      title: "Quote source thread",
      items: [
        {
          id: "msg-1",
          runId,
          type: "assistant_message",
          messageId: MessageId.make("m-1"),
          text: "Unique assistant quote payload",
          status: "completed",
          createdAt: now,
          updatedAt: now,
        } as unknown as OrchestrationV2TurnItem,
      ],
    });

    try {
      // Width 76 forces the Quick-Start action bar to wrap `? Keymap` onto the next row
      const surface = await h.mountSurface({
        id: "thread-main",
        kind: "thread",
        primary: true,
        cols: 76,
        rows: 30,
        title: "Thread",
      });
      await surface.waitForText("Unique assistant quote payload");

      // Enter NORMAL mode, quote the focused assistant turn with `r`, then return to NORMAL mode
      surface.emitKey({ name: "escape" });
      await surface.waitForText(" NORMAL ");

      surface.emitKey({ name: "r", sequence: "r", raw: "r" });
      await surface.waitFor(
        () => h.appState.replyQuote()?.includes("Unique assistant quote payload") === true,
      );
      await surface.waitForText(" INSERT ");

      surface.emitKey({ name: "escape" });
      await surface.waitForText(" NORMAL ");

      // Trigger New Thread via `<leader> n` (`space` then `n`) from NORMAL mode
      surface.emitKey({ name: "space", sequence: " ", raw: " " });
      surface.emitKey({ name: "n", sequence: "n", raw: "n" });

      await surface.waitFor(() => h.appState.activeDraft() !== null);
      await surface.waitForText("New Thread");
      await surface.waitForText(" INSERT ");

      const firstDraftId = h.appState.activeDraft()!.draftId;
      expect(h.appState.replyQuote()).toBeNull();
      expect(h.appState.composerAttachments()).toEqual([]);
      expect(h.appState.threadMode()).toBe("insert");
      const draftScreen = surface.getScreen();
      expect(draftScreen).not.toContain("Unique assistant quote payload");

      // Verify `? Keymap` actually wrapped onto the immediately following row (0-row gap)
      const lines = draftScreen.split("\n");
      const firstActionRow = lines.findIndex((line) => line.includes("Switch project"));
      const keymapRow = lines.findIndex((line) => line.includes("Keymap"));
      expect(firstActionRow).toBeGreaterThan(-1);
      expect(keymapRow).toBeGreaterThan(firstActionRow);
      expect(keymapRow - firstActionRow).toBeLessThanOrEqual(1);

      // Verify composer is immediately focused for typing inline triggers (`/`)
      surface.emitKey({ name: "/", sequence: "/", raw: "/" });
      await surface.waitForText("/project");

      // Return to NORMAL mode and trigger a second New Thread via `Ctrl+N`
      surface.emitKey({ name: "escape" });
      surface.emitKey({ name: "escape" });
      await surface.waitForText(" NORMAL ");
      surface.emitKey({ name: "n", ctrl: true });

      await surface.waitFor(() => h.appState.activeDraft()?.draftId !== firstDraftId);
      await surface.waitForText(" INSERT ");
      expect(h.appState.threadMode()).toBe("insert");
      expect(h.appState.replyQuote()).toBeNull();
    } finally {
      await h.cleanup();
    }
  });

  test("native split mode focuses main-thread when starting a new draft via chat.new or chat.newLocal", async () => {
    const now = DateTime.makeUnsafe("2026-12-21T12:00:00.000Z");
    const { h, focusedSurfaceIds } = await createThreadSurfaceFixture({
      nativeSplitMode: true,
      items: [
        {
          id: "msg-native",
          runId: RunId.make("run-native"),
          type: "assistant_message",
          messageId: MessageId.make("m-native"),
          text: "Native split test",
          status: "completed",
          createdAt: now,
          updatedAt: now,
        } as unknown as OrchestrationV2TurnItem,
      ],
    });

    try {
      const surface = await h.mountSurface({
        id: "sidebar",
        kind: "thread",
        primary: true,
        cols: 100,
        rows: 26,
        title: "Thread",
      });
      await surface.waitForText("Native split test");

      surface.emitKey({ name: "escape" });
      await surface.waitForText(" NORMAL ");

      // Trigger New Thread via Ctrl+N in native split mode
      surface.emitKey({ name: "n", ctrl: true });
      await surface.waitFor(() => focusedSurfaceIds.includes("main-thread"));
      expect(focusedSurfaceIds).toContain("main-thread");
    } finally {
      await h.cleanup();
    }
  });

  test("sendPrompt includes and clears only the target thread's scoped quote and attachments", async () => {
    const now = DateTime.makeUnsafe("2026-12-21T12:00:00.000Z");
    const sentPayloads: Array<{ readonly input?: { readonly message?: { readonly text?: string } } }> = [];
    const { h, envId, threadId } = await createThreadSurfaceFixture({
      items: [
        {
          id: "msg-send",
          runId: RunId.make("run-send"),
          type: "assistant_message",
          messageId: MessageId.make("m-send"),
          text: "Send test message",
          status: "completed",
          createdAt: now,
          updatedAt: now,
        } as unknown as OrchestrationV2TurnItem,
      ],
      onStartTurn: (payload) => {
        sentPayloads.push(
          payload as { readonly input?: { readonly message?: { readonly text?: string } } },
        );
      },
    });

    try {
      const otherKey = composerScopeKeyForTarget({ environmentId: envId, threadId: T2 }, null);
      h.appState.setReplyQuoteForKey(otherKey, "Other thread quote");
      h.appState.setComposerAttachmentsForKey(otherKey, ["src/other.ts"]);

      const activeKey = composerScopeKeyForTarget({ environmentId: envId, threadId }, null);
      h.appState.setReplyQuoteForKey(activeKey, "Active thread quote");
      h.appState.setComposerAttachmentsForKey(activeKey, ["src/active.ts"]);

      const surface = await h.mountSurface({
        id: "thread-send",
        kind: "thread",
        primary: true,
        cols: 100,
        rows: 26,
        title: "Thread",
      });
      await surface.waitForText("Send test message");

      // Type a prompt and submit with Enter
      for (const ch of "Ship it") {
        surface.emitKey({ name: ch, sequence: ch, raw: ch });
      }
      surface.emitKey({ name: "return", sequence: "\r", raw: "\r" });

      await surface.waitFor(() => sentPayloads.length === 1);
      expect(sentPayloads[0]?.input?.message?.text).toBe(
        "> Active thread quote\n\nShip it\n\n@src/active.ts",
      );
      expect(h.appState.getReplyQuote(activeKey)).toBeNull();
      expect(h.appState.getComposerAttachments(activeKey)).toEqual([]);
      // Other thread's scoped context remains untouched
      expect(h.appState.getReplyQuote(otherKey)).toBe("Other thread quote");
      expect(h.appState.getComposerAttachments(otherKey)).toEqual(["src/other.ts"]);
    } finally {
      await h.cleanup();
    }
  });

  test("expanding a work group with a streaming reasoning item updates both Thought header and body live without dropping or duplicating text", async () => {
    const now = DateTime.makeUnsafe("2026-12-21T12:00:00.000Z");
    const reasoningAtom = Atom.make<string | null>("Checking");
    const { h } = await createThreadSurfaceFixture({
      title: "Reasoning thread",
      reasoningTextAtom: reasoningAtom,
      items: [
        {
          id: "reason-1",
          runId: RunId.make("run-reasoning"),
          type: "reasoning",
          // Frozen initial chunk (as delivered by isolatedTimelineVisibleTurnItemsAtom)
          text: "Checking",
          status: "completed",
          createdAt: now,
          updatedAt: now,
        } as unknown as OrchestrationV2TurnItem,
      ],
    });

    try {
      const surface = await h.mountSurface({
        id: "thread-reasoning-pane",
        kind: "thread",
        primary: true,
        cols: 110,
        rows: 26,
        title: "Thread",
      });
      await surface.waitForText("1 step");

      // Enter NORMAL mode and expand the work group with `za`
      surface.emitKey({ name: "escape" });
      await surface.waitForText(" NORMAL ");
      surface.emitKey({ name: "z", sequence: "z", raw: "z" });
      surface.emitKey({ name: "a", sequence: "a", raw: "a" });
      await surface.waitForText("Thought · Checking");

      // Stream full opening sentence + second sentence via reasoningTextAtom while item.text stays frozen at "Checking"
      const openingSentence = "Checking ThreadSurface focus transitions first.";
      const followUpSentence = "Second sentence explains the quote map isolation.";
      h.runtime.registry.set(reasoningAtom, `${openingSentence} ${followUpSentence}`);

      await surface.waitForText(followUpSentence);
      const screen = surface.getScreen();

      // Header updated live to the full opening sentence (nothing between "Checking" and sentence 2 was dropped!)
      expect(screen).toContain(`Thought · ${openingSentence}`);
      expect(screen).toContain(followUpSentence);
      // Opening sentence appears ONCE (never duplicated in body)
      expect(screen.split(openingSentence).length - 1).toBe(1);
    } finally {
      await h.cleanup();
    }
  });
});
