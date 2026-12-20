import { describe, expect, test } from "bun:test";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { Atom, AtomRegistry } from "effect/reactivity";
import type net from "node:net";
import { createSocketRenderer } from "../src/daemon/virtualTty.ts";
import { SurfaceManager, type SurfaceRecord } from "../src/daemon/surfaceManager.ts";
import { NoneMuxProvider } from "../src/mux/providers/none.ts";
import type { T3ClientRuntime } from "../src/runtime/clientRuntime.ts";
import { createAppState } from "../src/state/appState.ts";
import {
  isThreadActivelySpinning,
  isThreadBadgeSpinning,
  isThreadInWorkingShelf,
  isThreadWaitingOnBackgroundWork,
  resolveThreadStatusBadge,
  shouldShowSidebarStatusLabel,
} from "../src/state/threadStatus.ts";
import { mountSurface } from "../src/ui/mountSurface.tsx";
import { getIcons, UNICODE_ICONS } from "../src/ui/theme/icons.ts";

const NOW_ISO = "2026-12-20T12:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);

function makeThreadShell(
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  const id = overrides.id ?? ThreadId.make("thread-1");
  const createdAt = DateTime.makeUnsafe("2026-12-20T11:00:00.000Z");
  const visitedAt = DateTime.makeUnsafe("2026-12-20T11:30:00.000Z");
  const completedAt = DateTime.makeUnsafe("2026-12-20T11:45:00.000Z");
  return {
    createdBy: "user",
    creationSource: "web",
    id,
    projectId: ProjectId.make("proj-1"),
    title: "Coordinate subagents",
    providerInstanceId: ProviderInstanceId.make("antigravity"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "gemini-4-neon",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    pullRequests: [],
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: id,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: RunId.make("run-1"),
    latestRunRequestedAt: createdAt,
    latestRunStartedAt: createdAt,
    latestRunCompletedAt: completedAt,
    activeRunId: null,
    activityRunStartedAt: null,
    activityRunStatus: null,
    blockedOnThreadWait: false,
    status: "completed",
    lastError: null,
    pendingRuntimeRequest: null,
    pendingGuestMessageCount: 0,
    latestVisibleMessage: null,
    latestUserMessageAt: createdAt,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 2,
    visibleItemCount: 2,
    createdAt,
    updatedAt: completedAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: visitedAt,
    deletedAt: null,
    ...overrides,
  };
}

function dumpRenderer(renderer: {
  currentRenderBuffer: { getSpanLines(): Array<{ spans: Array<{ text: string }> }> };
}): string {
  return renderer.currentRenderBuffer
    .getSpanLines()
    .map((line) => line.spans.map((s) => s.text).join(""))
    .join("\n");
}

describe("resolveThreadStatusBadge", () => {
  test("shows Waiting instead of Done when a completed thread has a pending subagent task", () => {
    const thread = makeThreadShell({
      status: "completed",
      activeRunId: null,
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
      runningSubagentCount: 1,
    });

    const badge = resolveThreadStatusBadge(thread, UNICODE_ICONS, NOW_MS);
    expect(badge).toEqual({
      icon: UNICODE_ICONS.queued,
      label: "Waiting",
      tone: "muted",
      urgent: false,
    });
    expect(isThreadWaitingOnBackgroundWork(thread)).toBe(true);
    expect(isThreadBadgeSpinning(badge)).toBe(false);
    expect(isThreadActivelySpinning(thread, NOW_MS)).toBe(false);
    expect(isThreadInWorkingShelf(thread, NOW_MS)).toBe(true);
    expect(shouldShowSidebarStatusLabel(badge)).toBe(true);
  });

  test("shows Waiting while a subagent finished and awaits delivery (runningSubagentCount: 0)", () => {
    const thread = makeThreadShell({
      status: "completed",
      pendingBackgroundTasks: [{ taskId: "sub-finished", kind: "subagent" }],
      runningSubagentCount: 0,
    });

    expect(resolveThreadStatusBadge(thread, UNICODE_ICONS, NOW_MS).label).toBe("Waiting");
    expect(isThreadInWorkingShelf(thread, NOW_MS)).toBe(true);
  });

  test("shows Waiting when runningSubagentCount > 0 even if pendingBackgroundTasks is empty", () => {
    const thread = makeThreadShell({
      status: "completed",
      pendingBackgroundTasks: [],
      runningSubagentCount: 2,
    });

    expect(resolveThreadStatusBadge(thread, UNICODE_ICONS, NOW_MS).label).toBe("Waiting");
    expect(isThreadInWorkingShelf(thread, NOW_MS)).toBe(true);
  });

  test("shows Waiting for awaited commands, PR watch monitors, and background_task entries", () => {
    for (const task of [
      { taskId: "cmd-wait", kind: "command" as const, awaited: true as const },
      { taskId: "pull-request-watch:github/org/repo#1", kind: "monitor" as const, awaited: true as const },
      { taskId: "bg-1", kind: "background_task" as const },
    ]) {
      const thread = makeThreadShell({
        status: "completed",
        pendingBackgroundTasks: [task],
      });
      expect(resolveThreadStatusBadge(thread, UNICODE_ICONS, NOW_MS).label).toBe("Waiting");
      expect(isThreadInWorkingShelf(thread, NOW_MS)).toBe(true);
    }
  });

  test("still shows Done for unawaited background commands (e.g. dev server) or monitors", () => {
    for (const task of [
      { taskId: "dev-server", kind: "command" as const },
      { taskId: "watch-log", kind: "monitor" as const },
    ]) {
      const thread = makeThreadShell({
        status: "completed",
        pendingBackgroundTasks: [task],
        runningSubagentCount: 0,
      });
      const badge = resolveThreadStatusBadge(thread, UNICODE_ICONS, NOW_MS);
      expect(badge).toEqual({
        icon: UNICODE_ICONS.done,
        label: "Done",
        tone: "success",
        urgent: false,
      });
      expect(isThreadInWorkingShelf(thread, NOW_MS)).toBe(false);
    }
  });

  test("shows Working when the parent turn is actively running alongside subagents", () => {
    const thread = makeThreadShell({
      status: "running",
      activeRunId: RunId.make("run-active"),
      activityRunStatus: "running",
      runningSubagentCount: 2,
      pendingBackgroundTasks: [],
    });

    const badge = resolveThreadStatusBadge(thread, UNICODE_ICONS, NOW_MS);
    expect(badge.label).toBe("Working");
    expect(isThreadBadgeSpinning(badge)).toBe(true);
    expect(isThreadInWorkingShelf(thread, NOW_MS)).toBe(true);
  });

  test("shows Waiting (not spinning Working) when an active run is blocked on a thread wait", () => {
    const thread = makeThreadShell({
      status: "running",
      activeRunId: RunId.make("run-wait"),
      activityRunStatus: "running",
      blockedOnThreadWait: true,
    });

    const badge = resolveThreadStatusBadge(thread, UNICODE_ICONS, NOW_MS);
    expect(badge).toEqual({
      icon: UNICODE_ICONS.queued,
      label: "Waiting",
      tone: "muted",
      urgent: false,
    });
    expect(isThreadBadgeSpinning(badge)).toBe(false);
    expect(isThreadInWorkingShelf(thread, NOW_MS)).toBe(true);
  });

  test("prioritizes Failed and pending requests over Waiting even with background tasks", () => {
    const failed = makeThreadShell({
      status: "failed",
      lastError: "Provider turn failed.",
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
    });
    expect(resolveThreadStatusBadge(failed, UNICODE_ICONS, NOW_MS).label).toBe("Failed");
    expect(isThreadInWorkingShelf(failed, NOW_MS)).toBe(false);

    const approval = makeThreadShell({
      status: "completed",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-1"),
        kind: "command",
        blocking: true,
        createdAt: DateTime.makeUnsafe(NOW_ISO),
      },
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
    });
    expect(resolveThreadStatusBadge(approval, UNICODE_ICONS, NOW_MS).label).toBe("Approval");
    expect(isThreadInWorkingShelf(approval, NOW_MS)).toBe(false);

    const userAction = makeThreadShell({
      status: "completed",
      pendingBackgroundTasks: [
        { taskId: "login", kind: "command", awaited: true, needsUserAction: true },
      ],
    });
    const actionBadge = resolveThreadStatusBadge(userAction, UNICODE_ICONS, NOW_MS);
    expect(actionBadge).toEqual({
      icon: UNICODE_ICONS.question,
      label: "Needs you",
      tone: "indigo",
      urgent: true,
    });
    expect(isThreadInWorkingShelf(userAction, NOW_MS)).toBe(false);
  });

  test("transitions back to Done once all subagents clear", () => {
    const thread = makeThreadShell({
      status: "completed",
      pendingBackgroundTasks: [],
      runningSubagentCount: 0,
    });
    const badge = resolveThreadStatusBadge(thread, UNICODE_ICONS, NOW_MS);
    expect(badge).toEqual({
      icon: UNICODE_ICONS.done,
      label: "Done",
      tone: "success",
      urgent: false,
    });
  });
});

describe("SidebarSurface rendering for threads waiting on subagents", () => {
  test("renders Waiting label and icon (not Done) and places the thread in the Working shelf", async () => {
    const registry = AtomRegistry.make();
    const envId = EnvironmentId.make("env-local");
    const projectId = ProjectId.make("proj-1");
    const waitingId = ThreadId.make("thread-waiting");
    const doneId = ThreadId.make("thread-done");

    const catalogAtom = Atom.make({
      entries: new Map([
        [envId, { enabled: true, target: { label: "Local" }, unsupportedReason: undefined }],
      ]),
    });

    const waitingThread = makeThreadShell({
      id: waitingId,
      projectId,
      title: "Orchestrate workers",
      status: "completed",
      activeRunId: null,
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
      runningSubagentCount: 1,
    });
    const doneThread = makeThreadShell({
      id: doneId,
      projectId,
      title: "Finished task",
      status: "completed",
      activeRunId: null,
      pendingBackgroundTasks: [],
      runningSubagentCount: 0,
    });

    const snapshotsAtom = Atom.make(
      new Map([
        [
          envId,
          {
            projects: [{ id: projectId, title: "t3pane", workspaceRoot: "/t3pane", scripts: [] }],
            threads: [waitingThread, doneThread],
          },
        ],
      ]),
    );

    const stubRuntime = {
      discovered: null,
      hasAuth: false,
      registry,
      atoms: {
        catalog: { catalogValueAtom: catalogAtom },
        allShellSnapshotsAtom: snapshotsAtom,
        allServerConfigsAtom: Atom.make(new Map()),
        server: { configValueAtom: () => Atom.make(null) },
        shell: { stateValueAtom: () => Atom.make(null) },
        threadDetails: {
          threadAtom: () => Atom.make(null),
          isolatedTimelineVisibleTurnItemsAtom: () => Atom.make([]),
          pendingRequestsAtom: () => Atom.make(null),
          queueWorkflowAtom: () => Atom.make(null),
          checkpointSummariesAtom: () => Atom.make([]),
        },
      },
      notifyWakeup() {},
      async dispose() {
        await registry.dispose();
      },
    } as unknown as T3ClientRuntime;

    const appState = createAppState();
    const mux = new NoneMuxProvider();
    const surfaceManager = new SurfaceManager({
      runtime: stubRuntime,
      appState,
      mux,
      socketPath: "/tmp/unused.sock",
      cliEntryPath: "/unused",
      mountFn: mountSurface,
      onQuit: async () => {},
    });

    const fakeSocket = {
      destroyed: false,
      writable: true,
      write: () => true,
    } as unknown as net.Socket;
    const tty = await createSocketRenderer(fakeSocket, {
      surfaceId: "sidebar",
      cols: 44,
      rows: 24,
      pid: process.pid,
      env: {},
    });

    const surface: SurfaceRecord = {
      id: "sidebar",
      kind: "sidebar",
      primary: true,
      floating: false,
      params: {},
      paneId: null,
      socket: null,
      tty,
      title: "Sidebar",
    };

    try {
      await mountSurface(tty.renderer, surface, {
        runtime: stubRuntime,
        appState,
        mux,
        surfaceManager,
      });
      await Bun.sleep(150);
      tty.renderer.requestRender();
      await Bun.sleep(50);

      const rendered = dumpRenderer(tty.renderer);
      const lines = rendered.split("\n");
      const icons = getIcons(appState.tuiSettings().nerdFontIcons);

      // Finished thread keeps its green checkmark (Done)
      const doneLine = lines.find((line) => line.includes("Finished task"));
      expect(doneLine).toBeDefined();
      expect(doneLine).toContain(icons.done);

      // Waiting thread sits in the Working shelf and displays Waiting icon + label, never Done
      const workingHeader = lines.find((line) => /\bWorking\s+1\b/.test(line));
      expect(workingHeader).toBeDefined();

      const waitingTitleIdx = lines.findIndex((line) => line.includes("Orchestrate workers"));
      expect(waitingTitleIdx).toBeGreaterThan(-1);
      expect(lines[waitingTitleIdx]).toContain(icons.queued);
      expect(lines[waitingTitleIdx]).not.toContain(icons.done);
      expect(lines[waitingTitleIdx + 1]).toContain("Waiting");
    } finally {
      await tty.destroy();
      await stubRuntime.dispose();
    }
  });
});
