import { describe, expect, test } from "bun:test";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  type IssueInvolvement,
  type IssueListState,
  type PullRequestInvolvement,
  type PullRequestListState,
  type WorkflowRunsSnapshot,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { Atom, AsyncResult } from "effect/reactivity";
import { createComponent } from "solid-js";
import { SinglePaneShell } from "../src/ui/surfaces/SinglePaneShell.tsx";
import { WorkflowsSurface } from "../src/ui/surfaces/WorkflowsSurface.tsx";
import { getIcons } from "../src/ui/theme/icons.ts";
import { createVirtualTtyHarness, makeKeyEvent } from "./helpers/liveTuiHarness.ts";
import {
  createStubRuntime,
  makeProjectShell,
  makeServerConfig,
  makeShellSnapshot,
} from "./helpers/mockRuntime.ts";

const ENV_LOCAL = EnvironmentId.make("env-local");
const PROJ_A = ProjectId.make("proj-a");

function makePrEntry(overrides: {
  readonly number: number;
  readonly title: string;
  readonly repository: string;
  readonly state?: PullRequestListState;
}) {
  return {
    projectId: PROJ_A,
    host: "github",
    repository: overrides.repository,
    number: overrides.number,
    title: overrides.title,
    url: `https://github.com/${overrides.repository}/pull/${overrides.number}`,
    state: overrides.state ?? "open",
    isDraft: false,
    baseBranch: "main",
    headBranch: `feat/${overrides.number}`,
    author: { login: "ian" },
    additions: 12,
    deletions: 4,
    updatedAt: "2026-12-20T12:00:00.000Z",
    stack: null,
  };
}

function makeIssueEntry(overrides: {
  readonly key: string;
  readonly title: string;
  readonly scope: string;
  readonly tracker?: string;
  readonly stateName?: string;
}) {
  return {
    projectId: PROJ_A,
    tracker: overrides.tracker ?? "github",
    scope: overrides.scope,
    key: overrides.key,
    displayKey: `#${overrides.key}`,
    title: overrides.title,
    url: `https://github.com/${overrides.scope}/issues/${overrides.key}`,
    state: { name: overrides.stateName ?? "open" },
    updatedAt: "2026-12-20T12:00:00.000Z",
  };
}

describe("issue #90: mounted PullRequestsSurface filter parity and narrow-width hints", () => {
  test("cycles state and involvement via f/w, keeps inline hints at 80x24 Single-Pane, and isolates composers", async () => {
    const listQueries: Array<{
      readonly state: PullRequestListState;
      readonly involvement: PullRequestInvolvement;
    }> = [];

    const pr = makePrEntry({
      number: 90,
      title: "Add keyboard filter parity",
      repository: "spiritledsoftware/t3pane",
    });

    const prDetail = {
      ...pr,
      headSha: "abc1234",
      body: "Pull request body",
      checks: [],
      mergeability: "mergeable",
      capabilities: {
        diff: true,
        comment: true,
        actions: ["merge"],
        mergeMethods: ["squash"],
        deleteBranch: false,
        search: true,
        review: {
          inlineComment: true,
          reply: true,
          resolve: true,
          verdicts: ["comment", "approve"],
        },
        reviewers: { request: false, listCandidates: false },
      },
      viewerPermissions: {
        actions: ["merge"],
        comment: true,
        resolve: true,
        verdicts: ["comment", "approve"],
        requestReviewers: false,
      },
      mergeCapabilities: { squash: true },
    };

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          snapshot: makeShellSnapshot({
            projects: [makeProjectShell({ id: PROJ_A, title: "t3pane", workspaceRoot: "/ws/t3pane" })],
          }),
        },
      ],
      pullRequests: {
        list: (arg: { readonly input: { readonly state: PullRequestListState; readonly involvement: PullRequestInvolvement } }) => {
          listQueries.push({ state: arg.input.state, involvement: arg.input.involvement });
          return Atom.make(AsyncResult.success({ entries: [pr] }));
        },
        detail: () => Atom.make(AsyncResult.success(prDetail)),
      },
    });

    const h = await createVirtualTtyHarness({
      runtime,
      configureAppState: (appState) => {
        appState.setSingleMainView("pull-requests");
        appState.setFocusedRegion("main");
      },
    });

    try {
      // 80x24 Single-Pane: 24-col Sidebar + 56-col Main Surface
      const shell = await h.mountWithUi({
        id: "main",
        kind: "single-shell",
        primary: true,
        cols: 80,
        rows: 24,
        renderChild: () => createComponent(SinglePaneShell, {}),
      });

      await shell.waitForText("Pull Requests");
      await shell.waitForText("f:open");
      await shell.waitForText("w:all");

      expect(listQueries.at(-1)).toEqual({ state: "open", involvement: "all" });

      // Press f -> merged
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "f" }));
      await shell.waitForText("f:merged");
      expect(listQueries.at(-1)).toEqual({ state: "merged", involvement: "all" });

      // Press w -> reviewing (displayed as review)
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "w" }));
      await shell.waitForText("w:review");
      expect(listQueries.at(-1)).toEqual({ state: "merged", involvement: "reviewing" });

      // Modified Chords do not cycle filters (avoid alt+w which is global rightPanel.close)
      const countBeforeModified = listQueries.length;
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "f", meta: true }));
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "w", ctrl: true }));
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "f", shift: true }));
      await new Promise((r) => setTimeout(r, 30));
      expect(listQueries.length).toBe(countBeforeModified);

      // Search focus isolates f and w
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "/" }));
      await new Promise((r) => setTimeout(r, 20));
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "f" }));
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "w" }));
      await new Promise((r) => setTimeout(r, 20));
      expect(listQueries.at(-1)).toEqual({ state: "merged", involvement: "reviewing" });
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "escape" }));

      // Comment composer isolates f and w
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "c" }));
      await shell.waitForText("PR Comment:");
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "f" }));
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "w" }));
      await new Promise((r) => setTimeout(r, 20));
      expect(listQueries.at(-1)).toEqual({ state: "merged", involvement: "reviewing" });
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "escape" }));

      // Submit Review composer isolates f and w
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "s", shift: true }));
      await shell.waitForText("Submit Review");
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "f" }));
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "w" }));
      await new Promise((r) => setTimeout(r, 20));
      expect(listQueries.at(-1)).toEqual({ state: "merged", involvement: "reviewing" });
    } finally {
      await h.cleanup();
    }
  });
});

describe("issue #90: mounted IssuesSurface filter parity, multi-repo scope, and unclipped detail header", () => {
  test("cycles filters, isolates composers, keeps multi-repo scope visible at 100x30, and keeps detail header + o open visible with tall body", async () => {
    const listQueries: Array<{
      readonly state: IssueListState;
      readonly involvement: IssueInvolvement;
    }> = [];

    const issues = [
      makeIssueEntry({
        key: "90",
        title: "Keyboard filter parity across surfaces",
        scope: "spiritledsoftware/t3pane",
        tracker: "github",
        stateName: "In review",
      }),
      makeIssueEntry({
        key: "355",
        title: "Cloud worker dispatch",
        scope: "spiritledsoftware/t3code-cloud",
        tracker: "linear",
        stateName: "In Progress",
      }),
      makeIssueEntry({
        key: "275",
        title: "Test scratch dirs",
        scope: "spiritledsoftware/neopane",
        tracker: "github",
        stateName: "Backlog",
      }),
    ];

    const tallBody = Array.from(
      { length: 40 },
      (_, idx) => `Line ${idx + 1}: Detailed issue description paragraph for scroll overflow check.`,
    ).join("\n\n");

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          snapshot: makeShellSnapshot({
            projects: [makeProjectShell({ id: PROJ_A, title: "t3pane", workspaceRoot: "/ws/t3pane" })],
          }),
        },
      ],
      issues: {
        list: (arg: { readonly input: { readonly state: IssueListState; readonly involvement: IssueInvolvement } }) => {
          listQueries.push({ state: arg.input.state, involvement: arg.input.involvement });
          return Atom.make(AsyncResult.success({ entries: issues }));
        },
        detail: () =>
          Atom.make(
            AsyncResult.success({
              ...issues[0]!,
              body: tallBody,
              comments: [],
            }),
          ),
      },
    });

    const h = await createVirtualTtyHarness({
      runtime,
      configureAppState: (appState) => {
        appState.setSingleMainView("issues");
        appState.setFocusedRegion("main");
      },
    });

    try {
      // 100x30 Single-Pane: 30-col Sidebar + 70-col Main Surface (listWidth=25 -> inner ~21)
      const shell = await h.mountWithUi({
        id: "main",
        kind: "single-shell",
        primary: true,
        cols: 100,
        rows: 30,
        renderChild: () => createComponent(SinglePaneShell, {}),
      });

      await shell.waitForText("Issues");
      await shell.waitForText("o open");
      await shell.waitForText("t3pane");

      const screen100 = shell.getScreen();
      // Multi-repo rows remain distinguishable alongside tracker and state
      expect(screen100).toContain("t3pane");
      expect(screen100).toContain("t3code");
      expect(screen100).toContain("neopane");
      // Detail header & o open stay visible even with a 40-paragraph tall body
      expect(screen100).toContain("t Thread");
      expect(screen100).toContain("c Comment");
      expect(screen100).toContain("o open");
      // Inline filter hints are visible
      expect(screen100).toContain("f:");
      expect(screen100).toContain("w:");

      // Press f -> closed, w -> assigned
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "f" }));
      await shell.waitFor(() => listQueries.at(-1)?.state === "closed", {
        description: "f cycles issue state to closed",
      });
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "w" }));
      await shell.waitFor(() => listQueries.at(-1)?.involvement === "assigned", {
        description: "w cycles issue involvement to assigned",
      });

      // Comment composer isolates f and w
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "c" }));
      await shell.waitForText("Comment:");
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "f" }));
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "w" }));
      await new Promise((r) => setTimeout(r, 20));
      expect(listQueries.at(-1)).toEqual({ state: "closed", involvement: "assigned" });
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "escape" }));

      // Resize down to 80x24 Single-Pane (mainWidth = 56): header, o open, and f:/w: hints remain visible
      await shell.resize(80, 24);
      await shell.waitForText("o open");
      const screen80 = shell.getScreen();
      expect(screen80).toContain("o open");
      expect(screen80).toContain("f:");
      expect(screen80).toContain("w:assigned");

      // Resize up to 120x30 Single-Pane: header, o open, and multi-repo rows remain visible
      await shell.resize(120, 30);
      await shell.waitForText("o open");
      const screen120 = shell.getScreen();
      expect(screen120).toContain("o open");
      expect(screen120).toContain("t3pane");
      expect(screen120).toContain("t3code");
      expect(screen120).toContain("neopane");
    } finally {
      await h.cleanup();
    }
  });
});

describe("issue #90: mounted WorkflowsSurface Registered Workflow Definitions empty states", () => {
  const emptySnapshot: WorkflowRunsSnapshot = {
    workflows: [],
    runs: [],
    questions: [],
  };

  test("renders warning glyph and Settings g s hint when workflows are disabled", async () => {
    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          snapshot: makeShellSnapshot({}),
          serverConfig: makeServerConfig({
            settings: { ...DEFAULT_SERVER_SETTINGS, workflowsEnabled: false },
          }),
        },
      ],
      server: {
        workflowsLive: () => Atom.make(AsyncResult.success(emptySnapshot)),
      },
    });

    const h = await createVirtualTtyHarness({ runtime });
    try {
      const pane = await h.mountWithUi({
        id: "workflows",
        kind: "workflows",
        primary: true,
        cols: 100,
        rows: 26,
        renderChild: () => createComponent(WorkflowsSurface, { standalone: true }),
      });

      await pane.waitForText("Registered Workflow Definitions");
      await pane.waitForText("No workflow definitions are registered.");
      const screen = pane.getScreen();
      const warningIcon = getIcons(false).warning;
      expect(screen).toContain(`${warningIcon} No workflow definitions are registered.`);
      expect(screen).toContain("Settings");
      expect(screen).toContain("g s");
    } finally {
      await h.cleanup();
    }
  });

  test("renders enabled empty state when workflows are enabled with zero definitions", async () => {
    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          snapshot: makeShellSnapshot({}),
          serverConfig: makeServerConfig({
            settings: { ...DEFAULT_SERVER_SETTINGS, workflowsEnabled: true },
          }),
        },
      ],
      server: {
        workflowsLive: () => Atom.make(AsyncResult.success(emptySnapshot)),
      },
    });

    const h = await createVirtualTtyHarness({ runtime });
    try {
      const pane = await h.mountWithUi({
        id: "workflows",
        kind: "workflows",
        primary: true,
        cols: 100,
        rows: 26,
        renderChild: () => createComponent(WorkflowsSurface, { standalone: true }),
      });

      await pane.waitForText("Registered Workflow Definitions");
      await pane.waitForText("No workflow definitions are registered yet.");
      const screen = pane.getScreen();
      expect(screen).not.toContain("disabled in Settings");
    } finally {
      await h.cleanup();
    }
  });

  test("does not stay stuck on Loading workflow definitions when workflowsLive fails", async () => {
    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          snapshot: makeShellSnapshot({}),
          serverConfig: makeServerConfig({
            settings: { ...DEFAULT_SERVER_SETTINGS, workflowsEnabled: false },
          }),
        },
      ],
      server: {
        workflowsLive: () =>
          Atom.make(
            AsyncResult.failure<WorkflowRunsSnapshot, never>(
              Cause.die(new Error("workflows disabled")),
            ),
          ),
      },
    });

    const h = await createVirtualTtyHarness({ runtime });
    try {
      const pane = await h.mountWithUi({
        id: "workflows",
        kind: "workflows",
        primary: true,
        cols: 100,
        rows: 26,
        renderChild: () => createComponent(WorkflowsSurface, { standalone: true }),
      });

      await pane.waitForText("Registered Workflow Definitions");
      await pane.waitForText("No workflow definitions are registered.");
      expect(pane.getScreen()).not.toContain("Loading workflow definitions");
    } finally {
      await h.cleanup();
    }
  });
});
