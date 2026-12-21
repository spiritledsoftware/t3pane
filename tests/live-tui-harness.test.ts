import { describe, expect, test } from "bun:test";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  EnvironmentId,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { mSource } from "gt-i18n";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getTuiSettingsPath } from "../src/runtime/paths.ts";
import {
  DEFAULT_TUI_SETTINGS,
  loadTuiSettings,
  saveTuiSettings,
} from "../src/runtime/tuiSettings.ts";
import { createAppState } from "../src/state/appState.ts";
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
  makeRun,
  makeRuntimeCommand,
  makeServerConfig,
  makeServerProvider,
  makeShellSnapshot,
  makeThreadProjection,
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

  async function withSeededHostTuiSettings(
    prefix: string,
    fn: (settingsPath: string) => void | Promise<void>,
  ): Promise<void> {
    const prevT3Home = process.env.T3_HOME;
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    try {
      process.env.T3_HOME = tmpHome;
      const settingsPath = getTuiSettingsPath();
      saveTuiSettings({ nerdFontIcons: true, transparentBackground: true }, settingsPath);
      await fn(settingsPath);
    } finally {
      if (prevT3Home === undefined) delete process.env.T3_HOME;
      else process.env.T3_HOME = prevT3Home;
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  }

  test("createAppState({ persistTuiSettings: false }) ignores disk tui-settings.json, skips watchTuiSettings, merges initialTuiSettings, and updates in memory only", async () => {
    await withSeededHostTuiSettings("t3p-inmem-settings-", async (settingsPath) => {
      const defaultInMem = createAppState({ persistTuiSettings: false });
      expect(defaultInMem.tuiSettings()).toEqual(DEFAULT_TUI_SETTINGS);

      const seededInMem = createAppState({
        persistTuiSettings: false,
        initialTuiSettings: { compactChrome: "always", ansiColors: true },
      });
      expect(seededInMem.tuiSettings()).toEqual({
        ...DEFAULT_TUI_SETTINGS,
        compactChrome: "always",
        ansiColors: true,
      });

      seededInMem.updateTuiSettings({ nerdFontIcons: true, leaderKey: "ctrl+b" });
      expect(seededInMem.tuiSettings()).toEqual({
        ...DEFAULT_TUI_SETTINGS,
        nerdFontIcons: true,
        compactChrome: "always",
        ansiColors: true,
        leaderKey: "ctrl+b",
      });

      // Invalid leaderKey preserves current in-memory leaderKey just like saveTuiSettings
      seededInMem.updateTuiSettings({ leaderKey: "escape" });
      expect(seededInMem.tuiSettings().leaderKey).toBe("ctrl+b");

      // Disk file remains untouched by in-memory updates
      expect(loadTuiSettings(settingsPath)).toEqual({
        ...DEFAULT_TUI_SETTINGS,
        nerdFontIcons: true,
        transparentBackground: true,
      });

      // External disk edits must not live-reload when persistTuiSettings is false
      saveTuiSettings({ nerdFontIcons: false, compactChrome: "never" }, settingsPath);
      await Bun.sleep(60);
      expect(defaultInMem.tuiSettings()).toEqual(DEFAULT_TUI_SETTINGS);
      expect(seededInMem.tuiSettings()).toEqual({
        ...DEFAULT_TUI_SETTINGS,
        nerdFontIcons: true,
        compactChrome: "always",
        ansiColors: true,
        leaderKey: "ctrl+b",
      });
    });
  });

  test("createVirtualTtyHarness ignores host T3_HOME tui-settings.json, avoids disk writes, honors explicit tuiSettings overrides, and preserves beforeStart disk seeding", async () => {
    await withSeededHostTuiSettings("t3p-vtty-settings-", async (settingsPath) => {
      const defaultHarness = await createVirtualTtyHarness();
      try {
        expect(defaultHarness.appState.tuiSettings()).toEqual(DEFAULT_TUI_SETTINGS);
        defaultHarness.appState.updateTuiSettings({ compactChrome: "never" });
        expect(defaultHarness.appState.tuiSettings().compactChrome).toBe("never");
        // In-memory mode must not write tui-settings.json into the isolated temp dir
        expect(fs.existsSync(getTuiSettingsPath())).toBe(false);
      } finally {
        await defaultHarness.cleanup();
      }

      const overrideHarness = await createVirtualTtyHarness({
        tuiSettings: { nerdFontIcons: true, compactChrome: "always" },
      });
      try {
        expect(overrideHarness.appState.tuiSettings()).toEqual({
          ...DEFAULT_TUI_SETTINGS,
          nerdFontIcons: true,
          compactChrome: "always",
        });
      } finally {
        await overrideHarness.cleanup();
      }

      // Compatibility: beforeStart disk-seeded tui-settings.json is still loaded when tuiSettings is omitted
      const beforeStartHarness = await createVirtualTtyHarness({
        beforeStart: () => {
          saveTuiSettings({ nerdFontIcons: true, compactChrome: "always" }, getTuiSettingsPath());
        },
      });
      try {
        expect(beforeStartHarness.appState.tuiSettings()).toEqual({
          ...DEFAULT_TUI_SETTINGS,
          nerdFontIcons: true,
          compactChrome: "always",
        });
      } finally {
        await beforeStartHarness.cleanup();
      }

      // Host file remains unchanged
      expect(loadTuiSettings(settingsPath)).toEqual({
        ...DEFAULT_TUI_SETTINGS,
        nerdFontIcons: true,
        transparentBackground: true,
      });
    });
  });

  test("overlapping createVirtualTtyHarness instances with different tuiSettings do not interfere and restore env cleanly on FIFO cleanup", async () => {
    const prevT3Home = process.env.T3_HOME;
    const prevXdgConfig = process.env.XDG_CONFIG_HOME;
    const prevXdgState = process.env.XDG_STATE_HOME;

    const hNerd = await createVirtualTtyHarness({
      tuiSettings: { nerdFontIcons: true, compactChrome: "always" },
    });
    const hPlain = await createVirtualTtyHarness({
      tuiSettings: { nerdFontIcons: false, compactChrome: "never" },
    });

    try {
      const hPlainT3Home = process.env.T3_HOME;
      expect(hNerd.appState.tuiSettings().nerdFontIcons).toBe(true);
      expect(hNerd.appState.tuiSettings().compactChrome).toBe("always");
      expect(hPlain.appState.tuiSettings().nerdFontIcons).toBe(false);
      expect(hPlain.appState.tuiSettings().compactChrome).toBe("never");

      hNerd.appState.updateTuiSettings({ ansiColors: true });
      hPlain.appState.updateTuiSettings({ transparentBackground: true });

      expect(hNerd.appState.tuiSettings().ansiColors).toBe(true);
      expect(hNerd.appState.tuiSettings().transparentBackground).toBe(false);
      expect(hPlain.appState.tuiSettings().ansiColors).toBe(false);
      expect(hPlain.appState.tuiSettings().transparentBackground).toBe(true);

      // FIFO cleanup: cleaning up hNerd first keeps hPlain's isolated env active
      await hNerd.cleanup();
      expect(process.env.T3_HOME).toBe(hPlainT3Home);
      expect(fs.existsSync(hPlainT3Home!)).toBe(true);

      await hPlain.cleanup();
    } finally {
      await hNerd.cleanup();
      await hPlain.cleanup();
    }

    expect(process.env.T3_HOME).toBe(prevT3Home);
    expect(process.env.XDG_CONFIG_HOME).toBe(prevXdgConfig);
    expect(process.env.XDG_STATE_HOME).toBe(prevXdgState);
  });

  test("makeRun produces coherent defaults across pre-start, active, and terminal statuses", () => {
    const isRun = Schema.is(OrchestrationV2Run);

    const completed = makeRun();
    expect(isRun(completed)).toBe(true);
    expect(completed.status).toBe("completed");
    expect(completed.startedAt).not.toBeNull();
    expect(completed.completedAt).not.toBeNull();

    const running = makeRun({ id: RunId.make("run-active"), status: "running" });
    expect(isRun(running)).toBe(true);
    expect(running.id).toBe(RunId.make("run-active"));
    expect(running.startedAt).not.toBeNull();
    expect(running.completedAt).toBeNull();

    const queued = makeRun({ status: "queued" });
    expect(isRun(queued)).toBe(true);
    expect(queued.startedAt).toBeNull();
    expect(queued.completedAt).toBeNull();

    const explicitNull = makeRun({ status: "failed", startedAt: null, completedAt: null });
    expect(isRun(explicitNull)).toBe(true);
    expect(explicitNull.startedAt).toBeNull();
    expect(explicitNull.completedAt).toBeNull();

    const explicitUndefined = makeRun({
      status: undefined,
      startedAt: undefined,
      completedAt: undefined,
    });
    expect(isRun(explicitUndefined)).toBe(true);
    expect(explicitUndefined.status).toBe("completed");
    expect(explicitUndefined.startedAt).not.toBeNull();
    expect(explicitUndefined.completedAt).not.toBeNull();
  });

  test("makeThreadProjection populates all 18 fields and merges nested thread/lineage overrides", () => {
    const isProjection = Schema.is(OrchestrationV2ThreadProjection);

    const base = makeThreadProjection();
    expect(isProjection(base)).toBe(true);
    expect(base.thread.lineage.rootThreadId).toBe(base.thread.id);
    expect(base.thread.creationSource).toBe("web");
    expect(base.runs).toEqual([]);
    expect(base.attempts).toEqual([]);
    expect(base.nodes).toEqual([]);
    expect(base.subagents).toEqual([]);
    expect(base.providerSessions).toEqual([]);
    expect(base.providerThreads).toEqual([]);
    expect(base.providerTurns).toEqual([]);
    expect(base.runtimeRequests).toEqual([]);
    expect(base.messages).toEqual([]);
    expect(base.plans).toEqual([]);
    expect(base.turnItems).toEqual([]);
    expect(base.checkpointScopes).toEqual([]);
    expect(base.checkpoints).toEqual([]);
    expect(base.contextHandoffs).toEqual([]);
    expect(base.contextTransfers).toEqual([]);
    expect(base.visibleTurnItems).toEqual([]);
    expect(base.updatedAt).toBe(base.thread.updatedAt);

    const parentId = ThreadId.make("parent-1");
    const childId = ThreadId.make("child-1");
    const grandParentId = ThreadId.make("grandparent-1");
    const run = makeRun({ id: RunId.make("run-child"), threadId: childId, status: "running" });

    // Partial child lineage without rootThreadId defaults rootThreadId to parentThreadId
    const custom = makeThreadProjection({
      thread: {
        id: childId,
        title: "Subagent worker",
        creationSource: "provider",
        providerInstanceId: ProviderInstanceId.make("codex"),
        lineage: {
          parentThreadId: parentId,
          relationshipToParent: "subagent",
        },
      },
      runs: [run],
    });
    expect(isProjection(custom)).toBe(true);
    expect(custom.thread.id).toBe(childId);
    expect(custom.thread.title).toBe("Subagent worker");
    expect(custom.thread.creationSource).toBe("provider");
    expect(custom.thread.providerInstanceId).toBe(ProviderInstanceId.make("codex"));
    expect(custom.thread.modelSelection.instanceId).toBe(ProviderInstanceId.make("codex"));
    expect(custom.thread.lineage).toEqual({
      parentThreadId: parentId,
      relationshipToParent: "subagent",
      rootThreadId: parentId,
    });
    expect(custom.runs).toEqual([run]);

    // Deeper tree honors explicit rootThreadId
    const deepChild = makeThreadProjection({
      thread: {
        id: childId,
        lineage: {
          parentThreadId: parentId,
          relationshipToParent: "subagent",
          rootThreadId: grandParentId,
        },
      },
    });
    expect(isProjection(deepChild)).toBe(true);
    expect(deepChild.thread.lineage.rootThreadId).toBe(grandParentId);

    // Explicit undefined overrides do not clobber required defaults
    const explicitUndefined = makeThreadProjection({
      thread: {
        id: undefined,
        lineage: {
          rootThreadId: undefined,
        },
      },
      updatedAt: undefined,
    });
    expect(isProjection(explicitUndefined)).toBe(true);
    expect(explicitUndefined.thread.id).toBe(ThreadId.make("thread-1"));
    expect(explicitUndefined.thread.lineage.rootThreadId).toBe(ThreadId.make("thread-1"));
    expect(explicitUndefined.updatedAt).toBe(explicitUndefined.thread.updatedAt);
  });
});
