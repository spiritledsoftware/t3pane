import { describe, expect, test } from "bun:test";
import {
  EnvironmentId,
  RunId,
  ScheduledTaskId,
  SecretRequestError,
  ThreadId,
  TurnItemId,
  type IssueDetail,
  type IssueSummary,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type PullRequestActivity,
  type PullRequestDetail,
  type PullRequestSummary,
  type ScheduledTask,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { createVirtualTtyHarness } from "./helpers/liveTuiHarness.ts";
import {
  DEFAULT_TEST_ENV_ID,
  DEFAULT_TEST_ISO,
  DEFAULT_TEST_PROJECT_ID,
  DEFAULT_TEST_PROVIDER_ID,
  createStubRuntime,
  makeProjectShell,
  makeRuntimeCommand,
  makeServerConfig,
  makeServerProvider,
  makeShellSnapshot,
  makeThreadProjection,
  makeThreadShell,
} from "./helpers/mockRuntime.ts";

const ENV = DEFAULT_TEST_ENV_ID;
const PROJ = DEFAULT_TEST_PROJECT_ID;
const THREAD = ThreadId.make("thread-cmd-1");
const NOW = DateTime.makeUnsafe(DEFAULT_TEST_ISO);

function typeText(
  emitKey: (partial: { readonly name: string; readonly sequence?: string }) => void,
  text: string,
) {
  for (const ch of text) {
    emitKey({ name: ch === " " ? "space" : ch, sequence: ch });
  }
}

describe("PullRequestsSurface command error handling & draft preservation", () => {
  const samplePr: PullRequestSummary = {
    projectId: PROJ,
    host: "github",
    repository: "spiritledsoftware/t3pane",
    number: 42,
    title: "Fix command failure handling",
    state: "open",
    isDraft: false,
    url: "https://github.com/spiritledsoftware/t3pane/pull/42",
    headBranch: "fix/cmd",
    baseBranch: "main",
    author: { login: "ian" },
    additions: 10,
    deletions: 2,
    changedFiles: 1,
    updatedAt: DEFAULT_TEST_ISO,
    createdAt: DEFAULT_TEST_ISO,
  } as unknown as PullRequestSummary;

  const sampleDetail: PullRequestDetail = {
    ...samplePr,
    body: "PR body",
    headSha: "abc1234",
    mergeability: "mergeable",
    capabilities: {
      diff: true,
      comment: true,
      actions: ["merge", "ready", "draft", "close", "reopen"],
      mergeMethods: ["merge", "squash", "rebase"],
      deleteBranch: true,
      search: true,
      review: {
        inlineComment: true,
        reply: true,
        resolve: true,
        verdicts: ["comment", "approve", "request-changes"],
      },
      reviewers: {
        request: true,
        listCandidates: true,
      },
    },
    viewerPermissions: {
      actions: ["merge", "ready", "draft", "close", "reopen"],
      comment: true,
      resolve: true,
      verdicts: ["comment", "approve", "request-changes"],
      requestReviewers: true,
    },
    mergeCapabilities: {
      merge: true,
      squash: true,
      rebase: true,
      "fast-forward": false,
    },
    autoMergeEnabled: false,
  } as unknown as PullRequestDetail;

  const sampleActivity: PullRequestActivity = {
    comments: [],
    reviews: [],
    commits: [],
    overviewThreads: [],
    reviewThreads: [
      {
        id: "rt-1",
        path: "src/app.ts",
        line: 12,
        isResolved: false,
        isOutdated: false,
        comments: [
          {
            id: "c-1",
            body: "Please check error handling",
            author: { login: "reviewer" },
            createdAt: DEFAULT_TEST_ISO,
            updatedAt: DEFAULT_TEST_ISO,
          },
        ],
      },
    ],
  } as unknown as PullRequestActivity;

  test("submitTopComment, linkPullRequest, submitFullReview, and submitThreadReply preserve drafts and report errors on failure", async () => {
    let commentShouldFail = true;
    let linkShouldFail = true;
    let reviewShouldFail = true;
    let replyShouldFail = true;
    let commentCalls = 0;
    let reviewCalls = 0;
    let replyCalls = 0;

    const project = makeProjectShell({ id: PROJ });
    const thread = makeThreadShell({ id: THREAD, projectId: PROJ, title: "Active PR thread" });
    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV,
          label: "Local",
          snapshot: makeShellSnapshot({ projects: [project], threads: [thread] }),
        },
      ],
      pullRequests: {
        list: () => Atom.make(AsyncResult.success({ entries: [samplePr] })),
        detail: () => Atom.make(AsyncResult.success(sampleDetail)),
        activity: () => Atom.make(AsyncResult.success(sampleActivity)),
        comment: makeRuntimeCommand("test:pr:comment", () => {
          commentCalls += 1;
          return commentShouldFail ? Effect.fail(new Error("comment boom")) : Effect.void;
        }),
        replyToThread: makeRuntimeCommand("test:pr:reply", () => {
          replyCalls += 1;
          return replyShouldFail ? Effect.fail(new Error("reply boom")) : Effect.void;
        }),
        submitReview: makeRuntimeCommand("test:pr:review", () => {
          reviewCalls += 1;
          return reviewShouldFail ? Effect.fail(new Error("review boom")) : Effect.void;
        }),
      },
      threadCommands: {
        linkPullRequest: makeRuntimeCommand("test:thread:linkPr", () =>
          linkShouldFail ? Effect.fail(new Error("link boom")) : Effect.void,
        ),
      },
    });

    const harness = await createVirtualTtyHarness({
      runtime,
      configureAppState: (s) => s.selectThread(ENV, THREAD),
    });

    try {
      const surface = await harness.mountSurface({
        kind: "pull-requests",
        cols: 120,
        rows: 40,
      });
      await surface.waitForText("Fix command failure handling");

      // 1. submitTopComment failure -> error toast, no success toast, composer stays open with draft
      surface.emitKey({ name: "c", sequence: "c" });
      await surface.waitForText("PR Comment:");
      typeText(surface.emitKey, "keep this draft");
      await surface.waitForText("keep this draft");
      surface.emitKey({ name: "return", sequence: "\r" });

      await surface.waitFor(() =>
        harness.appState.toasts().some((t) => t.level === "error" && t.message.includes("comment boom")),
      );
      expect(commentCalls).toBe(1);
      expect(harness.appState.toasts().some((t) => t.level === "success")).toBe(false);
      // Composer stayed open and preserved draft text
      expect(surface.getScreen()).toContain("PR Comment:");
      expect(surface.getScreen()).toContain("keep this draft");

      // Retry after fixing backend -> succeeds, closes composer, pushes success toast
      commentShouldFail = false;
      surface.emitKey({ name: "return", sequence: "\r" });
      await surface.waitFor(() =>
        harness.appState
          .toasts()
          .some((t) => t.level === "success" && t.message.includes("Commented on PR #42")),
      );
      expect(commentCalls).toBe(2);
      await surface.waitFor(() => !surface.getScreen().includes("PR Comment:"));

      // 2. 'l' linkPullRequest failure -> error toast, no success toast; then succeed
      surface.emitKey({ name: "l", sequence: "l" });
      await surface.waitFor(() =>
        harness.appState.toasts().some((t) => t.level === "error" && t.message.includes("link boom")),
      );
      expect(
        harness.appState.toasts().some((t) => t.message.includes("Linked PR #42")),
      ).toBe(false);

      linkShouldFail = false;
      surface.emitKey({ name: "l", sequence: "l" });
      await surface.waitFor(() =>
        harness.appState
          .toasts()
          .some((t) => t.level === "success" && t.message.includes("Linked PR #42")),
      );

      // 3a. submitFullReview validation failure & RPC failure preserve draft and keep bar open
      surface.emitKey({ name: "s", shift: true, sequence: "S" });
      await surface.waitForText("Submit Review");
      // Empty comment review -> validation warning, bar stays open
      surface.emitKey({ name: "return", sequence: "\r" });
      await surface.waitFor(() =>
        harness.appState
          .toasts()
          .some((t) => t.level === "warning" && t.message.includes("Add a review summary")),
      );
      expect(reviewCalls).toBe(0);
      expect(surface.getScreen()).toContain("Submit Review");

      typeText(surface.emitKey, "LGTM with notes");
      await surface.waitForText("LGTM with notes");
      surface.emitKey({ name: "return", sequence: "\r" });
      await surface.waitFor(() =>
        harness.appState
          .toasts()
          .some((t) => t.level === "error" && t.message.includes("review boom")),
      );
      expect(reviewCalls).toBe(1);
      expect(surface.getScreen()).toContain("Submit Review");
      expect(surface.getScreen()).toContain("LGTM with notes");

      reviewShouldFail = false;
      surface.emitKey({ name: "return", sequence: "\r" });
      await surface.waitFor(() =>
        harness.appState
          .toasts()
          .some((t) => t.level === "success" && t.message.includes("Submitted comment review on PR #42")),
      );
      await surface.waitFor(() => !surface.getScreen().includes("Submit Review"));

      // 3b. submitThreadReply failure preserves reply draft; retry succeeds
      surface.emitKey({ name: "2", sequence: "2" });
      await surface.waitForText("Please check error handling");
      surface.emitKey({ name: "p", sequence: "p" });
      await surface.waitForText("Reply:");
      typeText(surface.emitKey, "Good catch, fixed!");
      await surface.waitForText("Good catch, fixed!");
      surface.emitKey({ name: "return", sequence: "\r" });

      await surface.waitFor(() =>
        harness.appState.toasts().some((t) => t.level === "error" && t.message.includes("reply boom")),
      );
      expect(replyCalls).toBe(1);
      expect(surface.getScreen()).toContain("Reply:");
      expect(surface.getScreen()).toContain("Good catch, fixed!");

      replyShouldFail = false;
      surface.emitKey({ name: "return", sequence: "\r" });
      await surface.waitFor(() =>
        harness.appState
          .toasts()
          .some((t) => t.level === "success" && t.message.includes("Replied to review thread")),
      );
      await surface.waitFor(() => !surface.getScreen().includes("Reply:"));
    } finally {
      await harness.cleanup();
    }
  });
});

describe("ScheduledTasksSurface command error handling & create-form preservation", () => {
  const sampleTask: ScheduledTask = {
    id: ScheduledTaskId.make("task-1"),
    title: "Nightly audit",
    prompt: "Run checks",
    enabled: true,
    schedule: { type: "interval", everyMs: 3_600_000 },
    projectId: PROJ,
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: DEFAULT_TEST_PROVIDER_ID, model: "gemini-4-neon" },
    runtimeMode: "full-access",
    interactionMode: "default",
    runCount: 2,
    lastRunStatus: "never",
    lastRunQueued: false,
    lastRunInProgress: false,
    lastRunAt: null,
    lastRunError: null,
    nextRunAt: null,
    createdAt: DEFAULT_TEST_ISO,
    updatedAt: DEFAULT_TEST_ISO,
  } as unknown as ScheduledTask;

  test("toggleEnabled, runNow, deleteTask, and submitCreate check results and preserve form on error", async () => {
    let toggleFail = true;
    let runFail = true;
    let deleteFail = true;
    let upsertFail = true;
    let releaseDelete!: () => void;
    const deleteGate = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });

    const project = makeProjectShell({ id: PROJ });
    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV,
          label: "Local",
          snapshot: makeShellSnapshot({ projects: [project], threads: [] }),
          serverConfig: makeServerConfig({
            providers: [makeServerProvider()],
          }),
        },
      ],
      server: {
        scheduledTasksLive: (() =>
          Atom.make(AsyncResult.success({ tasks: [sampleTask] }))) as never,
        setScheduledTaskEnabled: makeRuntimeCommand<any, any, any>("test:sched:enable", () =>
          toggleFail ? Effect.fail(new Error("toggle boom")) : Effect.succeed({ task: sampleTask }),
        ),
        runScheduledTaskNow: makeRuntimeCommand<any, any, any>("test:sched:run", () =>
          runFail ? Effect.fail(new Error("run boom")) : Effect.succeed({ task: sampleTask }),
        ),
        deleteScheduledTask: makeRuntimeCommand<any, any, any>("test:sched:delete", () =>
          Effect.promise(() => deleteGate).pipe(
            Effect.flatMap(() =>
              deleteFail
                ? Effect.fail(new Error("delete boom"))
                : Effect.succeed({ id: sampleTask.id }),
            ),
          ),
        ),
        upsertScheduledTask: makeRuntimeCommand<any, any, any>("test:sched:upsert", () =>
          upsertFail ? Effect.fail(new Error("upsert boom")) : Effect.succeed({ task: sampleTask }),
        ),
      },
    });

    const harness = await createVirtualTtyHarness({ runtime });
    try {
      const surface = await harness.mountSurface({
        kind: "scheduled-tasks",
        cols: 120,
        rows: 40,
      });
      await surface.waitForText("Nightly audit");

      // 4a. toggleEnabled failure -> error toast, no Paused toast
      surface.emitKey({ name: "e", sequence: "e" });
      await surface.waitFor(() =>
        harness.appState.toasts().some((t) => t.level === "error" && t.message.includes("toggle boom")),
      );
      expect(harness.appState.toasts().some((t) => t.message.includes("Paused task"))).toBe(false);

      // 4b. runNow failure -> error toast, no Triggered toast
      surface.emitKey({ name: "r", sequence: "r" });
      await surface.waitFor(() =>
        harness.appState.toasts().some((t) => t.level === "error" && t.message.includes("run boom")),
      );
      expect(harness.appState.toasts().some((t) => t.message.includes("Triggered"))).toBe(false);

      // 4c. deleteTask awaits result before toasting and reports error on failure
      surface.emitKey({ name: "d", sequence: "d" });
      await surface.waitFor(() => harness.appState.overlay().kind === "confirm");
      const overlay = harness.appState.overlay();
      if (overlay.kind !== "confirm") throw new Error("Expected confirm overlay");
      harness.appState.setOverlay({ kind: "none" });
      overlay.onConfirm();
      // Must NOT push "Deleted task" synchronously before completion!
      expect(harness.appState.toasts().some((t) => t.message.includes("Deleted task"))).toBe(false);
      releaseDelete();
      await surface.waitFor(() =>
        harness.appState.toasts().some((t) => t.level === "error" && t.message.includes("delete boom")),
      );
      expect(harness.appState.toasts().some((t) => t.message.includes("Deleted task"))).toBe(false);

      // 5. submitCreate failure keeps form open with typed values and shows inline error + error toast
      surface.emitKey({ name: "n", sequence: "n" });
      await surface.waitForText("New Scheduled Task");
      typeText(surface.emitKey, "Weekly cleanup");
      surface.emitKey({ name: "tab", sequence: "\t" }); // schedule
      surface.emitKey({ name: "tab", sequence: "\t" }); // prompt
      typeText(surface.emitKey, "Prune stale branches");
      await surface.waitForText("Prune stale branches");
      surface.emitKey({ name: "return", sequence: "\r" });

      await surface.waitFor(() =>
        harness.appState.toasts().some((t) => t.level === "error" && t.message.includes("upsert boom")),
      );
      await surface.waitForText("upsert boom");
      expect(harness.appState.toasts().some((t) => t.message.includes("Created scheduled task"))).toBe(
        false,
      );
      expect(surface.getScreen()).toContain("New Scheduled Task");
      expect(surface.getScreen()).toContain("Weekly cleanup");
      expect(surface.getScreen()).toContain("Prune stale branches");

      // Retry after backend succeeds -> closes form and pushes success toast
      upsertFail = false;
      surface.emitKey({ name: "return", sequence: "\r" });
      await surface.waitFor(() =>
        harness.appState
          .toasts()
          .some((t) => t.level === "success" && t.message.includes('Created scheduled task "Weekly cleanup"')),
      );
      await surface.waitFor(() => !surface.getScreen().includes("New Scheduled Task"));
    } finally {
      await harness.cleanup();
    }
  });
});

describe("IssuesSurface comment error handling", () => {
  const sampleIssue: IssueSummary = {
    projectId: PROJ,
    tracker: "github",
    scope: "spiritledsoftware/t3pane",
    key: "#121",
    displayKey: "#121",
    title: "Fix silent UI command errors",
    url: "https://github.com/spiritledsoftware/t3pane/issues/121",
    state: { name: "open", category: "open" },
    updatedAt: DEFAULT_TEST_ISO,
    createdAt: DEFAULT_TEST_ISO,
  } as unknown as IssueSummary;

  const sampleDetail: IssueDetail = {
    ...sampleIssue,
    body: "Issue description",
    comments: [],
  } as unknown as IssueDetail;

  test("preserves comment draft and surfaces error toast when issues.comment fails", async () => {
    let failComment = true;
    const project = makeProjectShell({ id: PROJ });
    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV,
          label: "Local",
          snapshot: makeShellSnapshot({ projects: [project], threads: [] }),
        },
      ],
      issues: {
        list: () => Atom.make(AsyncResult.success({ entries: [sampleIssue] })),
        detail: () => Atom.make(AsyncResult.success(sampleDetail)),
        comment: makeRuntimeCommand("test:issues:comment", () =>
          failComment ? Effect.fail(new Error("issue comment boom")) : Effect.void,
        ),
      },
    });

    const harness = await createVirtualTtyHarness({ runtime });
    try {
      const surface = await harness.mountSurface({
        kind: "issues",
        cols: 120,
        rows: 40,
      });
      await surface.waitForText("Fix silent UI command errors");

      surface.emitKey({ name: "c", sequence: "c" });
      await surface.waitForText("Comment:");
      typeText(surface.emitKey, "Investigating this now");
      await surface.waitForText("Investigating this now");
      surface.emitKey({ name: "return", sequence: "\r" });

      await surface.waitFor(() =>
        harness.appState
          .toasts()
          .some((t) => t.level === "error" && t.message.includes("issue comment boom")),
      );
      expect(harness.appState.toasts().some((t) => t.message.includes("Commented on #121"))).toBe(
        false,
      );
      expect(surface.getScreen()).toContain("Comment:");
      expect(surface.getScreen()).toContain("Investigating this now");

      failComment = false;
      surface.emitKey({ name: "return", sequence: "\r" });
      await surface.waitFor(() =>
        harness.appState
          .toasts()
          .some((t) => t.level === "success" && t.message.includes("Commented on #121")),
      );
      await surface.waitFor(() => !surface.getScreen().includes("Comment:"));
    } finally {
      await harness.cleanup();
    }
  });
});

describe("OverlaySurface handoff and add-project error handling", () => {
  test("handoff onSelect surfaces failure, blocks duplicate in-flight submits, and keeps overlay open until succeeded", async () => {
    let handoffFail = true;
    let handoffCalls = 0;
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    const peerEnv = EnvironmentId.make("env-remote");
    const runtime = createStubRuntime({
      handoff: {
        options: () =>
          Atom.make(
            AsyncResult.success({
              options: [
                {
                  environmentId: peerEnv,
                  label: "Remote Box",
                  projectId: PROJ,
                },
              ],
            }),
          ),
        start: makeRuntimeCommand("test:handoff:start", () => {
          handoffCalls += 1;
          if (handoffFail) return Effect.fail(new Error("handoff boom"));
          return Effect.promise(() => secondGate);
        }),
      },
    });

    const harness = await createVirtualTtyHarness({
      runtime,
      configureAppState: (s) =>
        s.setOverlay({ kind: "handoff", environmentId: ENV, threadId: THREAD }),
    });

    try {
      const surface = await harness.mountSurface({
        kind: "overlay",
        cols: 120,
        rows: 40,
      });
      await surface.waitForText("Remote Box");

      surface.emitKey({ name: "return", sequence: "\r" });
      await surface.waitFor(() =>
        harness.appState.toasts().some((t) => t.level === "error" && t.message.includes("handoff boom")),
      );
      expect(handoffCalls).toBe(1);
      expect(harness.appState.toasts().some((t) => t.message.includes("Handoff started"))).toBe(false);
      expect(harness.appState.overlay().kind).toBe("handoff");

      handoffFail = false;
      surface.emitKey({ name: "return", sequence: "\r" });
      surface.emitKey({ name: "return", sequence: "\r" });
      await new Promise((r) => setTimeout(r, 20));
      expect(handoffCalls).toBe(2);
      releaseSecond();
      await surface.waitFor(() =>
        harness.appState
          .toasts()
          .some((t) => t.level === "success" && t.message.includes("Handoff started to Remote Box")),
      );
      await surface.waitFor(() => harness.appState.overlay().kind === "none");
    } finally {
      releaseSecond();
      await harness.cleanup();
    }
  });

  test("add-project submit awaits projects.create, preserves input on failure, and closes only on success", async () => {
    let createFail = true;
    const project = makeProjectShell({ id: PROJ });
    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV,
          label: "Local",
          snapshot: makeShellSnapshot({ projects: [project], threads: [] }),
        },
      ],
      projects: {
        create: makeRuntimeCommand("test:projects:create", () =>
          createFail ? Effect.fail(new Error("project create boom")) : Effect.void,
        ),
      },
    });

    const harness = await createVirtualTtyHarness({
      runtime,
      configureAppState: (s) => s.setOverlay({ kind: "add-project" }),
    });

    try {
      const surface = await harness.mountSurface({
        kind: "overlay",
        cols: 120,
        rows: 40,
      });
      await surface.waitForText("Workspace directory path:");

      surface.emitKey({ name: "return", sequence: "\r" });
      await surface.waitFor(() =>
        harness.appState
          .toasts()
          .some((t) => t.level === "error" && t.message.includes("project create boom")),
      );
      expect(harness.appState.toasts().some((t) => t.message.includes("Added project"))).toBe(false);
      expect(harness.appState.overlay().kind).toBe("add-project");

      createFail = false;
      surface.emitKey({ name: "return", sequence: "\r" });
      await surface.waitFor(() =>
        harness.appState
          .toasts()
          .some((t) => t.level === "success" && t.message.includes("Added project")),
      );
      await surface.waitFor(() => harness.appState.overlay().kind === "none");
    } finally {
      await harness.cleanup();
    }
  });
});

describe("T3UiProvider dispatchCommand thread.regenerateTitle, thread.settle, thread.pin", () => {
  test("surfaces failure toasts instead of success/info toasts when commands fail", async () => {
    let failRegen = true;
    let failSettle = true;
    let failPin = true;

    const project = makeProjectShell({ id: PROJ });
    const thread = makeThreadShell({ id: THREAD, projectId: PROJ, title: "Target thread" });
    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV,
          label: "Local",
          snapshot: makeShellSnapshot({ projects: [project], threads: [thread] }),
        },
      ],
      threadCommands: {
        armTitleRegeneration: makeRuntimeCommand("test:thread:regen", () =>
          failRegen ? Effect.fail(new Error("regen boom")) : Effect.void,
        ),
        settle: makeRuntimeCommand("test:thread:settle", () =>
          failSettle ? Effect.fail(new Error("settle boom")) : Effect.void,
        ),
        unsettle: makeRuntimeCommand("test:thread:unsettle", () =>
          failSettle ? Effect.fail(new Error("unsettle boom")) : Effect.void,
        ),
        pin: makeRuntimeCommand("test:thread:pin", () =>
          failPin ? Effect.fail(new Error("pin boom")) : Effect.void,
        ),
        unpin: makeRuntimeCommand("test:thread:unpin", () =>
          failPin ? Effect.fail(new Error("unpin boom")) : Effect.void,
        ),
      },
    });

    const harness = await createVirtualTtyHarness({
      runtime,
      configureAppState: (s) => s.selectThread(ENV, THREAD),
    });

    try {
      const mounted = await harness.mountWithUi({
        kind: "thread",
        cols: 120,
        rows: 40,
      });

      await mounted.ui.dispatchCommand("thread.regenerateTitle");
      await mounted.ui.dispatchCommand("thread.settle");
      await mounted.ui.dispatchCommand("thread.pin");

      const errorToasts = harness.appState.toasts().filter((t) => t.level === "error");
      expect(errorToasts.some((t) => t.message.includes("regen boom"))).toBe(true);
      expect(errorToasts.some((t) => t.message.includes("settle boom"))).toBe(true);
      expect(errorToasts.some((t) => t.message.includes("pin boom"))).toBe(true);
      expect(
        harness.appState
          .toasts()
          .some((t) =>
            ["Title regeneration requested", "Thread settled", "Thread pinned"].includes(t.message),
          ),
      ).toBe(false);

      failRegen = false;
      failSettle = false;
      failPin = false;
      await mounted.ui.dispatchCommand("thread.regenerateTitle");
      await mounted.ui.dispatchCommand("thread.settle");
      await mounted.ui.dispatchCommand("thread.pin");

      expect(
        harness.appState.toasts().some((t) => t.message === "Title regeneration requested"),
      ).toBe(true);
      expect(harness.appState.toasts().some((t) => t.message === "Thread settled")).toBe(true);
      expect(harness.appState.toasts().some((t) => t.message === "Thread pinned")).toBe(true);
    } finally {
      await harness.cleanup();
    }
  });
});

describe("ThreadSurface secret_request wiring", () => {
  test("masks input, preserves secret on RPC failure, and calls server.answerSecretRequest on save", async () => {
    let answerFail = true;
    const receivedInputs: unknown[] = [];
    const runId = RunId.make("run-sec-1");
    const secretItemId = TurnItemId.make("item-sec-1");

    const secretItem: OrchestrationV2TurnItem = {
      id: secretItemId,
      threadId: THREAD,
      runId,
      type: "secret_request",
      status: "in_progress",
      label: "OPENAI_API_KEY",
      reason: "Needed to run API integration tests.",
      secretStatus: "pending",
      createdAt: NOW,
      updatedAt: NOW,
    } as unknown as OrchestrationV2TurnItem;

    const answeredItem: OrchestrationV2TurnItem = {
      id: TurnItemId.make("item-sec-2"),
      threadId: THREAD,
      runId,
      type: "secret_request",
      status: "completed",
      label: "DONE_SECRET",
      reason: "Already supplied",
      secretStatus: "saved",
      createdAt: NOW,
      updatedAt: NOW,
    } as unknown as OrchestrationV2TurnItem;

    const project = makeProjectShell({ id: PROJ });
    const thread = makeThreadShell({
      id: THREAD,
      projectId: PROJ,
      title: "Secret request thread",
      itemCount: 2,
      visibleItemCount: 2,
    });
    const visibleTurnItems: OrchestrationV2ThreadProjection["visibleTurnItems"] = [
      {
        position: 0,
        visibility: "local",
        sourceThreadId: THREAD,
        sourceItemId: answeredItem.id,
        item: answeredItem,
      },
      {
        position: 1,
        visibility: "local",
        sourceThreadId: THREAD,
        sourceItemId: secretItem.id,
        item: secretItem,
      },
    ];
    const projection = makeThreadProjection({
      thread,
      visibleTurnItems,
    });
    const projAtom = Atom.make(projection);
    const visAtom = Atom.make(visibleTurnItems);

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV,
          label: "Local",
          snapshot: makeShellSnapshot({ projects: [project], threads: [thread] }),
        },
      ],
      threadDetails: {
        threadAtom: () => projAtom,
        isolatedTimelineVisibleTurnItemsAtom: () => visAtom,
      },
      server: {
        answerSecretRequest: makeRuntimeCommand<any, any, any>(
          "test:server:answerSecretRequest",
          (arg: unknown) => {
            receivedInputs.push(arg);
            return answerFail
              ? Effect.fail(new SecretRequestError({ reason: "store_failed" }))
              : Effect.void;
          },
        ),
      },
    });

    const harness = await createVirtualTtyHarness({
      runtime,
      configureAppState: (s) => s.selectThread(ENV, THREAD),
    });

    try {
      const surface = await harness.mountSurface({
        kind: "thread",
        cols: 120,
        rows: 40,
      });
      await surface.waitForText("Secret Request · OPENAI_API_KEY");
      const initialScreen = surface.getScreen();
      expect(initialScreen).toContain("Saved securely and kept private");
      expect(initialScreen).toContain("Save securely");
      expect(initialScreen).toContain("Decline");

      // Exit composer INSERT mode to NORMAL mode (last block is secret_request), press Enter to focus secret field
      surface.emitKey({ name: "escape", sequence: "\x1b" });
      surface.emitKey({ name: "return", sequence: "\r" });
      await surface.waitForText("Enter save · Esc blur");

      // Type secret value -> must be masked with bullets, NEVER shown in plaintext
      typeText(surface.emitKey, "sk-real-secret-999");
      await surface.waitForText("••••••••");
      expect(surface.getScreen()).not.toContain("sk-real-secret-999");

      // Submit while backend fails -> error surfaced, secret preserved (still masked), no fake toast
      surface.emitKey({ name: "return", sequence: "\r" });
      await surface.waitFor(() =>
        harness.appState
          .toasts()
          .some((t) => t.level === "error" && t.message.includes("Could not store the secret.")),
      );
      await surface.waitForText("Could not store the secret.");
      expect(receivedInputs).toHaveLength(1);
      expect(surface.getScreen()).toContain("••••••••");
      expect(surface.getScreen()).not.toContain("sk-real-secret-999");
      expect(harness.appState.toasts().some((t) => t.message.includes("Secret captured"))).toBe(
        false,
      );

      // Retry after backend succeeds -> sends exact secret payload and pushes success toast
      answerFail = false;
      surface.emitKey({ name: "return", sequence: "\r" });
      await surface.waitFor(() =>
        harness.appState
          .toasts()
          .some((t) => t.level === "success" && t.message === "Secret saved securely"),
      );
      expect(receivedInputs).toHaveLength(2);
      expect(receivedInputs[1]).toEqual({
        environmentId: ENV,
        input: {
          threadId: THREAD,
          turnItemId: secretItemId,
          answer: { type: "save", secret: "sk-real-secret-999" },
        },
      });
    } finally {
      await harness.cleanup();
    }
  });

  test("locks secret input/paste during in-flight submit and prunes state when item leaves pending", async () => {
    const runId = RunId.make("run-sec-lock");
    const secretItemId = TurnItemId.make("item-sec-lock");
    const receivedInputs: unknown[] = [];
    let releaseRpc!: () => void;
    const rpcGate = new Promise<void>((resolve) => {
      releaseRpc = resolve;
    });

    const pendingItem: OrchestrationV2TurnItem = {
      id: secretItemId,
      threadId: THREAD,
      runId,
      type: "secret_request",
      status: "in_progress",
      label: "DEPLOY_TOKEN",
      reason: "Required for release step.",
      secretStatus: "pending",
      createdAt: NOW,
      updatedAt: NOW,
    } as unknown as OrchestrationV2TurnItem;

    const project = makeProjectShell({ id: PROJ });
    const thread = makeThreadShell({
      id: THREAD,
      projectId: PROJ,
      title: "Secret lock & cleanup thread",
      itemCount: 1,
      visibleItemCount: 1,
    });
    const makeVisible = (item: OrchestrationV2TurnItem): OrchestrationV2ThreadProjection["visibleTurnItems"] => [
      {
        position: 0,
        visibility: "local",
        sourceThreadId: THREAD,
        sourceItemId: item.id,
        item,
      },
    ];
    const initialVisible = makeVisible(pendingItem);
    const projAtom = Atom.make(makeThreadProjection({ thread, visibleTurnItems: initialVisible }));
    const visAtom = Atom.make(initialVisible);

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV,
          label: "Local",
          snapshot: makeShellSnapshot({ projects: [project], threads: [thread] }),
        },
      ],
      threadDetails: {
        threadAtom: () => projAtom,
        isolatedTimelineVisibleTurnItemsAtom: () => visAtom,
      },
      server: {
        answerSecretRequest: makeRuntimeCommand<any, any, any>(
          "test:server:answerSecretRequest:locked",
          (arg: unknown) => {
            receivedInputs.push(arg);
            return Effect.promise(() => rpcGate);
          },
        ),
      },
    });

    const harness = await createVirtualTtyHarness({
      runtime,
      configureAppState: (s) => s.selectThread(ENV, THREAD),
    });

    try {
      const surface = await harness.mountSurface({
        kind: "thread",
        cols: 120,
        rows: 40,
      });
      await surface.waitForText("Secret Request · DEPLOY_TOKEN");

      // Focus secret input and type initial value
      surface.emitKey({ name: "escape", sequence: "\x1b" });
      surface.emitKey({ name: "return", sequence: "\r" });
      await surface.waitForText("Enter save · Esc blur");
      typeText(surface.emitKey, "tok-abc");
      await surface.waitForText("•••••••");

      // Submit once -> enters "Saving…" state
      surface.emitKey({ name: "return", sequence: "\r" });
      await surface.waitForText("Saving…");
      expect(receivedInputs).toHaveLength(1);

      // Concurrent duplicate submit + typing + paste while in-flight must NOT clear "Saving…" or mutate value
      surface.emitKey({ name: "return", sequence: "\r" });
      typeText(surface.emitKey, "EXTRA");
      surface.renderer.keyInput.processPaste(new TextEncoder().encode("PASTED"));
      await new Promise((r) => setTimeout(r, 30));
      expect(receivedInputs).toHaveLength(1);
      expect(surface.getScreen()).toContain("Saving…");

      // Now externally cancel the secret request while still mounted -> prunes state & blurs secret focus
      const cancelledItem: OrchestrationV2TurnItem = {
        ...pendingItem,
        status: "cancelled",
        secretStatus: "cancelled",
      } as unknown as OrchestrationV2TurnItem;
      const cancelledVisible = makeVisible(cancelledItem);
      runtime.registry.set(visAtom, cancelledVisible);
      runtime.registry.set(
        projAtom,
        makeThreadProjection({ thread, visibleTurnItems: cancelledVisible }),
      );
      await surface.waitForText("Request ended");

      // Focus must no longer be trapped in the removed secret field: pressing 'i' enters INSERT mode
      surface.emitKey({ name: "i", sequence: "i" });
      await surface.waitForText("INSERT");

      // Finish the deferred RPC cleanly
      releaseRpc();
      await new Promise((r) => setTimeout(r, 20));
      expect(receivedInputs).toHaveLength(1);
      expect(receivedInputs[0]).toEqual({
        environmentId: ENV,
        input: {
          threadId: THREAD,
          turnItemId: secretItemId,
          answer: { type: "save", secret: "tok-abc" },
        },
      });
    } finally {
      releaseRpc();
      await harness.cleanup();
    }
  });
});
