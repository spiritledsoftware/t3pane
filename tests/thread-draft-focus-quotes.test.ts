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
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";
import { composerScopeKeyForTarget, createAppState } from "../src/state/appState.ts";
import { resolveComposerFocusOnRouteChange } from "../src/ui/thread/threadInputRouting.ts";
import { UNICODE_ICONS } from "../src/ui/theme/icons.ts";
import {
  splitReasoningSummaryAndBody,
  summarizeWorkItem,
} from "../src/ui/thread/timeline.ts";
import { createVirtualTtyHarness } from "./helpers/liveTuiHarness.ts";
import {
  createStubRuntime,
  makeProjectShell,
  makeShellSnapshot,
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
const PROJ1 = ProjectId.make("proj-1");
const T1 = ThreadId.make("thread-1");
const T2 = ThreadId.make("thread-2");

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

  test("startNewDraft focuses main region, enters insert mode, and clears stale threadFindQuery", () => {
    const app = createAppState();
    app.selectThread(ENV1, T1);
    app.setFocusedRegion("sidebar");
    app.setThreadMode("normal");
    app.setThreadFindQuery("stale search");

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

describe("splitReasoningSummaryAndBody", () => {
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

  test("separates opening heading/line from following paragraphs without repeating it", () => {
    const res = splitReasoningSummaryAndBody(
      "**Checking quote scoping**\n\nQuotes are currently stored in a single global signal.",
    );
    expect(res.summarySnippet).toBe("**Checking quote scoping**");
    expect(res.body).toBe("Quotes are currently stored in a single global signal.");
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
    // Reconstructing summary (minus trailing ellipsis) + space + body (minus leading ellipsis) matches original
    const reconstructed = `${res.summarySnippet!.slice(0, -1)} ${res.body!.slice(1)}`;
    expect(reconstructed).toBe(longText);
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
  test("quoting in NORMAL mode then triggering New Thread via <leader> n enters INSERT mode with zero leaked quote and compact quick-start wrap spacing", async () => {
    const envId = EnvironmentId.make("env-local");
    const projectId = ProjectId.make("proj-1");
    const threadId = ThreadId.make("thread-quote-src");
    const runId = RunId.make("run-quote-src");
    const now = DateTime.makeUnsafe("2026-12-21T12:00:00.000Z");

    const threadShell = makeThreadShell({
      id: threadId,
      projectId,
      title: "Quote source thread",
      latestRunId: runId,
      latestRunRequestedAt: now,
      latestRunStartedAt: now,
      latestRunCompletedAt: now,
      latestUserMessageAt: now,
      itemCount: 1,
      visibleItemCount: 1,
      createdAt: now,
      updatedAt: now,
    });

    const visibleItems = [
      {
        sourceThreadId: threadId,
        item: {
          id: "msg-1",
          runId,
          type: "assistant_message",
          messageId: MessageId.make("m-1"),
          text: "Unique assistant quote payload",
          status: "completed",
          createdAt: now,
          updatedAt: now,
        } as unknown as OrchestrationV2TurnItem,
      },
    ];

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
            projection: {
              thread: threadShell,
              providerThreads: [],
              providerSessions: [],
              providerTurns: [],
              runs: [],
              turnItems: visibleItems.map((e) => e.item),
              visibleTurnItems: visibleItems,
              subagents: [],
            },
          }),
        isolatedTimelineVisibleTurnItemsAtom: () => Atom.make(visibleItems),
      },
    });

    const h = await createVirtualTtyHarness({
      runtime,
      configureAppState: (appState) => {
        appState.selectThread(envId, threadId);
      },
    });

    try {
      // Width 76 forces the Quick-Start action bar to wrap `? Keymap` onto a second row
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
      await surface.waitFor(() => h.appState.replyQuote()?.includes("Unique assistant quote payload") === true);
      await surface.waitForText(" INSERT ");

      surface.emitKey({ name: "escape" });
      await surface.waitForText(" NORMAL ");

      // Trigger New Thread via `<leader> n` (`space` then `n`) from NORMAL mode
      surface.emitKey({ name: "space", sequence: " ", raw: " " });
      surface.emitKey({ name: "n", sequence: "n", raw: "n" });

      await surface.waitFor(() => h.appState.activeDraft() !== null);
      await surface.waitForText("New Thread");
      await surface.waitForText(" INSERT ");

      // Quote from the previous thread must NOT leak into the new draft
      expect(h.appState.replyQuote()).toBeNull();
      expect(h.appState.composerAttachments()).toEqual([]);
      expect(h.appState.threadMode()).toBe("insert");
      const draftScreen = surface.getScreen();
      expect(draftScreen).not.toContain("Unique assistant quote payload");

      // Verify compact vertical spacing between first Quick-Start row (`Alt+O`) and wrapped `? Keymap`
      const lines = draftScreen.split("\n");
      const firstActionRow = lines.findIndex((line) => line.includes("Switch project"));
      const keymapRow = lines.findIndex((line) => line.includes("Keymap"));
      expect(firstActionRow).toBeGreaterThan(-1);
      expect(keymapRow).toBeGreaterThan(-1);
      expect(keymapRow - firstActionRow).toBeLessThanOrEqual(2);

      // Verify composer is immediately focused for typing inline triggers (`/`)
      surface.emitKey({ name: "/", sequence: "/", raw: "/" });
      await surface.waitForText("/project");
    } finally {
      await h.cleanup();
    }
  });

  test("expanding a work group with a reasoning item does not duplicate the opening sentence beneath Thought header", async () => {
    const envId = EnvironmentId.make("env-local");
    const projectId = ProjectId.make("proj-1");
    const threadId = ThreadId.make("thread-reasoning");
    const runId = RunId.make("run-reasoning");
    const now = DateTime.makeUnsafe("2026-12-21T12:00:00.000Z");

    const threadShell = makeThreadShell({
      id: threadId,
      projectId,
      title: "Reasoning thread",
      latestRunId: runId,
      latestRunRequestedAt: now,
      latestRunStartedAt: now,
      latestRunCompletedAt: now,
      latestUserMessageAt: now,
      itemCount: 1,
      visibleItemCount: 1,
      createdAt: now,
      updatedAt: now,
    });

    const openingSentence = "Checking ThreadSurface focus transitions first.";
    const followUpSentence = "Second sentence explains the quote map isolation.";

    const visibleItems = [
      {
        sourceThreadId: threadId,
        item: {
          id: "reason-1",
          runId,
          type: "reasoning",
          text: `${openingSentence} ${followUpSentence}`,
          status: "completed",
          createdAt: now,
          updatedAt: now,
        } as unknown as OrchestrationV2TurnItem,
      },
    ];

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
            projection: {
              thread: threadShell,
              providerThreads: [],
              providerSessions: [],
              providerTurns: [],
              runs: [],
              turnItems: visibleItems.map((e) => e.item),
              visibleTurnItems: visibleItems,
              subagents: [],
            },
          }),
        isolatedTimelineVisibleTurnItemsAtom: () => Atom.make(visibleItems),
      },
    });

    const h = await createVirtualTtyHarness({
      runtime,
      configureAppState: (appState) => {
        appState.selectThread(envId, threadId);
      },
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

      await surface.waitForText(followUpSentence);
      const screen = surface.getScreen();

      // Opening sentence appears ONCE (in `Thought · ...` header), never duplicated in the body beneath it
      const occurrences = screen.split(openingSentence).length - 1;
      expect(occurrences).toBe(1);
      expect(screen).toContain(`Thought · ${openingSentence}`);
      expect(screen).toContain(followUpSentence);
    } finally {
      await h.cleanup();
    }
  });
});
