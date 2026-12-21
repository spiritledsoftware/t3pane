import { describe, expect, test } from "bun:test";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { mSource } from "gt-i18n";
import fs from "node:fs";
import {
  MAX_MACOS_SUN_PATH_BYTES,
  allocateShortSocketPath,
  stripAnsi,
  waitFor,
} from "./helpers/liveTuiHarness.ts";
import {
  createStubRuntime,
  makeProjectShell,
  makeRuntimeCommand,
  makeServerConfig,
  makeServerProvider,
  makeShellSnapshot,
  makeThreadShell,
} from "./helpers/mockRuntime.ts";

describe("shared live TUI harness & typed mock factories", () => {
  test("preload initializes gt-i18n automatically without manual ensureGtInitialized()", () => {
    expect(mSource("Initialized via preload")).toBe("Initialized via preload");
  });

  test("allocateShortSocketPath guarantees sun_path well under macOS 104-byte limit and cleans up", () => {
    const alloc = allocateShortSocketPath("t3p-");
    try {
      expect(Buffer.byteLength(alloc.socketPath, "utf8")).toBeLessThan(MAX_MACOS_SUN_PATH_BYTES);
      expect(fs.existsSync(alloc.dir)).toBe(true);
    } finally {
      alloc.cleanup();
    }
    expect(fs.existsSync(alloc.dir)).toBe(false);
  });

  test("stripAnsi removes CSI, OSC, DCS, and single-char escape sequences", () => {
    const raw = "\x1b]2;Window Title\x07\x1b[32mHello\x1b[0m \x1bPtmux;\x1b\\World\x1b[1;2H";
    expect(stripAnsi(raw)).toBe("Hello World");
  });

  test("waitFor fails fast with captured stripped screen output on timeout", async () => {
    let caught: Error | null = null;
    try {
      await waitFor(() => false, {
        timeoutMs: 60,
        intervalMs: 10,
        description: "expected marker",
        getScreen: () => "Current screen frame: Sidebar | Thread",
      });
    } catch (err) {
      caught = err as Error;
    }

    expect(caught).not.toBeNull();
    expect(caught!.message).toContain("Timed out after 60ms");
    expect(caught!.message).toContain("expected marker");
    expect(caught!.message).toContain("Current screen frame: Sidebar | Thread");
  });

  test("typed mock factories produce schema-complete ServerConfig, ServerProvider, ThreadShell, ShellSnapshot, and T3ClientRuntime", async () => {
    const envId = EnvironmentId.make("env-test");
    const projectId = ProjectId.make("proj-test");
    const threadId = ThreadId.make("thread-test");

    const provider = makeServerProvider();
    const config = makeServerConfig({
      environment: { environmentId: envId, label: "Test Host" },
      providers: [provider],
    });
    expect(config.environment.capabilities.threadForceStop).toBe(true);
    expect(config.settings.defaultThreadEnvMode).toBeDefined();

    const project = makeProjectShell({ id: projectId, title: "demo" });
    const thread = makeThreadShell({ id: threadId, projectId, title: "Demo thread" });
    const snapshot = makeShellSnapshot({ projects: [project], threads: [thread] });

    // presentThreadShell requires valid DateTime createdAt/updatedAt and full shell fields
    const presented = presentThreadShell(envId, thread);
    expect(presented.id).toBe(threadId);
    expect(typeof presented.createdAt).toBe("string");
    expect(typeof presented.updatedAt).toBe("string");

    const seen: Array<{
      readonly environmentId: EnvironmentId;
      readonly input: { readonly threadId: ThreadId; readonly visitedAt?: string };
    }> = [];
    const visitCmd = makeRuntimeCommand<
      {
        readonly environmentId: EnvironmentId;
        readonly input: { readonly threadId: ThreadId; readonly visitedAt?: string };
      },
      undefined
    >("test:visit", (arg) => {
      seen.push(arg);
      return undefined;
    });

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: envId,
          label: "Test Host",
          snapshot,
          serverConfig: config,
        },
      ],
      threadCommands: {
        visit: visitCmd,
      },
    });

    try {
      expect(runtime.registry.get(runtime.atoms.allShellSnapshotsAtom).get(envId)).toBe(snapshot);
      expect(runtime.registry.get(runtime.atoms.allServerConfigsAtom).get(envId)).toBe(config);
      expect(runtime.registry.get(runtime.atoms.server.configValueAtom(envId))).toBe(config);
      expect(
        runtime.registry.get(
          runtime.atoms.threadDetails.runStopAtom({ environmentId: envId, threadId }),
        ),
      ).toBeNull();

      await Effect.runPromise(
        runtime.atoms.threadCommands.visit.run(runtime.registry, {
          environmentId: envId,
          input: { threadId, visitedAt: "2026-12-20T12:00:00.000Z" },
        }),
      );
      expect(seen).toEqual([
        {
          environmentId: envId,
          input: { threadId, visitedAt: "2026-12-20T12:00:00.000Z" },
        },
      ]);
    } finally {
      await runtime.dispose();
    }
  });
});
