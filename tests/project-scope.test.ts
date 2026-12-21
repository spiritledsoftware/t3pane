import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { createComponent } from "solid-js";
import { createAppState } from "../src/state/appState.ts";
import {
  isPathWithinRoot,
  matchProjectForDirectory,
  rankProjectsForSwitcher,
  resolveGitCommonRepoRoot,
  resolveProjectSwitchAction,
} from "../src/state/projectScope.ts";
import { presentSidebarThreads } from "../src/state/sidebarThreads.ts";
import { SinglePaneShell } from "../src/ui/surfaces/SinglePaneShell.tsx";
import { createVirtualTtyHarness, makeKeyEvent } from "./helpers/liveTuiHarness.ts";
import {
  createStubRuntime,
  makeProjectShell,
  makeShellSnapshot,
  makeThreadShell,
} from "./helpers/mockRuntime.ts";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");
const PROJ_A = ProjectId.make("proj-alpha");
const PROJ_B = ProjectId.make("proj-beta");
const PROJ_C = ProjectId.make("proj-gamma");
const PROJ_SUB = ProjectId.make("proj-beta-sub");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-project-scope-"));
afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("projectScope directory matching", () => {
  const projects = [
    {
      environmentId: ENV_LOCAL,
      project: makeProjectShell({
        id: PROJ_A,
        title: "alpha",
        workspaceRoot: "/workspace/alpha",
      }),
    },
    {
      environmentId: ENV_LOCAL,
      project: makeProjectShell({
        id: PROJ_B,
        title: "beta",
        workspaceRoot: "/workspace/beta",
      }),
    },
    {
      environmentId: ENV_LOCAL,
      project: makeProjectShell({
        id: PROJ_SUB,
        title: "beta-web",
        workspaceRoot: "/workspace/beta/packages/web",
      }),
    },
    {
      environmentId: ENV_LOCAL,
      project: makeProjectShell({
        id: PROJ_C,
        title: "archived-proj",
        workspaceRoot: "/workspace/archived",
        archivedAt: "2026-12-01T00:00:00.000Z",
      }),
    },
  ];

  test("matches exact workspaceRoot and nested subdirectories, but never sibling prefixes", () => {
    expect(isPathWithinRoot("/workspace/alpha", "/workspace/alpha")).toBe(true);
    expect(isPathWithinRoot("/workspace/alpha/src/ui", "/workspace/alpha")).toBe(true);
    expect(isPathWithinRoot("/workspace/alpha-v2", "/workspace/alpha")).toBe(false);

    const exact = matchProjectForDirectory({
      cwd: "/workspace/alpha",
      projects,
      resolveRepoRoot: () => null,
    });
    expect(exact).toEqual({
      environmentId: ENV_LOCAL,
      projectId: PROJ_A,
      matchedBy: "workspace",
    });

    const nested = matchProjectForDirectory({
      cwd: "/workspace/alpha/src/state",
      projects,
      resolveRepoRoot: () => null,
    });
    expect(nested).toEqual({
      environmentId: ENV_LOCAL,
      projectId: PROJ_A,
      matchedBy: "workspace",
    });

    const sibling = matchProjectForDirectory({
      cwd: "/workspace/alpha-2/src",
      projects,
      resolveRepoRoot: () => null,
    });
    expect(sibling).toBeNull();
  });

  test("prefers the longest matching workspaceRoot for nested monorepo projects and ignores archived projects", () => {
    const subMatch = matchProjectForDirectory({
      cwd: "/workspace/beta/packages/web/components",
      projects,
      resolveRepoRoot: () => null,
    });
    expect(subMatch?.projectId).toBe(PROJ_SUB);

    const parentMatch = matchProjectForDirectory({
      cwd: "/workspace/beta/packages/api",
      projects,
      resolveRepoRoot: () => null,
    });
    expect(parentMatch?.projectId).toBe(PROJ_B);

    const archivedMatch = matchProjectForDirectory({
      cwd: "/workspace/archived/src",
      projects,
      resolveRepoRoot: () => null,
    });
    expect(archivedMatch).toBeNull();
  });

  test("breaks multi-environment path ties in favor of preferredEnvironmentId", () => {
    const multiEnvProjects = [
      {
        environmentId: ENV_REMOTE,
        project: makeProjectShell({
          id: ProjectId.make("proj-remote-same"),
          title: "remote-app",
          workspaceRoot: "/workspace/shared",
        }),
      },
      {
        environmentId: ENV_LOCAL,
        project: makeProjectShell({
          id: ProjectId.make("proj-local-same"),
          title: "local-app",
          workspaceRoot: "/workspace/shared",
        }),
      },
    ];

    const match = matchProjectForDirectory({
      cwd: "/workspace/shared/src",
      projects: multiEnvProjects,
      preferredEnvironmentId: ENV_LOCAL,
      resolveRepoRoot: () => null,
    });
    expect(match?.environmentId).toBe(ENV_LOCAL);
    expect(match?.projectId).toBe(ProjectId.make("proj-local-same"));
  });

  test("matches managed worktree paths via live threads", () => {
    const threads = [
      {
        environmentId: ENV_LOCAL,
        thread: makeThreadShell({
          id: ThreadId.make("t-wt"),
          projectId: PROJ_B,
          worktreePath: "/Users/dev/.worktrees/beta/feat-x",
        }),
      },
    ];

    const match = matchProjectForDirectory({
      cwd: "/Users/dev/.worktrees/beta/feat-x/src",
      projects,
      threads,
      resolveRepoRoot: () => null,
    });
    expect(match).toEqual({
      environmentId: ENV_LOCAL,
      projectId: PROJ_B,
      matchedBy: "worktree",
    });
  });

  test("resolves symlinks and linked git worktrees back to the main repository project", () => {
    const mainRepo = path.join(tmpDir, "repo-main");
    const mainGitDir = path.join(mainRepo, ".git");
    const wtGitDir = path.join(mainGitDir, "worktrees", "wt-1");
    const wtDir = path.join(tmpDir, "worktrees", "wt-1");
    const wtSubDir = path.join(wtDir, "src", "nested");
    const symlinkRepo = path.join(tmpDir, "repo-symlink");

    fs.mkdirSync(wtGitDir, { recursive: true });
    fs.mkdirSync(wtSubDir, { recursive: true });
    fs.writeFileSync(path.join(wtGitDir, "commondir"), "../..\n", "utf8");
    fs.writeFileSync(path.join(wtDir, ".git"), `gitdir: ${wtGitDir}\n`, "utf8");
    fs.symlinkSync(mainRepo, symlinkRepo);

    expect(resolveGitCommonRepoRoot(wtSubDir)).toEqual({
      worktreeRoot: fs.realpathSync(wtDir),
      repoRoot: fs.realpathSync(mainRepo),
    });

    const repoProjects = [
      {
        environmentId: ENV_LOCAL,
        project: makeProjectShell({
          id: PROJ_A,
          title: "repo-main",
          workspaceRoot: mainRepo,
        }),
      },
    ];

    const wtMatch = matchProjectForDirectory({
      cwd: wtSubDir,
      projects: repoProjects,
    });
    expect(wtMatch).toEqual({
      environmentId: ENV_LOCAL,
      projectId: PROJ_A,
      matchedBy: "git-common-dir",
    });

    const symlinkMatch = matchProjectForDirectory({
      cwd: symlinkRepo,
      projects: repoProjects,
    });
    expect(symlinkMatch).toEqual({
      environmentId: ENV_LOCAL,
      projectId: PROJ_A,
      matchedBy: "workspace",
    });
  });

  test("more specific worktree and linked git worktree override outer ancestor workspaceRoot, preserving monorepo subpaths and relative gitdir symlinks", () => {
    const homeDir = path.join(tmpDir, "home-anc");
    const mainMono = path.join(homeDir, "src", "mono");
    const subWeb = path.join(mainMono, "packages", "web");
    const wtGitDir = path.join(mainMono, ".git", "worktrees", "wt-rel");
    const wtDir = path.join(homeDir, ".worktrees", "mono", "wt-rel");
    const wtWebSub = path.join(wtDir, "packages", "web", "src");
    const symlinkWt = path.join(tmpDir, "wt-link");

    fs.mkdirSync(wtGitDir, { recursive: true });
    fs.mkdirSync(subWeb, { recursive: true });
    fs.mkdirSync(wtWebSub, { recursive: true });
    fs.writeFileSync(path.join(wtGitDir, "commondir"), "../..\n", "utf8");
    const relGitDir = path.relative(wtDir, wtGitDir);
    fs.writeFileSync(path.join(wtDir, ".git"), `gitdir: ${relGitDir}\n`, "utf8");
    fs.symlinkSync(wtDir, symlinkWt);

    const monoProjects = [
      {
        environmentId: ENV_LOCAL,
        project: makeProjectShell({
          id: PROJ_A,
          title: "home-dotfiles",
          workspaceRoot: homeDir,
        }),
      },
      {
        environmentId: ENV_LOCAL,
        project: makeProjectShell({
          id: PROJ_B,
          title: "mono",
          workspaceRoot: mainMono,
        }),
      },
      {
        environmentId: ENV_LOCAL,
        project: makeProjectShell({
          id: PROJ_SUB,
          title: "mono-web",
          workspaceRoot: subWeb,
        }),
      },
    ];

    // Linked git worktree inside `homeDir` must beat the outer `home-dotfiles` project AND match the monorepo subproject!
    const linkedMatch = matchProjectForDirectory({
      cwd: wtWebSub,
      projects: monoProjects,
    });
    expect(linkedMatch).toEqual({
      environmentId: ENV_LOCAL,
      projectId: PROJ_SUB,
      matchedBy: "git-common-dir",
    });

    // Relative `gitdir:` accessed through a symlinked worktree must still resolve via physical path!
    const symlinkWtMatch = matchProjectForDirectory({
      cwd: path.join(symlinkWt, "packages", "web", "src"),
      projects: monoProjects,
    });
    expect(symlinkWtMatch).toEqual({
      environmentId: ENV_LOCAL,
      projectId: PROJ_SUB,
      matchedBy: "git-common-dir",
    });

    // Managed thread worktree inside `homeDir` must also beat outer `home-dotfiles`!
    const managedWtMatch = matchProjectForDirectory({
      cwd: path.join(homeDir, ".t3", "worktrees", "mono-wt", "src"),
      projects: monoProjects,
      threads: [
        {
          environmentId: ENV_LOCAL,
          thread: makeThreadShell({
            id: ThreadId.make("t-managed-wt"),
            projectId: PROJ_B,
            worktreePath: path.join(homeDir, ".t3", "worktrees", "mono-wt"),
          }),
        },
      ],
      resolveRepoRoot: () => null,
    });
    expect(managedWtMatch).toEqual({
      environmentId: ENV_LOCAL,
      projectId: PROJ_B,
      matchedBy: "worktree",
    });
  });
});

describe("projectScope ranking & switch resolution", () => {
  test("ranks recently active projects ahead of idle/empty projects and aggregates counts", () => {
    const pAlpha = {
      environmentId: ENV_LOCAL,
      project: makeProjectShell({ id: PROJ_A, title: "Alpha", workspaceRoot: "/w/alpha" }),
    };
    const pBeta = {
      environmentId: ENV_LOCAL,
      project: makeProjectShell({ id: PROJ_B, title: "Beta", workspaceRoot: "/w/beta" }),
    };
    const pGamma = {
      environmentId: ENV_LOCAL,
      project: makeProjectShell({ id: PROJ_C, title: "Gamma", workspaceRoot: "/w/gamma" }),
    };

    const tOld = makeThreadShell({
      id: ThreadId.make("t-old"),
      projectId: PROJ_A,
      status: "completed",
      updatedAt: DateTime.makeUnsafe("2026-12-20T08:00:00.000Z"),
      settledOverride: "settled",
      settledAt: DateTime.makeUnsafe("2026-12-20T08:00:00.000Z"),
    });
    const tNew = makeThreadShell({
      id: ThreadId.make("t-new"),
      projectId: PROJ_B,
      status: "running",
      updatedAt: DateTime.makeUnsafe("2026-12-20T11:55:00.000Z"),
    });

    const presented = presentSidebarThreads([
      { environmentId: ENV_LOCAL, thread: tNew },
      { environmentId: ENV_LOCAL, thread: tOld },
    ]);

    const ranked = rankProjectsForSwitcher([pGamma, pAlpha, pBeta], presented, Date.parse("2026-12-20T12:00:00.000Z"));
    expect(ranked.map((r) => r.scoped.project.id)).toEqual([PROJ_B, PROJ_A, PROJ_C]);
    expect(ranked[0]?.workingCount).toBe(1);
    expect(ranked[0]?.activeCount).toBe(1);
    expect(ranked[1]?.settledCount).toBe(1);
    expect(ranked[2]?.totalCount).toBe(0);
  });

  test("resolveProjectSwitchAction chooses draft retarget, thread selection, or new draft appropriately", () => {
    const tSettled = makeThreadShell({
      id: ThreadId.make("t-b-settled"),
      projectId: PROJ_B,
      settledOverride: "settled",
      settledAt: DateTime.makeUnsafe("2026-12-20T10:00:00.000Z"),
    });
    const tActive = makeThreadShell({
      id: ThreadId.make("t-b-active"),
      projectId: PROJ_B,
    });

    expect(
      resolveProjectSwitchAction({
        target: null,
        hasActiveDraft: false,
        activeThread: { environmentId: ENV_LOCAL, projectId: PROJ_A },
        orderedProjectThreads: [],
      }),
    ).toEqual({ kind: "clear-filter" });

    expect(
      resolveProjectSwitchAction({
        target: { environmentId: ENV_LOCAL, projectId: PROJ_B },
        hasActiveDraft: true,
        activeThread: null,
        orderedProjectThreads: [{ environmentId: ENV_LOCAL, thread: tActive }],
      }),
    ).toEqual({ kind: "update-draft", environmentId: ENV_LOCAL, projectId: PROJ_B });

    expect(
      resolveProjectSwitchAction({
        target: { environmentId: ENV_LOCAL, projectId: PROJ_A },
        hasActiveDraft: false,
        activeThread: { environmentId: ENV_LOCAL, projectId: PROJ_A },
        orderedProjectThreads: [],
      }),
    ).toEqual({ kind: "keep-thread" });

    expect(
      resolveProjectSwitchAction({
        target: { environmentId: ENV_LOCAL, projectId: PROJ_B },
        hasActiveDraft: false,
        activeThread: { environmentId: ENV_LOCAL, projectId: PROJ_A },
        orderedProjectThreads: [
          { environmentId: ENV_LOCAL, thread: tSettled },
          { environmentId: ENV_LOCAL, thread: tActive },
        ],
      }),
    ).toEqual({
      kind: "select-thread",
      environmentId: ENV_LOCAL,
      threadId: ThreadId.make("t-b-active"),
    });

    expect(
      resolveProjectSwitchAction({
        target: { environmentId: ENV_LOCAL, projectId: PROJ_C },
        hasActiveDraft: false,
        activeThread: { environmentId: ENV_LOCAL, projectId: PROJ_A },
        orderedProjectThreads: [{ environmentId: ENV_LOCAL, thread: tActive }],
      }),
    ).toEqual({ kind: "start-draft", environmentId: ENV_LOCAL, projectId: PROJ_C });
  });

  test("appState.retargetActiveDraft preserves draftId and prompt text while resetting stale branch", () => {
    const app = createAppState();
    app.startNewDraft(ENV_LOCAL, PROJ_A, {
      workspaceMode: "worktree",
      baseBranch: "feat/a",
      worktreePath: "/tmp/wt-a",
    });
    const draftId = app.activeDraft()!.draftId;
    app.setDraftText(draftId, "Keep my prompt text");

    app.retargetActiveDraft(ENV_LOCAL, PROJ_B, { workspaceMode: "local" });
    expect(app.activeDraft()).toEqual({
      draftId,
      environmentId: ENV_LOCAL,
      projectId: PROJ_B,
      workspaceMode: "local",
      baseBranch: null,
      prompt: "",
      worktreePath: null,
    });
    expect(app.getDraftText(draftId)).toBe("Keep my prompt text");
  });
});

describe("live TUI project switching & startup cwd auto-filter", () => {
  function createMultiProjectRuntime() {
    const pAlpha = makeProjectShell({
      id: PROJ_A,
      title: "AlphaRepo",
      workspaceRoot: "/workspace/alpha-repo",
    });
    const pBeta = makeProjectShell({
      id: PROJ_B,
      title: "BetaRepo",
      workspaceRoot: "/workspace/beta-repo",
    });
    const pEmpty = makeProjectShell({
      id: PROJ_C,
      title: "EmptyRepo",
      workspaceRoot: "/workspace/empty-repo",
    });

    const tAlpha = makeThreadShell({
      id: ThreadId.make("t-alpha"),
      projectId: PROJ_A,
      title: "Alpha Feature Thread",
      updatedAt: DateTime.makeUnsafe("2026-12-20T12:00:00.000Z"),
    });
    const tBeta = makeThreadShell({
      id: ThreadId.make("t-beta"),
      projectId: PROJ_B,
      title: "Beta Fix Thread",
      updatedAt: DateTime.makeUnsafe("2026-12-20T11:00:00.000Z"),
    });

    return createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          snapshot: makeShellSnapshot({
            projects: [pAlpha, pBeta, pEmpty],
            threads: [tAlpha, tBeta],
          }),
        },
      ],
    });
  }

  test("starting inside a project directory auto-filters threads to that project and selects its thread", async () => {
    const runtime = createMultiProjectRuntime();
    const h = await createVirtualTtyHarness({
      runtime,
      configureAppState: (appState) => {
        appState.requestLaunchCwdFilter("/workspace/beta-repo/src/ui");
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

      await shell.waitFor(
        () =>
          h.appState.selectedProjectId() === PROJ_B &&
          h.appState.activeThread()?.threadId === ThreadId.make("t-beta"),
        { description: "startup launchCwd to auto-filter to BetaRepo and select t-beta" },
      );

      await shell.waitForText("Beta Fix Thread");
      expect(shell.ui.listedThreads().map((t) => t.thread.id)).toEqual([ThreadId.make("t-beta")]);
      expect(shell.getScreen()).toContain("BetaRepo");
      expect(shell.getScreen()).toContain("Beta Fix Thread");
      expect(shell.getScreen()).not.toContain("Alpha Feature Thread");
    } finally {
      await h.cleanup();
    }
  });

  test("starting inside an empty project directory auto-filters to it and starts a draft", async () => {
    const runtime = createMultiProjectRuntime();
    const h = await createVirtualTtyHarness({
      runtime,
      configureAppState: (appState) => {
        appState.requestLaunchCwdFilter("/workspace/empty-repo");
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

      await shell.waitFor(
        () =>
          h.appState.selectedProjectId() === PROJ_C &&
          h.appState.activeDraft()?.projectId === PROJ_C,
        { description: "startup launchCwd in empty project to filter and start draft" },
      );

      expect(h.appState.activeThread()).toBeNull();
      expect(shell.ui.listedThreads()).toEqual([]);
    } finally {
      await h.cleanup();
    }
  });

  test("Alt+O opens Telescope Project Switcher, switches projects, retargets drafts, and clears filter", async () => {
    const runtime = createMultiProjectRuntime();
    const h = await createVirtualTtyHarness({ runtime });

    try {
      const shell = await h.mountWithUi({
        id: "main",
        kind: "single-shell",
        primary: true,
        cols: 120,
        rows: 34,
        renderChild: () => createComponent(SinglePaneShell, {}),
      });

      await shell.waitFor(
        () => h.appState.activeThread()?.threadId === ThreadId.make("t-alpha"),
        { description: "initial thread selection to land on t-alpha" },
      );

      // Alt+O opens the Telescope Project Switcher from anywhere
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "o", option: true }));
      await shell.waitFor(
        () =>
          h.appState.overlay().kind === "project-picker" &&
          shell.getScreen().includes("Switch Project") &&
          shell.getScreen().includes("BetaRepo"),
        { description: "project-picker overlay to render with projects" },
      );

      // Press Alt+O again to toggle closed
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "o", option: true }));
      await shell.waitFor(
        () => h.appState.overlay().kind === "none",
        { description: "Alt+O toggle to close project-picker" },
      );

      // Focus sidebar and press Shift+P to open Project Switcher, move to first project, and press Alt+N to start a draft
      h.appState.setFocusedRegion("sidebar");
      await Bun.sleep(10);
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "p", shift: true }));
      await shell.waitFor(
        () => h.appState.overlay().kind === "project-picker",
        { description: "Sidebar Shift+P to open project-picker" },
      );

      // Index 0 is "All Projects", index 1 is AlphaRepo (most recent), index 2 is BetaRepo
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "down" }));
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "down" }));
      await Bun.sleep(20);
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "n", option: true }));
      await shell.waitFor(
        () =>
          h.appState.overlay().kind === "none" &&
          h.appState.selectedProjectId() === PROJ_B &&
          h.appState.activeDraft()?.projectId === PROJ_B,
        { description: "Alt+N in project-picker to start draft in BetaRepo" },
      );

      // Switch back to thread mode via ui.switchProject to verify full transition
      h.appState.selectThread(ENV_LOCAL, ThreadId.make("t-alpha"));
      shell.ui.switchProject({ environmentId: ENV_LOCAL, projectId: PROJ_B });
      await shell.waitFor(
        () =>
          h.appState.selectedProjectId() === PROJ_B &&
          h.appState.activeThread()?.threadId === ThreadId.make("t-beta"),
        { description: "switchProject(BetaRepo) to filter sidebar and focus t-beta" },
      );

      // Starting a new draft while filtered targets BetaRepo, and switching project retargets it without losing draft text
      await shell.ui.dispatchCommand("chat.new");
      const draftId = h.appState.activeDraft()!.draftId;
      expect(h.appState.activeDraft()?.projectId).toBe(PROJ_B);
      h.appState.setDraftText(draftId, "Draft prompt stays intact");

      shell.ui.switchProject({ environmentId: ENV_LOCAL, projectId: PROJ_A });
      expect(h.appState.selectedProjectId()).toBe(PROJ_A);
      expect(h.appState.activeDraft()?.draftId).toBe(draftId);
      expect(h.appState.activeDraft()?.projectId).toBe(PROJ_A);
      expect(h.appState.getDraftText(draftId)).toBe("Draft prompt stays intact");

      // Backspace in focused sidebar clears project filter back to All Projects
      h.appState.setFocusedRegion("sidebar");
      await Bun.sleep(10);
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "backspace" }));
      await shell.waitFor(
        () => h.appState.selectedProjectId() === null,
        { description: "Sidebar Backspace to clear project filter" },
      );

      // Reattach launchCwd request switches active session to matching project
      h.appState.selectThread(ENV_LOCAL, ThreadId.make("t-alpha"));
      h.appState.requestLaunchCwdFilter("/workspace/beta-repo");
      await shell.waitFor(
        () =>
          h.appState.selectedProjectId() === PROJ_B &&
          h.appState.activeThread()?.threadId === ThreadId.make("t-beta"),
        { description: "reattach launchCwd to switch active session to BetaRepo" },
      );

      // Esc in unfocused sidebar clears active sidebarSearch
      h.appState.setSidebarSearch("nonexistent-query");
      h.appState.setFocusedRegion("sidebar");
      await Bun.sleep(10);
      shell.renderer.keyInput.emit("keypress", makeKeyEvent({ name: "escape" }));
      await shell.waitFor(
        () => h.appState.sidebarSearch() === "",
        { description: "Sidebar Esc to clear active search query when unfocused" },
      );

      // Same-project switchProject on a local draft preserves workspaceMode: "local"
      await shell.ui.dispatchCommand("chat.newLocal");
      expect(h.appState.activeDraft()?.workspaceMode).toBe("local");
      expect(h.appState.activeDraft()?.projectId).toBe(PROJ_B);
      shell.ui.switchProject({ environmentId: ENV_LOCAL, projectId: PROJ_B });
      expect(h.appState.activeDraft()?.workspaceMode).toBe("local");
    } finally {
      await h.cleanup();
    }
  });

  test("multi-env project filter isolates colliding ProjectIds and launchCwd prefers primary/local env on ties", async () => {
    const sharedProjId = ProjectId.make("proj-shared-id");
    const pLocal = makeProjectShell({
      id: sharedProjId,
      title: "SharedRepo",
      workspaceRoot: "/workspace/shared",
    });
    const pRemote = makeProjectShell({
      id: sharedProjId,
      title: "SharedRepo",
      workspaceRoot: "/workspace/shared",
    });
    const tLocal = makeThreadShell({
      id: ThreadId.make("t-shared-local"),
      projectId: sharedProjId,
      title: "Local Shared Thread",
    });
    const tRemote = makeThreadShell({
      id: ThreadId.make("t-shared-remote"),
      projectId: sharedProjId,
      title: "Remote Shared Thread",
    });

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: ENV_LOCAL,
          label: "Local",
          snapshot: makeShellSnapshot({ projects: [pLocal], threads: [tLocal] }),
        },
        {
          environmentId: ENV_REMOTE,
          label: "Remote",
          snapshot: makeShellSnapshot({ projects: [pRemote], threads: [tRemote] }),
        },
      ],
    });

    const h = await createVirtualTtyHarness({ runtime });
    try {
      const shell = await h.mountWithUi({
        id: "main",
        kind: "single-shell",
        primary: true,
        cols: 120,
        rows: 34,
        renderChild: () => createComponent(SinglePaneShell, {}),
      });

      await shell.waitFor(
        () => h.appState.activeThread() !== null,
        { description: "initial thread selected" },
      );

      // Switching specifically to ENV_REMOTE's project must NOT include ENV_LOCAL's thread with the same ProjectId
      shell.ui.switchProject({ environmentId: ENV_REMOTE, projectId: sharedProjId });
      expect(h.appState.selectedProjectRef()).toEqual({
        environmentId: ENV_REMOTE,
        projectId: sharedProjId,
      });
      expect(shell.ui.listedThreads().map((t) => `${t.environmentId}:${t.thread.id}`)).toEqual([
        `${ENV_REMOTE}:t-shared-remote`,
      ]);

      // Even while active thread is on ENV_REMOTE, reattach launchCwd on a tied path prefers ENV_LOCAL (primary env)
      h.appState.requestLaunchCwdFilter("/workspace/shared/src");
      await shell.waitFor(
        () =>
          h.appState.selectedProjectRef()?.environmentId === ENV_LOCAL &&
          h.appState.activeThread()?.threadId === ThreadId.make("t-shared-local"),
        { description: "reattach launchCwd tie-break to favor primary/local env over active remote env" },
      );

      // Clearing All Projects with clearEnvFilter also clears selectedEnvFilter
      h.appState.setSelectedEnvFilter(ENV_REMOTE);
      shell.ui.switchProject(null, { clearEnvFilter: true });
      expect(h.appState.selectedProjectRef()).toBeNull();
      expect(h.appState.selectedEnvFilter()).toBeNull();
    } finally {
      await h.cleanup();
    }
  });
});
