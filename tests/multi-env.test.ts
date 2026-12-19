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
import { mountSurface } from "../src/ui/mountSurface.tsx";

function dumpRenderer(renderer: {
  currentRenderBuffer: { getSpanLines(): Array<{ spans: Array<{ text: string }> }> };
}): string {
  return renderer.currentRenderBuffer
    .getSpanLines()
    .map((line) => line.spans.map((s) => s.text).join(""))
    .join("\n");
}

describe("multi-environment sidebar aggregation", () => {
  test("aggregates threads across multiple connected environments and filters by env", async () => {
    const registry = AtomRegistry.make();
    const envA = EnvironmentId.make("env-macbook");
    const envB = EnvironmentId.make("env-linux-box");
    const projA = ProjectId.make("proj-a");
    const projB = ProjectId.make("proj-b");
    const now = DateTime.nowUnsafe();

    const catalogAtom = Atom.make({
      isReady: true,
      entries: new Map([
        [envA, { enabled: true, target: { environmentId: envA, label: "MacBook" } }],
        [envB, { enabled: true, target: { environmentId: envB, label: "LinuxRig" } }],
      ]),
    });

    const snapshotsAtom = Atom.make(
      new Map([
        [
          envA,
          {
            projects: [{ id: projA, title: "t3tui", workspaceRoot: "/a", scripts: [] }],
            threads: [
              {
                id: ThreadId.make("t-mac"),
                projectId: projA,
                title: "Local Mac Thread",
                status: "idle",
                updatedAt: now,
                createdAt: now,
                pullRequests: [],
              },
            ],
          },
        ],
        [
          envB,
          {
            projects: [{ id: projB, title: "gpu-worker", workspaceRoot: "/b", scripts: [] }],
            threads: [
              {
                id: ThreadId.make("t-linux"),
                projectId: projB,
                title: "Remote Linux Thread",
                status: "idle",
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
      cols: 42,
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

      const allText = dumpRenderer(tty.renderer);
      expect(allText).toContain("Env: All (2)");
      expect(allText).toContain("Local Mac Thread");
      expect(allText).toContain("Remote Linux Thread");
      expect(allText).toContain("MacBook");
      expect(allText).toContain("LinuxRig");

      // Filter down to envB only
      appState.setSelectedEnvFilter(envB);
      await Bun.sleep(100);
      tty.renderer.requestRender();
      await Bun.sleep(50);

      const filteredText = dumpRenderer(tty.renderer);
      expect(filteredText).toContain("Env: LinuxRig");
      expect(filteredText).toContain("Remote Linux Thread");
      expect(filteredText).not.toContain("Local Mac Thread");
    } finally {
      await tty.destroy();
      await stubRuntime.dispose();
    }
  });
});
