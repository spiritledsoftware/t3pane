import { describe, expect, test } from "bun:test";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { createVirtualTtyHarness } from "./helpers/liveTuiHarness.ts";
import {
  createStubRuntime,
  makeProjectShell,
  makeShellSnapshot,
  makeThreadShell,
} from "./helpers/mockRuntime.ts";

describe("multi-environment sidebar aggregation", () => {
  test("aggregates threads across multiple connected environments and filters by env", async () => {
    const envA = EnvironmentId.make("env-macbook");
    const envB = EnvironmentId.make("env-linux-box");
    const projA = ProjectId.make("proj-a");
    const projB = ProjectId.make("proj-b");
    const now = DateTime.nowUnsafe();

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: envA,
          label: "MacBook",
          snapshot: makeShellSnapshot({
            projects: [makeProjectShell({ id: projA, title: "t3pane", workspaceRoot: "/a" })],
            threads: [
              makeThreadShell({
                id: ThreadId.make("t-mac"),
                projectId: projA,
                title: "Local Mac Thread",
                status: "idle",
                updatedAt: now,
                createdAt: now,
              }),
            ],
          }),
        },
        {
          environmentId: envB,
          label: "LinuxRig",
          snapshot: makeShellSnapshot({
            projects: [makeProjectShell({ id: projB, title: "gpu-worker", workspaceRoot: "/b" })],
            threads: [
              makeThreadShell({
                id: ThreadId.make("t-linux"),
                projectId: projB,
                title: "Remote Linux Thread",
                status: "idle",
                updatedAt: now,
                createdAt: now,
              }),
            ],
          }),
        },
      ],
    });

    const h = await createVirtualTtyHarness({ runtime });

    try {
      const sidebar = await h.mountSurface({
        id: "sidebar",
        kind: "sidebar",
        primary: true,
        cols: 42,
        rows: 24,
        title: "Sidebar",
      });

      await sidebar.waitFor(
        () =>
          sidebar.getScreen().includes("All (2)") &&
          sidebar.getScreen().includes("Local Mac Thread") &&
          sidebar.getScreen().includes("Remote Linux Thread"),
        { description: "multi-env sidebar threads to render" },
      );

      const allText = sidebar.getScreen();
      expect(allText).toContain("All (2)");
      expect(allText).toContain("Local Mac Thread");
      expect(allText).toContain("Remote Linux Thread");
      expect(allText).toContain("MacBook");
      expect(allText).toContain("LinuxRig");

      // Filter down to envB only
      h.appState.setSelectedEnvFilter(envB);
      await sidebar.waitFor(
        () =>
          sidebar.getScreen().includes("Remote Linux Thread") &&
          !sidebar.getScreen().includes("Local Mac Thread"),
        { description: "sidebar to filter down to LinuxRig only" },
      );

      const filteredText = sidebar.getScreen();
      expect(filteredText).toContain("LinuxRig");
      expect(filteredText).toContain("Remote Linux Thread");
      expect(filteredText).not.toContain("Local Mac Thread");
    } finally {
      await h.cleanup();
    }
  });
});
