import { describe, expect, test } from "bun:test";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { mSource } from "gt-i18n";
import fs from "node:fs";
import {
  MAX_MACOS_SUN_PATH_BYTES,
  allocateShortSocketPath,
  createVirtualTtyHarness,
  makeKeyEvent,
  startLiveDaemonHarness,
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

  test("makeKeyEvent builds a real KeyEvent preserving modifiers and preventDefault", () => {
    const ev = makeKeyEvent({ name: "k", ctrl: true, super: true });
    expect(ev.name).toBe("k");
    expect(ev.ctrl).toBe(true);
    expect(ev.super).toBe(true);
    expect(ev.defaultPrevented).toBe(false);
    ev.preventDefault();
    expect(ev.defaultPrevented).toBe(true);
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
    const disabledEnvId = EnvironmentId.make("env-disabled");
    const unsupportedEnvId = EnvironmentId.make("env-unsupported");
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
          serverConfig: config,
        },
        {
          environmentId: disabledEnvId,
          label: "Disabled",
          enabled: false,
          snapshot,
          serverConfig: config,
        },
        {
          environmentId: unsupportedEnvId,
          label: "Unsupported",
          unsupportedReason: "protocol_mismatch",
          snapshot,
          serverConfig: config,
        },
      ],
      threadCommands: {
        visit: visitCmd,
      },
    });

    try {
      // Disabled / unsupported envs are excluded from derived all* maps
      expect(runtime.registry.get(runtime.atoms.allServerConfigsAtom).get(envId)).toBe(config);
      expect(runtime.registry.get(runtime.atoms.allServerConfigsAtom).has(disabledEnvId)).toBe(false);
      expect(runtime.registry.get(runtime.atoms.allServerConfigsAtom).has(unsupportedEnvId)).toBe(false);
      expect(runtime.registry.get(runtime.atoms.allConnectionStatesAtom).get(envId)?.phase).toBe(
        "connected",
      );
      expect(runtime.registry.get(runtime.atoms.server.configValueAtom(envId))).toBe(config);
      expect(runtime.registry.get(runtime.atoms.server.configValueAtom(null))).toBeNull();

      // Initially no snapshot -> status is "empty"; setSnapshot updates both allShellSnapshotsAtom and allShellSnapshotStatusesAtom
      expect(runtime.registry.get(runtime.atoms.allShellSnapshotStatusesAtom).get(envId)).toBe("empty");
      runtime.stub.setSnapshot(envId, snapshot);
      expect(runtime.registry.get(runtime.atoms.allShellSnapshotsAtom).get(envId)).toBe(snapshot);
      expect(runtime.registry.get(runtime.atoms.allShellSnapshotStatusesAtom).get(envId)).toBe("live");

      // peerLinks.refreshNamesLacking is a callable 3-arg function, not an AtomCommand
      expect(typeof runtime.atoms.peerLinks.refreshNamesLacking).toBe("function");
      expect(() =>
        runtime.atoms.peerLinks.refreshNamesLacking(runtime.registry, envId, [disabledEnvId]),
      ).not.toThrow();

      // threadDetails.assistantMessageTextAtom & reasoningTextAtom accept (ref, itemId) and default to null
      const ref = { environmentId: envId, threadId };
      expect(
        runtime.registry.get(runtime.atoms.threadDetails.assistantMessageTextAtom(ref, "item-1")),
      ).toBeNull();
      expect(
        runtime.registry.get(runtime.atoms.threadDetails.reasoningTextAtom(ref, "item-1")),
      ).toBeNull();
      expect(runtime.registry.get(runtime.atoms.threadDetails.runStopAtom(ref))).toBeNull();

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

  test("harnesses default isolateHome to true, restore env on cleanup, and dispose caller runtime if beforeStart throws", async () => {
    const prevT3Home = process.env.T3_HOME;
    const prevXdgConfig = process.env.XDG_CONFIG_HOME;

    // 1. Daemon harness defaults isolateHome to true and restores env cleanly
    const daemonH = await startLiveDaemonHarness({ mountFn: async () => {} });
    try {
      expect(process.env.T3_HOME).toBe(daemonH.tempDir);
      expect(process.env.XDG_CONFIG_HOME).toContain(daemonH.tempDir);
    } finally {
      await daemonH.cleanup();
    }
    expect(process.env.T3_HOME).toBe(prevT3Home);
    expect(process.env.XDG_CONFIG_HOME).toBe(prevXdgConfig);

    // 2. Virtual-TTY harness defaults isolateHome to true, runs beforeStart, and disposes caller runtime on beforeStart error
    let disposed = false;
    const baseRuntime = createStubRuntime();
    const trackedRuntime = {
      ...baseRuntime,
      async dispose() {
        disposed = true;
        await baseRuntime.dispose();
      },
    };
    let beforeStartSawTempDir = false;
    let caughtError: Error | null = null;
    try {
      await createVirtualTtyHarness({
        runtime: trackedRuntime,
        isolateHome: false,
        beforeStart: ({ tempDir }) => {
          beforeStartSawTempDir = fs.existsSync(tempDir);
          throw new Error("boom in beforeStart");
        },
      });
    } catch (err) {
      caughtError = err as Error;
    }
    expect(beforeStartSawTempDir).toBe(true);
    expect(caughtError?.message).toBe("boom in beforeStart");
    expect(disposed).toBe(true);
    expect(process.env.T3_HOME).toBe(prevT3Home);
  });
});
