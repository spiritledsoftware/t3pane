import { describe, expect, test } from "bun:test";
import type {
  PendingThreadRequests,
  ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";
import { UNICODE_ICONS } from "../src/ui/theme/icons.ts";
import {
  routeAskQuestionKey,
  routePendingApprovalKey,
} from "../src/ui/thread/threadInputRouting.ts";
import {
  isAskQuestionToolName,
  relativizePathWithinRoot,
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

function makeUserInput(
  overrides: Omit<Partial<ThreadPendingUserInput>, "requestId"> & {
    requestId?: string;
  } = {},
): ThreadPendingUserInput {
  return {
    createdAt: "2026-12-21T12:00:00.000Z",
    responseCapability: "live",
    dismissible: true,
    questions: [
      {
        id: "q1",
        header: "Strategy",
        question: "Which approach should we use?",
        options: [
          { label: "Fast", description: "Fast", value: "fast" },
          { label: "Thorough", description: "Extra validation checks", value: "thorough" },
        ],
        multiSelect: false,
      },
    ],
    ...overrides,
    requestId: RuntimeRequestId.make(overrides.requestId ?? "req-1"),
  };
}

describe("routeAskQuestionKey", () => {
  const multiReq = makeUserInput({
    questions: [
      {
        id: "q1",
        header: "First",
        question: "Pick one",
        options: [
          { label: "Alpha", description: "First option", value: "alpha" },
          { label: "Beta", description: "Second option", value: "beta" },
        ],
        multiSelect: false,
      },
      {
        id: "q2",
        header: "Second",
        question: "Pick many",
        options: [
          { label: "Lint", description: "Lint", value: "lint" },
          { label: "Test", description: "Run tests", value: "test" },
        ],
        multiSelect: true,
      },
    ],
  });

  test("returns null when request is missing or not_resumable", () => {
    expect(routeAskQuestionKey({ request: null, step: 0, key: { name: "1" } })).toBeNull();
    expect(
      routeAskQuestionKey({
        request: makeUserInput({ responseCapability: "not_resumable" }),
        step: 0,
        key: { name: "1" },
      }),
    ).toBeNull();
  });

  test("selects bare 1..9 options, auto-advances single-select, stays on multi-select, and leaves Option+1..9 unmodified", () => {
    expect(routeAskQuestionKey({ request: multiReq, step: 0, key: { name: "2" } })).toEqual({
      kind: "select_option",
      questionIndex: 0,
      optionIndex: 1,
      nextStep: 1,
    });
    expect(
      routeAskQuestionKey({ request: multiReq, step: 0, key: { name: "1", option: true } }),
    ).toBeNull();
    expect(routeAskQuestionKey({ request: multiReq, step: 1, key: { name: "1" } })).toEqual({
      kind: "select_option",
      questionIndex: 1,
      optionIndex: 0,
      nextStep: 1,
    });
    // Out-of-range digit is consumed rather than leaked
    expect(routeAskQuestionKey({ request: multiReq, step: 0, key: { name: "9" } })).toEqual({
      kind: "consume",
    });
  });

  test("navigates multi-question steps with Tab/Shift+Tab", () => {
    expect(routeAskQuestionKey({ request: multiReq, step: 0, key: { name: "tab" } })).toEqual({
      kind: "step",
      nextStep: 1,
    });
    expect(
      routeAskQuestionKey({ request: multiReq, step: 1, key: { name: "tab", shift: true } }),
    ).toEqual({
      kind: "step",
      nextStep: 0,
    });
  });

  test("routes transcript scroll explicitly and consumes bare Chords that would leak into composer or fold timeline blocks", () => {
    for (const name of ["i", "z", "space"]) {
      expect(routeAskQuestionKey({ request: multiReq, step: 0, key: { name } })).toEqual({
        kind: "consume",
      });
    }
    expect(routeAskQuestionKey({ request: multiReq, step: 0, key: { name: "j" } })).toEqual({
      kind: "scroll",
      direction: "down",
    });
    expect(routeAskQuestionKey({ request: multiReq, step: 0, key: { name: "k" } })).toEqual({
      kind: "scroll",
      direction: "up",
    });
    expect(
      routeAskQuestionKey({ request: multiReq, step: 0, key: { name: "g", shift: true } }),
    ).toEqual({
      kind: "scroll",
      direction: "bottom",
    });
  });
});

describe("ask_question work-item summary", () => {
  const mkDynamicTool = (
    overrides: Record<string, unknown>,
  ): Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }> =>
    ({
      id: "tool-1",
      runId: RunId.make("run-1"),
      type: "dynamic_tool",
      toolName: "ask_question",
      status: "running",
      createdAt: DateTime.makeUnsafe("2026-12-21T12:00:00.000Z"),
      updatedAt: DateTime.makeUnsafe("2026-12-21T12:00:00.000Z"),
      ...overrides,
    }) as unknown as Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>;

  test("recognizes bare and namespaced/prefixed ask_question tool name variants", () => {
    expect(isAskQuestionToolName("ask_question")).toBe(true);
    expect(isAskQuestionToolName("AskUserQuestion")).toBe(true);
    expect(isAskQuestionToolName("request_user_input")).toBe(true);
    expect(isAskQuestionToolName("request_user_input_async")).toBe(true);
    expect(isAskQuestionToolName("default_api:ask_question")).toBe(true);
    expect(isAskQuestionToolName("t3.ask_question")).toBe(true);
    expect(isAskQuestionToolName("mcp__t3__ask_question")).toBe(true);
    expect(isAskQuestionToolName("acp/request_user_input")).toBe(true);
    expect(isAskQuestionToolName("my_ask_question_helper")).toBe(false);
    expect(isAskQuestionToolName("read_file")).toBe(false);
  });

  test("summarizes single-question and multi-question payloads without raw JSON", () => {
    const pendingSingle = summarizeWorkItem(
      mkDynamicTool({
        toolName: "default_api:ask_question",
        status: "running",
        input: {
          questions: [
            {
              question: "Which target should we deploy?",
              options: [{ label: "Staging" }, { label: "Prod" }],
            },
          ],
        },
      }),
      UNICODE_ICONS,
    );
    expect(pendingSingle.title).toBe("Asking · Which target should we deploy?");
    expect(pendingSingle.title).not.toContain("{");
    expect(pendingSingle.title).not.toContain('"questions"');

    const completedMulti = summarizeWorkItem(
      mkDynamicTool({
        status: "completed",
        input: JSON.stringify({
          questions: [
            { question: "Pick a database?" },
            { question: "Enable replication?" },
          ],
        }),
      }),
      UNICODE_ICONS,
    );
    expect(completedMulti.title).toBe("Ask (2 questions) · Pick a database?");
    expect(completedMulti.title).not.toContain("{");
    expect(completedMulti.icon).toBe(UNICODE_ICONS.question);

    const dismissed = summarizeWorkItem(
      mkDynamicTool({
        status: "cancelled",
        input: { questions: [{ question: "Continue?" }] },
      }),
      UNICODE_ICONS,
    );
    expect(dismissed.title).toBe("Ask · Continue?");
    expect(dismissed.detail).toBe("Dismissed");

    const malformed = summarizeWorkItem(
      mkDynamicTool({
        status: "completed",
        input: "{not valid json",
      }),
      UNICODE_ICONS,
    );
    expect(malformed.title).toBe("Asked user question");
    expect(malformed.title).not.toContain("{");
  });
});

describe("ThreadSurface Find-in-Thread and ask_question keyboard integration", () => {
  test("Find-in-Thread isolates NORMAL-mode Chords (r, a, i, j, k, y, u, o, Enter) and closes on Esc", async () => {
    const envId = EnvironmentId.make("env-local");
    const projectId = ProjectId.make("proj-1");
    const threadId = ThreadId.make("thread-find");
    const runId = RunId.make("run-1");
    const now = DateTime.makeUnsafe("2026-12-21T12:00:00.000Z");

    const threadShell = makeThreadShell({
      id: threadId,
      projectId,
      title: "Find isolation thread",
      runtimeMode: "auto",
      interactionMode: "default",
      branch: "main",
      latestRunId: runId,
      latestRunRequestedAt: now,
      latestRunStartedAt: now,
      latestRunCompletedAt: now,
      latestUserMessageAt: now,
      itemCount: 2,
      visibleItemCount: 2,
      createdAt: now,
      updatedAt: now,
      lastVisitedAt: now,
    });

    const projection = makeThreadProjection({
      thread: {
        id: threadId,
        projectId,
        title: "Find isolation thread",
        runtimeMode: "auto",
        interactionMode: "default",
        branch: "main",
        createdAt: now,
        updatedAt: now,
        lastVisitedAt: now,
      },
      visibleTurnItems: [
        {
          position: 0,
          visibility: "local",
          sourceThreadId: threadId,
          sourceItemId: TurnItemId.make("u1"),
          item: {
            id: TurnItemId.make("u1"),
            runId,
            type: "user_message",
            messageId: MessageId.make("m1"),
            text: "Please inspect the trap handler",
            status: "completed",
            createdAt: now,
            updatedAt: now,
          } as unknown as OrchestrationV2TurnItem,
        },
        {
          position: 1,
          visibility: "local",
          sourceThreadId: threadId,
          sourceItemId: TurnItemId.make("a1"),
          item: {
            id: TurnItemId.make("a1"),
            runId,
            type: "assistant_message",
            messageId: MessageId.make("m2"),
            text: "Found trap and raijo details in the transcript.",
            status: "completed",
            createdAt: now,
            updatedAt: now,
          } as unknown as OrchestrationV2TurnItem,
        },
      ],
      updatedAt: now,
    });

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: envId,
          label: "Local",
          snapshot: makeShellSnapshot({
            projects: [makeProjectShell({ id: projectId, title: "t3pane", workspaceRoot: "/t3pane" })],
            threads: [threadShell],
          }),
        },
      ],
      threadDetails: {
        threadAtom: () => Atom.make(projection),
        isolatedTimelineVisibleTurnItemsAtom: () => Atom.make(projection.visibleTurnItems),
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
        id: "thread-find",
        kind: "thread",
        primary: true,
        cols: 110,
        rows: 30,
        params: { environmentId: envId, threadId },
        title: "Thread",
      });
      await surface.waitForText("Found trap and raijo details");

      // Enter NORMAL mode from INSERT
      surface.emitKey({ name: "escape" });
      await surface.waitForText(" NORMAL ");

      // Open Find-in-Thread with Ctrl+F
      surface.emitKey({ name: "f", ctrl: true });
      await surface.waitForText("· Esc");

      // Type Chords that would trigger NORMAL mode Keybinding Rules (r, a, i, j, k, y, u, o, Enter)
      for (const ch of "raijkyuo") {
        surface.emitKey({ name: ch, sequence: ch, raw: ch });
      }
      surface.emitKey({ name: "return", sequence: "\r", raw: "\r" });

      await surface.waitFor(() => h.appState.threadFindQuery() === "raijkyuo");
      expect(h.appState.threadFindQuery()).toBe("raijkyuo");
      expect(h.appState.replyQuote()).toBeNull();
      expect(surface.getScreen()).toContain(" NORMAL ");
      expect(surface.getScreen()).not.toContain(" INSERT ");

      // Esc closes Find-in-Thread
      surface.emitKey({ name: "escape" });
      await surface.waitFor(() => h.appState.threadFindQuery() === null);
      expect(h.appState.threadFindQuery()).toBeNull();
      expect(surface.getScreen()).toContain(" NORMAL ");
    } finally {
      await h.cleanup();
    }
  });

  test("ask_question shows INPUT badge, omits duplicate descriptions, blocks history/fold/global-prefix leaks, and supports full keyboard submit/dismiss", async () => {
    const envId = EnvironmentId.make("env-local");
    const projectId = ProjectId.make("proj-1");
    const threadId = ThreadId.make("thread-ask");
    const runId = RunId.make("run-ask");
    const now = DateTime.makeUnsafe("2026-12-21T12:00:00.000Z");

    const submitted: Array<unknown> = [];
    const dismissed: Array<unknown> = [];

    const threadShell = makeThreadShell({
      id: threadId,
      projectId,
      title: "Ask question thread",
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: "main",
      latestRunId: runId,
      latestRunRequestedAt: now,
      latestRunStartedAt: now,
      latestRunCompletedAt: now,
      latestUserMessageAt: now,
      itemCount: 1,
      visibleItemCount: 1,
      createdAt: now,
      updatedAt: now,
      lastVisitedAt: now,
    });

    const projection = makeThreadProjection({
      thread: {
        id: threadId,
        projectId,
        title: "Ask question thread",
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: "main",
        createdAt: now,
        updatedAt: now,
        lastVisitedAt: now,
      },
      visibleTurnItems: [
        {
          position: 0,
          visibility: "local",
          sourceThreadId: threadId,
          sourceItemId: TurnItemId.make("cmd-1"),
          item: {
            id: TurnItemId.make("cmd-1"),
            runId,
            type: "command_execution",
            input: "echo hidden-work-group-command",
            output: "hidden-work-group-output",
            status: "completed",
            createdAt: now,
            updatedAt: now,
          } as unknown as OrchestrationV2TurnItem,
        },
      ],
      updatedAt: now,
    });

    const pending: PendingThreadRequests = {
      approvals: [],
      userInputs: [
        makeUserInput({
          requestId: "ask-1",
          dismissible: true,
          questions: [
            {
              id: "q1",
              header: "Speed",
              question: "Choose a speed profile",
              options: [
                { label: "Fast", description: "Fast", value: "fast" },
                { label: "Balanced", description: "Default tradeoff", value: "balanced" },
              ],
              multiSelect: false,
            },
            {
              id: "q2",
              header: "Scope",
              question: "Choose a scope",
              options: [
                { label: "Local", description: "Current package", value: "local" },
                { label: "Repo", description: "Repo", value: "repo" },
              ],
              multiSelect: false,
            },
          ],
        }),
      ],
    };

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: envId,
          label: "Local",
          snapshot: makeShellSnapshot({
            projects: [makeProjectShell({ id: projectId, title: "t3pane", workspaceRoot: "/t3pane" })],
            threads: [threadShell],
          }),
        },
      ],
      threadDetails: {
        threadAtom: () => Atom.make(projection),
        isolatedTimelineVisibleTurnItemsAtom: () => Atom.make(projection.visibleTurnItems),
        pendingRequestsAtom: () => Atom.make<PendingThreadRequests | null>(pending),
      },
      threadCommands: {
        respondToUserInput: makeRuntimeCommand("respondToUserInput", (args: unknown) => {
          submitted.push(args);
        }),
        dismissUserInput: makeRuntimeCommand("dismissUserInput", (args: unknown) => {
          dismissed.push(args);
        }),
      },
    });

    const h = await createVirtualTtyHarness({
      runtime,
      configureAppState: (appState) => {
        appState.selectThread(envId, threadId);
        appState.pushPromptHistory("previous prompt from history");
      },
    });

    try {
      const surface = await h.mountSurface({
        id: "thread-ask",
        kind: "thread",
        primary: true,
        cols: 110,
        rows: 32,
        params: { environmentId: envId, threadId },
        title: "Thread",
      });
      await surface.waitForText("Choose a speed profile");

      const initialScreen = surface.getScreen();
      // Mode badge is INPUT rather than INSERT
      expect(initialScreen).toContain(" INPUT ");
      expect(initialScreen).not.toContain(" INSERT ");
      // Duplicate description "Fast — Fast" is omitted, distinct description is kept
      expect(initialScreen).not.toContain("— Fast");
      expect(initialScreen).toContain("— Default tradeoff");
      // Work-group starts collapsed (command text is hidden)
      expect(initialScreen).toContain("1 step");
      expect(initialScreen).not.toContain("hidden-work-group-command");

      // Up/Down must not recall composer prompt history, and g / Space must not hijack ask_question
      surface.emitKey({ name: "up" });
      surface.emitKey({ name: "down" });
      surface.emitKey({ name: "g", sequence: "g", raw: "g" });
      surface.emitKey({ name: "space", sequence: " ", raw: " " });
      expect(h.appState.getDraftText(threadId)).toBe("");
      expect(h.appState.overlay().kind).toBe("none");

      // Select option 1 on question 1 -> auto-advances to question 2 without leaking into composer
      surface.emitKey({ name: "1", sequence: "1", raw: "1" });
      await surface.waitForText("Choose a scope");
      expect(h.appState.getDraftText(threadId)).toBe("");

      // Navigate back and forward via keyboard
      surface.emitKey({ name: "left" });
      await surface.waitForText("Choose a speed profile");
      surface.emitKey({ name: "right" });
      await surface.waitForText("Choose a scope");

      // Select option 2 on question 2 and submit with Enter (must not fold/unfold work-group)
      surface.emitKey({ name: "2", sequence: "2", raw: "2" });
      surface.emitKey({ name: "return", sequence: "\r", raw: "\r" });

      await surface.waitForText("Response submitted");
      expect(submitted.length).toBe(1);
      expect(submitted[0]).toMatchObject({
        environmentId: envId,
        input: {
          threadId,
          requestId: RuntimeRequestId.make("ask-1"),
          answers: {
            q1: "fast",
            q2: "repo",
          },
        },
      });
      expect(h.appState.getDraftText(threadId)).toBe("");
      expect(surface.getScreen()).not.toContain("hidden-work-group-command");

      // Esc dismisses from keyboard without leaking into composer or toggling folds
      surface.emitKey({ name: "escape" });
      await surface.waitForText("Question dismissed");
      expect(dismissed.length).toBe(1);
      expect(h.appState.getDraftText(threadId)).toBe("");
      expect(surface.getScreen()).not.toContain("hidden-work-group-command");
    } finally {
      await h.cleanup();
    }
  });
});

describe("routePendingApprovalKey & relativizePathWithinRoot", () => {
  test("routePendingApprovalKey handles bare y/a/n/c and rejects meta/super/ctrl/option modified Chords", () => {
    const live = { responseCapability: "live" as const };
    expect(
      routePendingApprovalKey({
        approval: live,
        composerActive: false,
        composerEmpty: true,
        key: { name: "y" },
      }),
    ).toBe("accept");
    expect(
      routePendingApprovalKey({
        approval: live,
        composerActive: true,
        composerEmpty: true,
        key: { name: "a" },
      }),
    ).toBe("acceptForSession");
    expect(
      routePendingApprovalKey({
        approval: live,
        composerActive: false,
        composerEmpty: false,
        key: { name: "n" },
      }),
    ).toBe("decline");
    expect(
      routePendingApprovalKey({
        approval: live,
        composerActive: false,
        composerEmpty: true,
        key: { name: "c" },
      }),
    ).toBe("cancel");

    // Modified chords (Cmd+C, Cmd+A, Cmd+N, Cmd+Y, Meta+*, Ctrl+*, Option+*) must NEVER trigger approval
    for (const name of ["y", "a", "n", "c"]) {
      for (const mods of [
        { meta: true },
        { super: true },
        { ctrl: true },
        { option: true },
      ]) {
        expect(
          routePendingApprovalKey({
            approval: live,
            composerActive: false,
            composerEmpty: true,
            key: { name, ...mods },
          }),
        ).toBeNull();
      }
    }

    // Non-empty active composer blocks bare single-key chords
    expect(
      routePendingApprovalKey({
        approval: live,
        composerActive: true,
        composerEmpty: false,
        key: { name: "y" },
      }),
    ).toBeNull();
  });

  test("relativizePathWithinRoot enforces path-separator boundaries and handles sibling-prefix paths", () => {
    expect(relativizePathWithinRoot("/repo/src/app.ts", "/repo")).toBe("src/app.ts");
    expect(relativizePathWithinRoot("/repo/src/app.ts", "/repo/")).toBe("src/app.ts");
    expect(relativizePathWithinRoot("/repo/..hidden", "/repo")).toBe("..hidden");
    // Sibling directory sharing the same string prefix must NOT produce ../repo-other/file.ts
    expect(relativizePathWithinRoot("/repo-other/src/app.ts", "/repo")).toBe(
      "/repo-other/src/app.ts",
    );
    expect(relativizePathWithinRoot("/other/file.ts", "/repo")).toBe("/other/file.ts");
    expect(relativizePathWithinRoot("src/relative.ts", "/repo")).toBe("src/relative.ts");
    expect(relativizePathWithinRoot("/repo/src/app.ts", null)).toBe("/repo/src/app.ts");
  });
});
