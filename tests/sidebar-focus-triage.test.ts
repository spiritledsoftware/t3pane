import { describe, expect, test } from "bun:test";
import { EnvironmentId, ProjectId, ThreadId, type OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { createComponent } from "solid-js";
import {
  buildGroupedSectionItems,
  formatSidebarUtilityBarItem,
  measureUtilityBarRowWidth,
  presentSidebarThreads,
  resolveNextThreadAfterArchive,
  resolveSidebarUtilityBarMode,
  stepSelectableRowIndex,
} from "../src/state/sidebarThreads.ts";
import {
  cycleEnvironmentFilterScope,
  resolveInitialWorkspaceProjectScope,
} from "../src/state/projectScope.ts";
import { resolveSinglePaneSidebarAction } from "../src/state/workspaceSurfaces.ts";
import { resolveThreadModePill } from "../src/ui/thread/threadInputRouting.ts";
import { getIcons } from "../src/ui/theme/icons.ts";
import { SinglePaneShell } from "../src/ui/surfaces/SinglePaneShell.tsx";
import { ThreadSurface } from "../src/ui/surfaces/ThreadSurface.tsx";
import type { MuxProvider } from "../src/mux/types.ts";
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
      resolveThreadModePill({
        focused: false,
        composerFocused: true,
        hasLiveApproval: false,
        hasResumableUserInput: false,
        pendingMotion: null,
      }),
    ).toEqual({ label: " NORMAL ", tone: "unfocused" });
  });

  test("prioritizes APPROVE and INPUT even when unfocused, and defaults focused to true", () => {
    expect(
      resolveThreadModePill({
        focused: false,
        composerFocused: true,
        hasLiveApproval: true,
        hasResumableUserInput: false,
        pendingMotion: null,
      }),
    ).toEqual({ label: " APPROVE ", tone: "warning" });

    expect(
      resolveThreadModePill({
        focused: false,
        composerFocused: true,
        hasLiveApproval: false,
        hasResumableUserInput: true,
        pendingMotion: null,
      }),
    ).toEqual({ label: " INPUT ", tone: "indigo" });

    expect(
      resolveThreadModePill({
        composerFocused: true,
        hasLiveApproval: false,
        hasResumableUserInput: false,
        pendingMotion: null,
      }),
    ).toEqual({ label: " INSERT ", tone: "success" });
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

  test("separates ungrouped active threads when preceded by a Pinned thread group", () => {
    const entries = presentSidebarThreads([
      { environmentId: ENV_LOCAL, thread: makeThread("u1") },
      { environmentId: ENV_LOCAL, thread: makeThread("u2") },
    ]);

    const items = buildGroupedSectionItems("active", entries, new Set(), {
      precededByGroup: true,
    });
    expect(items.map((item) => item.kind)).toEqual(["separator", "thread", "thread"]);
    expect(items[0]?.kind === "separator" ? items[0].label : null).toBe("Threads");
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
  for (const nerdFontIcons of [false, true]) {
    test(`guarantees >= 1 cell gap between all 5 items at 30ch, 24ch, and 32ch (nerdFontIcons=${String(nerdFontIcons)})`, () => {
      const ic = getIcons(nerdFontIcons);
      const items = [
        { icon: ic.settings, label: "Set" },
        { icon: ic.pullRequest, label: "PRs" },
        { icon: ic.issue, label: "Iss" },
        { icon: ic.usage, label: "Use" },
        { icon: ic.workflow, label: "Wf" },
      ];

      // 30ch single-pane (inner width = 27 after 1ch border + 2ch padding)
      const mode30 = resolveSidebarUtilityBarMode(30, false, items);
      const rendered30 = items.map((item) => formatSidebarUtilityBarItem(item, mode30));
      expect(measureUtilityBarRowWidth(rendered30, 1)).toBeLessThanOrEqual(27);
      expect(rendered30).toContain("PRs");

      // 24ch narrow single-pane (inner width = 21)
      const mode24 = resolveSidebarUtilityBarMode(24, false, items);
      expect(mode24).toBe("icons-only");
      const rendered24 = items.map((item) => formatSidebarUtilityBarItem(item, mode24));
      expect(measureUtilityBarRowWidth(rendered24, 1)).toBeLessThanOrEqual(21);

      // 32ch standalone (inner width = 30) fits full icon + label including PRs
      const mode32 = resolveSidebarUtilityBarMode(32, true, items);
      expect(mode32).toBe("icon-and-label");
      const rendered32 = items.map((item) => formatSidebarUtilityBarItem(item, mode32));
      expect(measureUtilityBarRowWidth(rendered32, 1)).toBeLessThanOrEqual(30);
      expect(rendered32[1]).toContain("PRs");
    });
  }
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
  test("Ctrl+B open focuses Sidebar, Alt+B focuses visible Sidebar, e restores project, archive advances without cursor double-advance or last-thread re-selection", async () => {
    const pAlpha = makeProjectShell({ id: PROJ_A, title: "Alpha", workspaceRoot: "/workspace/alpha" });
    const pBeta = makeProjectShell({ id: PROJ_B, title: "Beta", workspaceRoot: "/workspace/beta" });
    const tGroup = makeThread("t-grp", {
      projectId: PROJ_A,
      title: "Grouped Thread",
      group: { id: "grp-1", name: "Launch" },
      updatedAt: DateTime.makeUnsafe("2026-12-20T12:00:00.000Z"),
    });
    const tUngrouped1 = makeThread("t-u1", {
      projectId: PROJ_A,
      title: "Standalone One",
      updatedAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
    });
    const tUngrouped2 = makeThread("t-u2", {
      projectId: PROJ_A,
      title: "Standalone Two",
      updatedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
    });
    const tRemote = makeThread("t-remote", {
      projectId: PROJ_B,
      title: "Remote Thread",
      updatedAt: DateTime.makeUnsafe("2026-12-20T11:40:00.000Z"),
    });

    let localThreads: OrchestrationV2ThreadShell[] = [tGroup, tUngrouped1, tUngrouped2];
    const archivedInputs: Array<{ threadId: string }> = [];
    let deferRemoval = false;

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          snapshot: makeShellSnapshot({ projects: [pAlpha], threads: localThreads }),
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
            if (!deferRemoval) {
              localThreads = localThreads.filter((t) => t.id !== arg.input.threadId);
              runtime.stub.setSnapshot(
                ENV_LOCAL,
                makeShellSnapshot({ projects: [pAlpha], threads: localThreads }),
              );
            }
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

      // Synchronous initial workspace project scope applied BEFORE first child render
      expect(h.appState.selectedProjectId()).toBe(PROJ_A);
      expect(h.appState.activeThread()?.threadId).toBe(ThreadId.make("t-grp"));

      await shell.waitForText("Grouped Thread");
      await shell.waitForText("Standalone One");
      await shell.waitForText("Threads");

      // Bottom utility bar at 130 cols (30ch sidebar) has clean right padding before │ and keeps PRs
      const bottomLine = shell.getScreen().split("\n").at(-1) ?? "";
      expect(bottomLine).toContain("PRs");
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

      // Move cursor to Grouped Thread (index 1, after group header index 0) and press `a` to archive active thread.
      // When snapshot removes Grouped Thread, active thread AND cursor must land on Standalone One (not double-advance to Standalone Two).
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "j" }));
      await Bun.sleep(15);
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "a" }));
      await shell.waitFor(
        () =>
          archivedInputs.length === 1 &&
          h.appState.activeThread()?.threadId === ThreadId.make("t-u1"),
        { description: "pressing a on active thread archives it and advances to Standalone One" },
      );
      expect(archivedInputs[0]?.threadId).toBe("t-grp");

      // Pressing `a` again immediately (without moving cursor) must archive Standalone One (proving cursor landed on t-u1, not t-u2!)
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "a" }));
      await shell.waitFor(
        () =>
          archivedInputs.length === 2 &&
          h.appState.activeThread()?.threadId === ThreadId.make("t-u2"),
        { description: "second a archives Standalone One and advances to Standalone Two" },
      );
      expect(archivedInputs[1]?.threadId).toBe("t-u1");

      // Archiving the LAST remaining thread while async removal is still in flight must NOT re-select t-u2
      deferRemoval = true;
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "a" }));
      await Bun.sleep(30);
      expect(archivedInputs[2]?.threadId).toBe("t-u2");
      expect(h.appState.activeThread()).toBeNull();
    } finally {
      await h.cleanup();
    }
  });

  test("native split standalone ThreadSurface drops active INSERT when Sidebar Native Pane is focused", async () => {
    const pAlpha = makeProjectShell({ id: PROJ_A, title: "Alpha", workspaceRoot: "/workspace/alpha" });
    const t1 = makeThread("t-native", { projectId: PROJ_A, title: "Native Split Thread" });

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          snapshot: makeShellSnapshot({ projects: [pAlpha], threads: [t1] }),
        },
      ],
    });

    const nativeSplitMux: MuxProvider = {
      name: "tmux",
      capabilities: {
        nativeSplits: true,
        nativeFloats: false,
        focusById: true,
        focusDirection: true,
        nativeShell: false,
      },
      findCurrentPane: async () => "pane-main",
      openSplit: async () => "pane-split",
      openFloat: async () => "pane-float",
      openShell: async () => "pane-shell",
      focusPane: async () => {},
      closePane: async () => {},
      listPanes: async () => [],
    };

    const h = await createVirtualTtyHarness({ runtime, mux: nativeSplitMux });
    try {
      const threadPane = await h.mountWithUi({
        id: "main-thread",
        kind: "thread",
        primary: true,
        cols: 100,
        rows: 30,
        renderChild: () => createComponent(ThreadSurface, { standalone: true }),
      });

      await threadPane.waitForText(" INSERT ");

      // Switching focusedSurfaceId to "sidebar" switches the Thread Native Pane badge to muted NORMAL
      h.appState.setFocusedSurfaceId("sidebar");
      await threadPane.waitFor(
        () =>
          !threadPane.getScreen().includes(" INSERT ") &&
          threadPane.getScreen().includes(" NORMAL "),
        { description: "standalone ThreadSurface to drop INSERT when sidebar pane is focused" },
      );

      // Returning focus to "main-thread" restores INSERT
      h.appState.setFocusedSurfaceId("main-thread");
      await threadPane.waitForText(" INSERT ");
    } finally {
      await h.cleanup();
    }
  });

  test("multi-env startup defers All projects and unrelated thread selection while primary snapshot is pending", async () => {
    const pAlpha = makeProjectShell({ id: PROJ_A, title: "Alpha", workspaceRoot: "/workspace/alpha" });
    const pBeta = makeProjectShell({ id: PROJ_B, title: "Beta", workspaceRoot: "/workspace/beta" });
    const tLocal = makeThread("t-local", { projectId: PROJ_A, title: "Local Alpha Thread" });
    const tRemote = makeThread("t-remote", { projectId: PROJ_B, title: "Remote Beta Thread" });

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          // Primary env has NOT loaded its snapshot yet!
        },
        {
          environmentId: ENV_REMOTE,
          label: "Remote",
          snapshot: makeShellSnapshot({ projects: [pBeta], threads: [tRemote] }),
        },
      ],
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
        cols: 120,
        rows: 34,
        renderChild: () => createComponent(SinglePaneShell, {}),
      });

      await Bun.sleep(30);
      // Must NOT flash "All projects" or select the unrelated remote thread while primary env is pending
      expect(h.appState.activeThread()).toBeNull();
      expect(shell.getScreen()).not.toContain("All projects");
      expect(shell.getScreen()).not.toContain("Remote Beta Thread");

      // Once primary env snapshot arrives, it immediately scopes to Alpha and selects Local Alpha Thread
      runtime.stub.setSnapshot(
        ENV_LOCAL,
        makeShellSnapshot({ projects: [pAlpha], threads: [tLocal] }),
      );
      await shell.waitFor(
        () =>
          h.appState.selectedProjectId() === PROJ_A &&
          h.appState.activeThread()?.threadId === ThreadId.make("t-local"),
        { description: "primary snapshot arrival to scope to Alpha and select Local Alpha Thread" },
      );
      await shell.waitForText("Local Alpha Thread");
    } finally {
      await h.cleanup();
    }
  });
});
