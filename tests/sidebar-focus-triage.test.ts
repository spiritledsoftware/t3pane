import { describe, expect, test } from "bun:test";
import { EnvironmentId, ProjectId, ThreadId, type OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { createComponent } from "solid-js";
import {
  buildGroupedSectionItems,
  presentSidebarThreads,
  resolveNextThreadAfterArchive,
  resolveSidebarUtilityBarMode,
  resolveSinglePaneSidebarAction,
  resolveThreadModeBadge,
  stepSelectableRowIndex,
} from "../src/state/sidebarThreads.ts";
import {
  cycleEnvironmentFilterScope,
  resolveInitialWorkspaceProjectScope,
} from "../src/state/projectScope.ts";
import { SinglePaneShell } from "../src/ui/surfaces/SinglePaneShell.tsx";
import { createVirtualTtyHarness, makeKeyEvent } from "./helpers/liveTuiHarness.ts";
import {
  createStubRuntime,
  makeProjectShell,
  makeRuntimeCommand,
  makeShellSnapshot,
  makeThreadShell,
} from "./helpers/mockRuntime.ts";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");
const PROJ_A = ProjectId.make("proj-a");
const PROJ_B = ProjectId.make("proj-b");

function makeThread(
  id: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  return makeThreadShell({
    id: ThreadId.make(id),
    projectId: PROJ_A,
    title: `Thread ${id}`,
    updatedAt: DateTime.makeUnsafe("2026-12-20T12:00:00.000Z"),
    ...overrides,
  });
}

describe("issue #87: single-pane sidebar focus & toggle routing", () => {
  test("opening a hidden sidebar immediately focuses the sidebar", () => {
    expect(
      resolveSinglePaneSidebarAction(
        { sidebarVisible: false, focusedRegion: "main", rightPanelMaximized: false },
        "toggle",
      ),
    ).toEqual({
      sidebarVisible: true,
      focusedRegion: "sidebar",
      rightPanelMaximized: false,
    });
  });

  test("toggling a visible sidebar hides it and moves focus from sidebar back to main", () => {
    expect(
      resolveSinglePaneSidebarAction(
        { sidebarVisible: true, focusedRegion: "sidebar", rightPanelMaximized: false },
        "toggle",
      ),
    ).toEqual({
      sidebarVisible: false,
      focusedRegion: "main",
      rightPanelMaximized: false,
    });

    // When right panel was focused, hiding sidebar preserves right focus
    expect(
      resolveSinglePaneSidebarAction(
        { sidebarVisible: true, focusedRegion: "right", rightPanelMaximized: false },
        "toggle",
      ),
    ).toEqual({
      sidebarVisible: false,
      focusedRegion: "right",
      rightPanelMaximized: false,
    });
  });

  test("toggling sidebar when obscured by maximized right panel reveals and focuses sidebar", () => {
    expect(
      resolveSinglePaneSidebarAction(
        { sidebarVisible: true, focusedRegion: "right", rightPanelMaximized: true },
        "toggle",
      ),
    ).toEqual({
      sidebarVisible: true,
      focusedRegion: "sidebar",
      rightPanelMaximized: false,
    });
  });

  test("focus action focuses an already-visible sidebar (and reveals if hidden)", () => {
    expect(
      resolveSinglePaneSidebarAction(
        { sidebarVisible: true, focusedRegion: "main", rightPanelMaximized: false },
        "focus",
      ),
    ).toEqual({
      sidebarVisible: true,
      focusedRegion: "sidebar",
      rightPanelMaximized: false,
    });

    expect(
      resolveSinglePaneSidebarAction(
        { sidebarVisible: false, focusedRegion: "main", rightPanelMaximized: false },
        "focus",
      ),
    ).toEqual({
      sidebarVisible: true,
      focusedRegion: "sidebar",
      rightPanelMaximized: false,
    });
  });
});

describe("issue #87: unfocused Thread Surface mode badge", () => {
  test("does not show INSERT when Thread Surface is unfocused", () => {
    expect(
      resolveThreadModeBadge({
        focused: false,
        composerFocused: true,
        hasPendingApproval: false,
        pendingMotion: null,
      }),
    ).toEqual({ label: " NORMAL ", tone: "unfocused" });
  });

  test("shows INSERT when focused with composerFocused, NORMAL when focused in normal mode, APPROVE when pending", () => {
    expect(
      resolveThreadModeBadge({
        focused: true,
        composerFocused: true,
        hasPendingApproval: false,
        pendingMotion: null,
      }),
    ).toEqual({ label: " INSERT ", tone: "insert" });

    expect(
      resolveThreadModeBadge({
        focused: true,
        composerFocused: false,
        hasPendingApproval: false,
        pendingMotion: "g",
      }),
    ).toEqual({ label: " NORMAL g ", tone: "normal" });

    expect(
      resolveThreadModeBadge({
        focused: false,
        composerFocused: true,
        hasPendingApproval: true,
        pendingMotion: null,
      }),
    ).toEqual({ label: " APPROVE ", tone: "approve" });
  });
});

describe("issue #87: environment filter cycle preserves/restores project scope", () => {
  const envs = [ENV_LOCAL, ENV_REMOTE];

  test("restores local project scope after cycling All -> Local -> Remote -> All", () => {
    const start = {
      selectedEnvFilter: null,
      selectedProjectRef: { environmentId: ENV_LOCAL, projectId: PROJ_A },
      savedProjectRef: null,
    };

    const step1 = cycleEnvironmentFilterScope(start, envs);
    expect(step1.selectedEnvFilter).toBe(ENV_LOCAL);
    expect(step1.selectedProjectRef).toEqual({ environmentId: ENV_LOCAL, projectId: PROJ_A });

    const step2 = cycleEnvironmentFilterScope(step1, envs);
    expect(step2.selectedEnvFilter).toBe(ENV_REMOTE);
    expect(step2.selectedProjectRef).toBeNull();
    expect(step2.savedProjectRef).toEqual({ environmentId: ENV_LOCAL, projectId: PROJ_A });

    const step3 = cycleEnvironmentFilterScope(step2, envs);
    expect(step3.selectedEnvFilter).toBeNull();
    expect(step3.selectedProjectRef).toEqual({ environmentId: ENV_LOCAL, projectId: PROJ_A });
    expect(step3.savedProjectRef).toBeNull();
  });

  test("restores remote project scope on its own environment and when returning to All", () => {
    const start = {
      selectedEnvFilter: null,
      selectedProjectRef: { environmentId: ENV_REMOTE, projectId: PROJ_B },
      savedProjectRef: null,
    };

    const step1 = cycleEnvironmentFilterScope(start, envs);
    expect(step1.selectedEnvFilter).toBe(ENV_LOCAL);
    expect(step1.selectedProjectRef).toBeNull();

    const step2 = cycleEnvironmentFilterScope(step1, envs);
    expect(step2.selectedEnvFilter).toBe(ENV_REMOTE);
    expect(step2.selectedProjectRef).toEqual({ environmentId: ENV_REMOTE, projectId: PROJ_B });

    const step3 = cycleEnvironmentFilterScope(step2, envs);
    expect(step3.selectedEnvFilter).toBeNull();
    expect(step3.selectedProjectRef).toEqual({ environmentId: ENV_REMOTE, projectId: PROJ_B });
  });

  test("is a no-op with 0 or 1 environments", () => {
    const state = {
      selectedEnvFilter: null,
      selectedProjectRef: { environmentId: ENV_LOCAL, projectId: PROJ_A },
      savedProjectRef: null,
    };
    expect(cycleEnvironmentFilterScope(state, [ENV_LOCAL])).toBe(state);
  });
});

describe("issue #87: shelves-mode ungrouped thread boundary separator", () => {
  test("inserts an ungrouped separator after thread groups before ungrouped active threads", () => {
    const entries = presentSidebarThreads([
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("g1", { group: { id: "grp-1", name: "Marketing" } }),
      },
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("g2", { group: { id: "grp-1", name: "Marketing" } }),
      },
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("u1"),
      },
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("u2"),
      },
    ]);

    const items = buildGroupedSectionItems("active", entries, new Set());
    expect(items.map((item) => item.kind)).toEqual([
      "group",
      "thread",
      "thread",
      "separator",
      "thread",
      "thread",
    ]);
    const sep = items[3];
    expect(sep?.kind).toBe("separator");
    if (sep?.kind === "separator") {
      expect(sep.label).toBe("Threads");
    }
  });

  test("also separates ungrouped threads when the preceding group is collapsed", () => {
    const entries = presentSidebarThreads([
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("g1", { group: { id: "grp-1", name: "Marketing" } }),
      },
      {
        environmentId: ENV_LOCAL,
        thread: makeThread("u1"),
      },
    ]);

    const items = buildGroupedSectionItems("active", entries, new Set(["grp-1"]));
    expect(items.map((item) => item.kind)).toEqual(["group", "separator", "thread"]);
  });

  test("does not insert a separator when there are no preceding groups", () => {
    const entries = presentSidebarThreads([
      { environmentId: ENV_LOCAL, thread: makeThread("u1") },
      { environmentId: ENV_LOCAL, thread: makeThread("u2") },
    ]);

    const items = buildGroupedSectionItems("active", entries, new Set());
    expect(items.map((item) => item.kind)).toEqual(["thread", "thread"]);
  });

  test("keyboard cursor stepping skips separator rows", () => {
    const rows = [
      { kind: "group" as const },
      { kind: "thread" as const },
      { kind: "separator" as const },
      { kind: "thread" as const },
    ];
    expect(stepSelectableRowIndex(rows, 1, 1)).toBe(3);
    expect(stepSelectableRowIndex(rows, 3, -1)).toBe(1);
    expect(stepSelectableRowIndex(rows, 3, 1)).toBe(3);
    expect(stepSelectableRowIndex(rows, 0, -1)).toBe(0);
  });
});

describe("issue #87: archive-and-advance selection", () => {
  const t1 = { environmentId: ENV_LOCAL, threadId: ThreadId.make("t1") };
  const t2 = { environmentId: ENV_LOCAL, threadId: ThreadId.make("t2") };
  const t3 = { environmentId: ENV_LOCAL, threadId: ThreadId.make("t3") };

  test("advances to the next thread when archiving a non-last thread", () => {
    expect(resolveNextThreadAfterArchive([t1, t2, t3], t1)).toEqual(t2);
    expect(resolveNextThreadAfterArchive([t1, t2, t3], t2)).toEqual(t3);
  });

  test("falls back to the previous thread when archiving the last thread", () => {
    expect(resolveNextThreadAfterArchive([t1, t2, t3], t3)).toEqual(t2);
  });

  test("returns null when archiving the only remaining thread", () => {
    expect(resolveNextThreadAfterArchive([t1], t1)).toBeNull();
  });
});

describe("issue #87: sidebar bottom utility bar padding layout", () => {
  test("selects compact labels at 30ch single-pane, icons-only at 24ch, spaced labels at 32ch standalone", () => {
    expect(resolveSidebarUtilityBarMode(30, false)).toBe("compact-labels");
    expect(resolveSidebarUtilityBarMode(24, false)).toBe("icons-only");
    expect(resolveSidebarUtilityBarMode(32, true)).toBe("spaced-labels");
  });
});

describe("issue #87: initial workspace project scope resolution", () => {
  const projects = [
    {
      environmentId: ENV_LOCAL,
      project: makeProjectShell({ id: PROJ_A, title: "alpha", workspaceRoot: "/workspace/alpha" }),
    },
    {
      environmentId: ENV_LOCAL,
      project: makeProjectShell({ id: PROJ_B, title: "beta", workspaceRoot: "/workspace/beta" }),
    },
  ];

  test("waits until primary environment snapshot is loaded", () => {
    expect(
      resolveInitialWorkspaceProjectScope({
        pendingLaunchCwd: "/workspace/beta/src",
        environmentIds: [ENV_LOCAL, ENV_REMOTE],
        preferredEnvironmentId: ENV_LOCAL,
        loadedEnvironmentIds: new Set([ENV_REMOTE]),
        projects: [],
        resolveRepoRoot: () => null,
      }),
    ).toEqual({ status: "wait" });
  });

  test("matches synchronously as soon as primary environment snapshot is loaded", () => {
    expect(
      resolveInitialWorkspaceProjectScope({
        pendingLaunchCwd: "/workspace/beta/src",
        environmentIds: [ENV_LOCAL, ENV_REMOTE],
        preferredEnvironmentId: ENV_LOCAL,
        loadedEnvironmentIds: new Set([ENV_LOCAL]),
        projects,
        resolveRepoRoot: () => null,
      }),
    ).toEqual({
      status: "matched",
      match: { environmentId: ENV_LOCAL, projectId: PROJ_B, matchedBy: "workspace" },
    });
  });

  test("returns no-match once all environments are loaded and cwd matches no project", () => {
    expect(
      resolveInitialWorkspaceProjectScope({
        pendingLaunchCwd: "/tmp/unrelated",
        environmentIds: [ENV_LOCAL],
        preferredEnvironmentId: ENV_LOCAL,
        loadedEnvironmentIds: new Set([ENV_LOCAL]),
        projects,
        resolveRepoRoot: () => null,
      }),
    ).toEqual({ status: "no-match" });
  });
});

describe("issue #87: live TUI integration checks", () => {
  test("Ctrl+B open focuses Sidebar, Alt+B focuses visible Sidebar, unfocused Thread hides INSERT, and bottom bar has padding", async () => {
    const pAlpha = makeProjectShell({ id: PROJ_A, title: "Alpha", workspaceRoot: "/workspace/alpha" });
    const pBeta = makeProjectShell({ id: PROJ_B, title: "Beta", workspaceRoot: "/workspace/beta" });
    const tGroup = makeThread("t-grp", {
      projectId: PROJ_A,
      title: "Grouped Thread",
      group: { id: "grp-1", name: "Launch" },
      updatedAt: DateTime.makeUnsafe("2026-12-20T12:00:00.000Z"),
    });
    const tUngrouped = makeThread("t-ungrouped", {
      projectId: PROJ_A,
      title: "Standalone Thread",
      updatedAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
    });
    const tRemote = makeThread("t-remote", {
      projectId: PROJ_B,
      title: "Remote Thread",
      updatedAt: DateTime.makeUnsafe("2026-12-20T11:40:00.000Z"),
    });

    const archivedInputs: Array<{ threadId: string }> = [];
    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          snapshot: makeShellSnapshot({ projects: [pAlpha], threads: [tGroup, tUngrouped] }),
        },
        {
          environmentId: ENV_REMOTE,
          label: "Remote",
          snapshot: makeShellSnapshot({ projects: [pBeta], threads: [tRemote] }),
        },
      ],
      threadCommands: {
        archive: makeRuntimeCommand<{ readonly input: { readonly threadId: string } }, undefined>(
          "test:archive",
          (arg) => {
            archivedInputs.push(arg.input);
            return undefined;
          },
        ),
      },
    });

    const h = await createVirtualTtyHarness({
      runtime,
      configureAppState: (appState) => {
        appState.requestLaunchCwdFilter("/workspace/alpha/src");
      },
    });

    try {
      const shell = await h.mountWithUi({
        id: "main",
        kind: "single-shell",
        primary: true,
        cols: 130,
        rows: 34,
        renderChild: () => createComponent(SinglePaneShell, {}),
      });

      // Synchronous initial workspace project scope applied before/at mount without flashing All projects
      expect(h.appState.selectedProjectId()).toBe(PROJ_A);
      expect(h.appState.activeThread()?.threadId).toBe(ThreadId.make("t-grp"));

      await shell.waitForText("Grouped Thread");
      await shell.waitForText("Standalone Thread");
      await shell.waitForText("Threads");

      // Bottom utility bar at 130 cols (30ch sidebar) has clean right padding before │
      const bottomLine = shell.getScreen().split("\n").at(-1) ?? "";
      expect(bottomLine).toContain("Wf │");

      // Initially main is focused -> Thread Surface shows INSERT
      expect(h.appState.focusedRegion()).toBe("main");
      expect(bottomLine).toContain(" INSERT ");

      // Alt+B focuses already-visible Sidebar and Thread Surface drops INSERT
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "b", option: true }));
      await shell.waitFor(
        () => h.appState.focusedRegion() === "sidebar" && !shell.getScreen().includes(" INSERT "),
        { description: "Alt+B to focus visible sidebar and hide INSERT badge" },
      );

      // Ctrl+B hides sidebar and returns focus to main
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "b", ctrl: true }));
      await shell.waitFor(
        () => !h.appState.sidebarVisible() && h.appState.focusedRegion() === "main",
        { description: "Ctrl+B to hide sidebar and return focus to main" },
      );

      // Ctrl+B again opens hidden sidebar AND immediately focuses it
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "b", ctrl: true }));
      await shell.waitFor(
        () =>
          h.appState.sidebarVisible() &&
          h.appState.focusedRegion() === "sidebar" &&
          !shell.getScreen().includes(" INSERT "),
        { description: "Ctrl+B to open and focus sidebar while Thread Surface reflects unfocused state" },
      );

      // Cycling environments with `e` preserves and restores Alpha project scope on return to All
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "e" }));
      await shell.waitFor(() => h.appState.selectedEnvFilter() === ENV_LOCAL, {
        description: "first e selects ENV_LOCAL",
      });
      expect(h.appState.selectedProjectId()).toBe(PROJ_A);

      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "e" }));
      await shell.waitFor(() => h.appState.selectedEnvFilter() === ENV_REMOTE, {
        description: "second e selects ENV_REMOTE",
      });
      expect(h.appState.selectedProjectId()).toBeNull();

      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "e" }));
      await shell.waitFor(
        () => h.appState.selectedEnvFilter() === null && h.appState.selectedProjectId() === PROJ_A,
        { description: "third e returns to All and restores Alpha project scope" },
      );

      // Move cursor to Grouped Thread (index 1, after group header index 0) and press `a` to archive active thread
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "j" }));
      await Bun.sleep(15);
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "a" }));
      await shell.waitFor(
        () =>
          archivedInputs.length === 1 &&
          h.appState.activeThread()?.threadId === ThreadId.make("t-ungrouped"),
        { description: "pressing a on active thread archives it and advances to Standalone Thread" },
      );
      expect(archivedInputs[0]?.threadId).toBe("t-grp");
    } finally {
      await h.cleanup();
    }
  });
});
