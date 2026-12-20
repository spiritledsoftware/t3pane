import { describe, expect, test } from "bun:test";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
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
  type ListedThreadCandidate,
} from "../src/state/threadVisibility.ts";
import { mountSurface } from "../src/ui/mountSurface.tsx";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");
const ENV_OFFLINE = EnvironmentId.make("env-offline");

function makeCandidate(
  id: string,
  opts: {
    environmentId?: EnvironmentId;
    parentThreadId?: ThreadId | null;
    relationshipToParent?: "fork" | "subagent" | null;
    rootThreadId?: ThreadId;
    sideChat?: boolean;
    workflowStep?: boolean;
    omitLineage?: boolean;
    delegatedFrom?: { environmentId: EnvironmentId; threadId: ThreadId; title?: string } | null;
    handoff?:
      | { state: "departed"; environmentId: EnvironmentId; threadId: ThreadId }
      | { state: "arrived"; environmentId: EnvironmentId; threadId: ThreadId }
      | null;
    archivedAt?: DateTime.Utc | null;
    deletedAt?: DateTime.Utc | null;
  } = {},
): ListedThreadCandidate {
  const threadId = ThreadId.make(id);
  return {
    environmentId: opts.environmentId ?? ENV_LOCAL,
    thread: {
      id: threadId,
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
      ...(opts.handoff !== undefined ? { handoff: opts.handoff as never } : {}),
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

  test("excludes departed handoff copies only when their continuation is also listed", () => {
    const destId = ThreadId.make("dest");
    const missingDestId = ThreadId.make("missing-dest");

    const threads = [
      makeCandidate("departed-with-dest", {
        environmentId: ENV_LOCAL,
        handoff: { state: "departed", environmentId: ENV_REMOTE, threadId: destId },
      }),
      makeCandidate("dest", { environmentId: ENV_REMOTE }),
      makeCandidate("departed-without-dest", {
        environmentId: ENV_LOCAL,
        handoff: { state: "departed", environmentId: ENV_OFFLINE, threadId: missingDestId },
      }),
    ];

    expect(filterListedThreads(threads).map((t) => t.thread.id)).toEqual([
      destId,
      ThreadId.make("departed-without-dest"),
    ]);
  });
});

describe("resolveListedAncestorRef", () => {
  test("walks nested subagents and cross-environment delegated chains back to the listed parent", () => {
    const rootId = ThreadId.make("root");
    const subId = ThreadId.make("sub");
    const remoteChildId = ThreadId.make("remote-child");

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

describe("SidebarSurface subagent filtering", () => {
  test("hides subagent, side-chat, workflow-step, and delegated child threads from the main sidebar and auto-select", async () => {
    const registry = AtomRegistry.make();
    const env = EnvironmentId.make("env-macbook");
    const proj = ProjectId.make("proj-t3pane");
    const now = DateTime.nowUnsafe();
    const parentId = ThreadId.make("t-parent");

    const catalogAtom = Atom.make({
      isReady: true,
      entries: new Map([[env, { enabled: true, target: { environmentId: env, label: "MacBook" } }]]),
    });

    const snapshotsAtom = Atom.make(
      new Map([
        [
          env,
          {
            projects: [{ id: proj, title: "t3pane", workspaceRoot: "/repo", scripts: [] }],
            threads: [
              // Subagent listed FIRST in snapshot to ensure startup auto-select skips it
              {
                id: ThreadId.make("t-sub-spec"),
                projectId: proj,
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
                projectId: proj,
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
                projectId: proj,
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
                projectId: proj,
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
                projectId: proj,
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
                projectId: proj,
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
      rows: 26,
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

      // Auto-select must pick the listed parent thread, not the subagent first in the snapshot
      expect(appState.activeThread()).toEqual({ environmentId: env, threadId: parentId });

      const rendered = dumpRenderer(tty.renderer);
      expect(rendered).toContain("Bug hunting with Tear models");
      expect(rendered).toContain("Forked exploration");
      expect(rendered).not.toContain("Review #27 Spec");
      expect(rendered).not.toContain("Standards review");
      expect(rendered).not.toContain("Side chat scratchpad");
      expect(rendered).not.toContain("Workflow agent step");

      // Working shelf header count must reflect only listed working threads (1), not subagents
      const workingHeader = rendered
        .split("\n")
        .find((line) => line.includes("Working") && !line.includes("t3pane"));
      expect(workingHeader).toBeDefined();
      expect(workingHeader).toMatch(/Working\s+1\b/);
    } finally {
      await tty.destroy();
      await stubRuntime.dispose();
    }
  });
});
