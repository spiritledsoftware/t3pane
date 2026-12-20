import { describe, expect, test } from "bun:test";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type OrchestrationV2ThreadHandoff,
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
  filterListedThreads,
  resolveListedAncestorRef,
  stepListedThread,
  type ListedThreadCandidate,
} from "../src/state/threadVisibility.ts";
import { mountSurface } from "../src/ui/mountSurface.tsx";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");
const ENV_OFFLINE = EnvironmentId.make("env-offline");
const PROJ_LOCAL = ProjectId.make("proj-local");
const PROJ_REMOTE = ProjectId.make("proj-remote");

function departedHandoff(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): OrchestrationV2ThreadHandoff {
  return {
    state: "departed",
    handoffId: "handoff-1",
    environmentId,
    label: "Remote",
    threadId,
  };
}

function makeCandidate(
  id: string,
  opts: {
    environmentId?: EnvironmentId;
    projectId?: ProjectId;
    parentThreadId?: ThreadId | null;
    relationshipToParent?: "fork" | "subagent" | null;
    rootThreadId?: ThreadId;
    sideChat?: boolean;
    workflowStep?: boolean;
    omitLineage?: boolean;
    delegatedFrom?: { environmentId: EnvironmentId; threadId: ThreadId; title?: string } | null;
    handoff?: OrchestrationV2ThreadHandoff | null;
    archivedAt?: DateTime.Utc | null;
    deletedAt?: DateTime.Utc | null;
  } = {},
): ListedThreadCandidate {
  const threadId = ThreadId.make(id);
  return {
    environmentId: opts.environmentId ?? ENV_LOCAL,
    thread: {
      id: threadId,
      projectId: opts.projectId ?? PROJ_LOCAL,
      deletedAt: opts.deletedAt ?? null,
      archivedAt: opts.archivedAt ?? null,
      ...(opts.omitLineage
        ? {}
        : {
            lineage: {
              parentThreadId: opts.parentThreadId ?? null,
              relationshipToParent: opts.relationshipToParent ?? null,
              rootThreadId: opts.rootThreadId ?? threadId,
              ...(opts.sideChat !== undefined ? { sideChat: opts.sideChat } : {}),
              ...(opts.workflowStep !== undefined ? { workflowStep: opts.workflowStep } : {}),
            },
          }),
      ...(opts.delegatedFrom !== undefined
        ? {
            delegatedFrom:
              opts.delegatedFrom === null
                ? null
                : { ...opts.delegatedFrom, title: opts.delegatedFrom.title ?? "Parent" },
          }
        : {}),
      ...(opts.handoff !== undefined ? { handoff: opts.handoff } : {}),
    },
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

describe("filterListedThreads", () => {
  test("keeps root threads, regular forks, and sparse fixtures while excluding subagents, side chats, and workflow steps", () => {
    const rootId = ThreadId.make("root");
    const threads = [
      makeCandidate("root"),
      makeCandidate("fork", {
        parentThreadId: rootId,
        relationshipToParent: "fork",
        rootThreadId: rootId,
      }),
      makeCandidate("subagent", {
        parentThreadId: rootId,
        relationshipToParent: "subagent",
        rootThreadId: rootId,
      }),
      makeCandidate("side-chat", {
        parentThreadId: rootId,
        relationshipToParent: "fork",
        rootThreadId: rootId,
        sideChat: true,
      }),
      makeCandidate("workflow-step", {
        parentThreadId: rootId,
        relationshipToParent: null,
        rootThreadId: rootId,
        workflowStep: true,
      }),
      makeCandidate("sparse-legacy", { omitLineage: true }),
    ];

    expect(filterListedThreads(threads).map((t) => t.thread.id)).toEqual([
      ThreadId.make("root"),
      ThreadId.make("fork"),
      ThreadId.make("sparse-legacy"),
    ]);
  });

  test("excludes remote delegated children whose parent is live, but keeps orphans whose parent is missing or archived", () => {
    const liveParentId = ThreadId.make("live-parent");
    const subagentParentId = ThreadId.make("subagent-parent");
    const archivedParentId = ThreadId.make("archived-parent");
    const now = DateTime.nowUnsafe();

    const threads = [
      makeCandidate("live-parent", { environmentId: ENV_LOCAL }),
      makeCandidate("subagent-parent", {
        environmentId: ENV_LOCAL,
        parentThreadId: liveParentId,
        relationshipToParent: "subagent",
        rootThreadId: liveParentId,
      }),
      makeCandidate("archived-parent", { environmentId: ENV_LOCAL, archivedAt: now }),
      makeCandidate("delegated-under-live", {
        environmentId: ENV_REMOTE,
        delegatedFrom: { environmentId: ENV_LOCAL, threadId: liveParentId },
      }),
      makeCandidate("delegated-under-subagent", {
        environmentId: ENV_REMOTE,
        delegatedFrom: { environmentId: ENV_LOCAL, threadId: subagentParentId },
      }),
      makeCandidate("delegated-parent-archived", {
        environmentId: ENV_REMOTE,
        delegatedFrom: { environmentId: ENV_LOCAL, threadId: archivedParentId },
      }),
      makeCandidate("delegated-parent-offline", {
        environmentId: ENV_REMOTE,
        delegatedFrom: { environmentId: ENV_OFFLINE, threadId: ThreadId.make("missing-parent") },
      }),
    ];

    expect(filterListedThreads(threads).map((t) => t.thread.id)).toEqual([
      liveParentId,
      ThreadId.make("delegated-parent-archived"),
      ThreadId.make("delegated-parent-offline"),
    ]);
  });

  test("excludes departed handoff copies only when their continuation is also listed in the active scope", () => {
    const destId = ThreadId.make("dest");
    const missingDestId = ThreadId.make("missing-dest");

    const threads = [
      makeCandidate("departed-with-dest", {
        environmentId: ENV_LOCAL,
        projectId: PROJ_LOCAL,
        handoff: departedHandoff(ENV_REMOTE, destId),
      }),
      makeCandidate("dest", { environmentId: ENV_REMOTE, projectId: PROJ_REMOTE }),
      makeCandidate("departed-without-dest", {
        environmentId: ENV_LOCAL,
        projectId: PROJ_LOCAL,
        handoff: departedHandoff(ENV_OFFLINE, missingDestId),
      }),
    ];

    // Unscoped: continuation is listed, so source departed copy is hidden
    expect(filterListedThreads(threads).map((t) => t.thread.id)).toEqual([
      destId,
      ThreadId.make("departed-without-dest"),
    ]);

    // Scoped to source environment: continuation is out of scope, so source copy stays visible
    expect(
      filterListedThreads(threads, { environmentId: ENV_LOCAL }).map((t) => t.thread.id),
    ).toEqual([ThreadId.make("departed-with-dest"), ThreadId.make("departed-without-dest")]);

    // Scoped to source project: continuation is in another project, so source copy stays visible
    expect(
      filterListedThreads(threads, { projectId: PROJ_LOCAL }).map((t) => t.thread.id),
    ).toEqual([ThreadId.make("departed-with-dest"), ThreadId.make("departed-without-dest")]);
  });
});

describe("resolveListedAncestorRef", () => {
  test("walks nested subagents, cross-environment delegated chains, and departed handoffs in scope", () => {
    const rootId = ThreadId.make("root");
    const subId = ThreadId.make("sub");
    const remoteChildId = ThreadId.make("remote-child");
    const destId = ThreadId.make("dest");
    const departedId = ThreadId.make("departed");

    const threads = [
      makeCandidate("root", { environmentId: ENV_LOCAL }),
      makeCandidate("sub", {
        environmentId: ENV_LOCAL,
        parentThreadId: rootId,
        relationshipToParent: "subagent",
        rootThreadId: rootId,
      }),
      makeCandidate("remote-child", {
        environmentId: ENV_REMOTE,
        delegatedFrom: { environmentId: ENV_LOCAL, threadId: subId },
      }),
      makeCandidate("departed", {
        environmentId: ENV_LOCAL,
        projectId: PROJ_LOCAL,
        handoff: departedHandoff(ENV_REMOTE, destId),
      }),
      makeCandidate("dest", { environmentId: ENV_REMOTE, projectId: PROJ_REMOTE }),
    ];

    expect(resolveListedAncestorRef({ environmentId: ENV_LOCAL, threadId: rootId }, threads)).toEqual({
      environmentId: ENV_LOCAL,
      threadId: rootId,
    });
    expect(resolveListedAncestorRef({ environmentId: ENV_LOCAL, threadId: subId }, threads)).toEqual({
      environmentId: ENV_LOCAL,
      threadId: rootId,
    });
    expect(
      resolveListedAncestorRef({ environmentId: ENV_REMOTE, threadId: remoteChildId }, threads),
    ).toEqual({
      environmentId: ENV_LOCAL,
      threadId: rootId,
    });
    expect(
      resolveListedAncestorRef({ environmentId: ENV_LOCAL, threadId: departedId }, threads),
    ).toEqual({
      environmentId: ENV_REMOTE,
      threadId: destId,
    });
    // When scoped to ENV_LOCAL, the continuation on ENV_REMOTE is out of scope so departed stays self
    expect(
      resolveListedAncestorRef(
        { environmentId: ENV_LOCAL, threadId: departedId },
        threads,
        { environmentId: ENV_LOCAL },
      ),
    ).toEqual({
      environmentId: ENV_LOCAL,
      threadId: departedId,
    });
  });

  test("returns self cleanly when parent is missing or cyclic", () => {
    const a = ThreadId.make("cycle-a");
    const b = ThreadId.make("cycle-b");
    const threads = [
      makeCandidate("cycle-a", {
        parentThreadId: b,
        relationshipToParent: "subagent",
        rootThreadId: a,
      }),
      makeCandidate("cycle-b", {
        parentThreadId: a,
        relationshipToParent: "subagent",
        rootThreadId: a,
      }),
    ];

    expect(resolveListedAncestorRef({ environmentId: ENV_LOCAL, threadId: a }, threads)).toEqual({
      environmentId: ENV_LOCAL,
      threadId: a,
    });
  });
});

describe("stepListedThread", () => {
  test("advances relative to a subagent's listed ancestor and wraps cleanly for orphaned threads", () => {
    const t1 = ThreadId.make("t-1");
    const t2 = ThreadId.make("t-2");
    const t3 = ThreadId.make("t-3");
    const sub2 = ThreadId.make("sub-2");
    const orphanSub = ThreadId.make("orphan-sub");

    const all = [
      makeCandidate("t-1", { environmentId: ENV_LOCAL }),
      makeCandidate("t-2", { environmentId: ENV_LOCAL }),
      makeCandidate("t-3", { environmentId: ENV_LOCAL }),
      makeCandidate("sub-2", {
        environmentId: ENV_LOCAL,
        parentThreadId: t2,
        relationshipToParent: "subagent",
        rootThreadId: t2,
      }),
      makeCandidate("orphan-sub", {
        environmentId: ENV_LOCAL,
        parentThreadId: ThreadId.make("missing"),
        relationshipToParent: "subagent",
        rootThreadId: orphanSub,
      }),
    ];
    const listed = filterListedThreads(all);

    // Stepping from sub-2 resolves to t-2 (index 1) -> next is t-3, previous is t-1
    expect(
      stepListedThread(listed, { environmentId: ENV_LOCAL, threadId: sub2 }, 1, all)?.thread.id,
    ).toBe(t3);
    expect(
      stepListedThread(listed, { environmentId: ENV_LOCAL, threadId: sub2 }, -1, all)?.thread.id,
    ).toBe(t1);

    // Stepping from an orphaned unlisted thread picks first on next and last on previous (never skips last)
    expect(
      stepListedThread(listed, { environmentId: ENV_LOCAL, threadId: orphanSub }, 1, all)?.thread.id,
    ).toBe(t1);
    expect(
      stepListedThread(listed, { environmentId: ENV_LOCAL, threadId: orphanSub }, -1, all)?.thread.id,
    ).toBe(t3);
  });

  test("distinguishes identical thread IDs across different environments", () => {
    const sharedId = ThreadId.make("shared");
    const localNext = ThreadId.make("local-next");
    const remoteNext = ThreadId.make("remote-next");

    const listed = [
      makeCandidate("shared", { environmentId: ENV_LOCAL }),
      makeCandidate("local-next", { environmentId: ENV_LOCAL }),
      makeCandidate("shared", { environmentId: ENV_REMOTE }),
      makeCandidate("remote-next", { environmentId: ENV_REMOTE }),
    ];

    const stepped = stepListedThread(
      listed,
      { environmentId: ENV_REMOTE, threadId: sharedId },
      1,
      listed,
    );
    expect(stepped?.environmentId).toBe(ENV_REMOTE);
    expect(stepped?.thread.id).toBe(remoteNext);
    expect(stepped?.thread.id).not.toBe(localNext);
  });
});

describe("SidebarSurface subagent filtering", () => {
  test("hides subagent, side-chat, workflow-step, and delegated child threads from the main sidebar and auto-select", async () => {
    const registry = AtomRegistry.make();
    const envMac = EnvironmentId.make("env-macbook");
    const envLinux = EnvironmentId.make("env-linux");
    const projLocal = ProjectId.make("proj-t3pane");
    const projRemote = ProjectId.make("proj-worker");
    const now = DateTime.nowUnsafe();
    const parentId = ThreadId.make("t-parent");
    const destId = ThreadId.make("t-handoff-dest");

    const catalogAtom = Atom.make({
      isReady: true,
      entries: new Map([
        [envMac, { enabled: true, target: { environmentId: envMac, label: "MacBook" } }],
        [envLinux, { enabled: true, target: { environmentId: envLinux, label: "LinuxRig" } }],
      ]),
    });

    const snapshotsAtom = Atom.make(
      new Map([
        [
          envMac,
          {
            projects: [{ id: projLocal, title: "t3pane", workspaceRoot: "/repo", scripts: [] }],
            threads: [
              // Subagent listed FIRST in snapshot to ensure startup auto-select skips it
              {
                id: ThreadId.make("t-sub-spec"),
                projectId: projLocal,
                title: "Review #27 Spec (C1)",
                status: "running",
                activeRunId: "run-sub-1",
                lineage: {
                  parentThreadId: parentId,
                  relationshipToParent: "subagent",
                  rootThreadId: parentId,
                },
                updatedAt: now,
                createdAt: now,
                pullRequests: [],
              },
              {
                id: ThreadId.make("t-sub-standards"),
                projectId: projLocal,
                title: "Standards review (Cycle 1)",
                status: "running",
                activeRunId: "run-sub-2",
                lineage: {
                  parentThreadId: parentId,
                  relationshipToParent: "subagent",
                  rootThreadId: parentId,
                },
                updatedAt: now,
                createdAt: now,
                pullRequests: [],
              },
              {
                id: ThreadId.make("t-side-chat"),
                projectId: projLocal,
                title: "Side chat scratchpad",
                status: "idle",
                lineage: {
                  parentThreadId: parentId,
                  relationshipToParent: "fork",
                  rootThreadId: parentId,
                  sideChat: true,
                },
                updatedAt: now,
                createdAt: now,
                pullRequests: [],
              },
              {
                id: ThreadId.make("t-workflow-step"),
                projectId: projLocal,
                title: "Workflow agent step",
                status: "running",
                activeRunId: "run-wf",
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: ThreadId.make("t-workflow-step"),
                  workflowStep: true,
                },
                updatedAt: now,
                createdAt: now,
                pullRequests: [],
              },
              {
                id: parentId,
                projectId: projLocal,
                title: "Bug hunting with Tear models",
                status: "running",
                activeRunId: "run-parent",
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: parentId,
                },
                updatedAt: now,
                createdAt: now,
                pullRequests: [],
              },
              {
                id: ThreadId.make("t-fork"),
                projectId: projLocal,
                title: "Forked exploration",
                status: "idle",
                lineage: {
                  parentThreadId: parentId,
                  relationshipToParent: "fork",
                  rootThreadId: parentId,
                },
                updatedAt: now,
                createdAt: now,
                pullRequests: [],
              },
              {
                id: ThreadId.make("t-handoff-src"),
                projectId: projLocal,
                title: "Moved thread copy",
                status: "idle",
                handoff: departedHandoff(envLinux, destId),
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: ThreadId.make("t-handoff-src"),
                },
                updatedAt: now,
                createdAt: now,
                pullRequests: [],
              },
            ],
          },
        ],
        [
          envLinux,
          {
            projects: [{ id: projRemote, title: "worker", workspaceRoot: "/worker", scripts: [] }],
            threads: [
              {
                id: ThreadId.make("t-remote-delegated"),
                projectId: projRemote,
                title: "Remote delegated review",
                status: "running",
                activeRunId: "run-remote-sub",
                delegatedFrom: {
                  environmentId: envMac,
                  threadId: parentId,
                  title: "Bug hunting with Tear models",
                },
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: ThreadId.make("t-remote-delegated"),
                },
                updatedAt: now,
                createdAt: now,
                pullRequests: [],
              },
              {
                id: destId,
                projectId: projRemote,
                title: "Moved thread continuation",
                status: "idle",
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: destId,
                },
                updatedAt: now,
                createdAt: now,
                pullRequests: [],
              },
            ],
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
      rows: 28,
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

      // Auto-select must skip unlisted subagents and pick the first listed Active thread in sidebar order
      expect(appState.activeThread()).toEqual({
        environmentId: envMac,
        threadId: ThreadId.make("t-fork"),
      });

      const rendered = dumpRenderer(tty.renderer);
      expect(rendered).toContain("Bug hunting with Tear models");
      expect(rendered).toContain("Forked exploration");
      expect(rendered).toContain("Moved thread continuation");
      expect(rendered).not.toContain("Review #27 Spec");
      expect(rendered).not.toContain("Standards review");
      expect(rendered).not.toContain("Side chat scratchpad");
      expect(rendered).not.toContain("Workflow agent step");
      expect(rendered).not.toContain("Remote delegated review");
      expect(rendered).not.toContain("Moved thread copy");

      // Working shelf header count must reflect only listed working threads (1), not subagents/delegated
      const workingHeader = rendered
        .split("\n")
        .find((line) => line.includes("Working") && !line.includes("t3pane"));
      expect(workingHeader).toBeDefined();
      expect(workingHeader).toMatch(/Working\s+1\b/);

      // Scoping to MacBook brings back the departed source copy since its Linux continuation is out of scope
      appState.setSelectedEnvFilter(envMac);
      await Bun.sleep(100);
      tty.renderer.requestRender();
      await Bun.sleep(50);

      const macOnly = dumpRenderer(tty.renderer);
      expect(macOnly).toContain("Moved thread copy");
      expect(macOnly).not.toContain("Moved thread continuation");
      expect(macOnly).not.toContain("Remote delegated review");
    } finally {
      await tty.destroy();
      await stubRuntime.dispose();
    }
  });
});
