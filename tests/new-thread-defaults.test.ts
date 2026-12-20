import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ShellSnapshot,
  type ServerConfig,
  type ServerProvider,
  type VcsRef,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import { FrameDecoder, FrameType, encodeFrame, encodeJsonFrame } from "../src/attach/protocol.ts";
import { startDaemonServer } from "../src/daemon/server.ts";
import { NoneMuxProvider } from "../src/mux/providers/none.ts";
import type { T3ClientRuntime } from "../src/runtime/clientRuntime.ts";
import { createAppState } from "../src/state/appState.ts";
import {
  applyReasoningEffortOption,
  buildNewThreadStartTurnBootstrap,
  extractSelectionEffortLabel,
  resolveDefaultNewThreadModelSelection,
  resolveDefaultWorkspaceMode,
  resolveEffectiveModelSelection,
  resolveReasoningOptionDescriptor,
  resolveWorktreeBaseBranch,
  resolveWorktreeStartFromOrigin,
} from "../src/state/newThreadDefaults.ts";
import { mountSurface } from "../src/ui/mountSurface.tsx";
import { resolveActiveComposerProvider } from "../src/ui/thread/composerTriggers.ts";

const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-newthread-test-"));
const prevXdgConfig = process.env.XDG_CONFIG_HOME;
const prevXdgState = process.env.XDG_STATE_HOME;
const prevT3Home = process.env.T3_HOME;

process.env.XDG_CONFIG_HOME = path.join(isolatedRoot, "config");
process.env.XDG_STATE_HOME = path.join(isolatedRoot, "state");
process.env.T3_HOME = path.join(isolatedRoot, "t3home");

afterAll(() => {
  if (prevXdgConfig === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = prevXdgConfig;
  if (prevXdgState === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = prevXdgState;
  if (prevT3Home === undefined) delete process.env.T3_HOME;
  else process.env.T3_HOME = prevT3Home;
  fs.rmSync(isolatedRoot, { recursive: true, force: true });
});

const ENV1 = EnvironmentId.make("env-1");
const PROJ1 = ProjectId.make("proj-1");
const T1 = ThreadId.make("thread-1");
const T2 = ThreadId.make("thread-2");
const CODEX = ProviderInstanceId.make("codex");
const CLAUDE = ProviderInstanceId.make("claudeAgent");
const ANTIGRAVITY = ProviderInstanceId.make("antigravity");

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const stripAnsi = (text: string) =>
  text
    .replace(new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, "g"), "")
    .replace(new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, "g"), "")
    .replace(new RegExp(`${ESC}[P_^][^${ESC}]*${ESC}\\\\`, "g"), "")
    .replace(new RegExp(`${ESC}[@-Z\\\\-_]`, "g"), "");

function makeProvider(
  instanceId: ProviderInstanceId,
  driver: string,
  models: ReadonlyArray<{ slug: string; name: string; isCustom?: boolean; isDefault?: boolean }>,
  overrides: Partial<ServerProvider> = {},
): ServerProvider {
  return {
    instanceId,
    driver: ProviderDriverKind.make(driver),
    displayName: driver,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-20T00:00:00.000Z",
    models: models.map((m) => ({
      slug: m.slug,
      name: m.name,
      isCustom: m.isCustom ?? false,
      ...(m.isDefault !== undefined ? { isDefault: m.isDefault } : {}),
    })),
    slashCommands: [],
    skills: [],
    ...overrides,
  } as unknown as ServerProvider;
}

function makeConfig(
  providers: ReadonlyArray<ServerProvider>,
  settingsPatch: Partial<ServerConfig["settings"]> = {},
): ServerConfig {
  return {
    environment: { environmentId: ENV1, label: "Local", serverVersion: "1.0.0" },
    providers,
    availableEditors: [],
    environmentThemes: [],
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      ...settingsPatch,
    },
  } as unknown as ServerConfig;
}

describe("newThreadDefaults pure helpers", () => {
  test("resolveDefaultNewThreadModelSelection prefers server defaultModelSelection (with options) over first provider", () => {
    const providers = [
      makeProvider(CODEX, "codex", [
        { slug: "gpt-5.4-mini", name: "GPT-5.4 Mini" },
        { slug: "gpt-5.4", name: "GPT-5.4", isDefault: true },
      ]),
      makeProvider(ANTIGRAVITY, "antigravity", [
        { slug: "gemini-4-neon", name: "Gemini Neon", isDefault: true },
      ]),
    ];
    const cfg = makeConfig(providers, {
      defaultModelSelection: {
        instanceId: ANTIGRAVITY,
        model: "gemini-4-neon",
        options: [{ id: "thought_level", value: "high" }],
      },
    });

    const resolved = resolveDefaultNewThreadModelSelection(cfg, null);
    expect(resolved).toEqual({
      instanceId: ANTIGRAVITY,
      model: "gemini-4-neon",
      options: [{ id: "thought_level", value: "high" }],
    });
    expect(extractSelectionEffortLabel(resolved)).toBe("high");
  });

  test("resolveDefaultNewThreadModelSelection honors per-project override over environment default", () => {
    const providers = [
      makeProvider(CODEX, "codex", [{ slug: "gpt-5.4", name: "GPT-5.4" }]),
      makeProvider(CLAUDE, "claudeAgent", [{ slug: "claude-opus-4-6", name: "Claude Opus 4.6" }]),
    ];
    const cfg = makeConfig(providers, {
      defaultModelSelection: { instanceId: CODEX, model: "gpt-5.4" },
      projectSettingsOverrides: {
        [PROJ1]: {
          defaultModelSelection: { instanceId: CLAUDE, model: "claude-opus-4-6" },
        },
      },
    });

    expect(resolveDefaultNewThreadModelSelection(cfg, { id: PROJ1 })).toEqual({
      instanceId: CLAUDE,
      model: "claude-opus-4-6",
    });
  });

  test("resolveDefaultNewThreadModelSelection falls back to provider default model when server default is null or disabled", () => {
    const providers = [
      makeProvider(CODEX, "codex", [
        { slug: "gpt-5.4-mini", name: "GPT-5.4 Mini" },
        { slug: "gpt-5.4", name: "GPT-5.4", isDefault: true },
      ]),
      makeProvider(
        CLAUDE,
        "claudeAgent",
        [{ slug: "claude-opus-4-6", name: "Claude Opus 4.6" }],
        { enabled: false },
      ),
    ];

    const cfgNull = makeConfig(providers, { defaultModelSelection: null });
    expect(resolveDefaultNewThreadModelSelection(cfgNull, null)).toEqual({
      instanceId: CODEX,
      model: "gpt-5.4",
    });

    const cfgDisabled = makeConfig(providers, {
      defaultModelSelection: { instanceId: CLAUDE, model: "claude-opus-4-6" },
    });
    expect(resolveDefaultNewThreadModelSelection(cfgDisabled, null)).toEqual({
      instanceId: CODEX,
      model: "gpt-5.4",
    });
  });

  test("resolveDefaultNewThreadModelSelection swaps to fallbackModelSelection when default usage window is exhausted", () => {
    const now = Date.parse("2026-12-20T12:00:00.000Z");
    const providers = [
      makeProvider(
        ANTIGRAVITY,
        "antigravity",
        [{ slug: "gemini-4-neon", name: "Gemini Neon", isDefault: true }],
        {
          usageLimits: {
            checkedAt: "2026-12-20T11:55:00.000Z",
            windows: [
              {
                id: "gemini-5h",
                kind: "session",
                label: "Gemini 5h",
                usedPercent: 100,
                resetsAt: "2026-12-20T15:00:00.000Z",
              },
            ],
          },
        } as Partial<ServerProvider>,
      ),
      makeProvider(CLAUDE, "claudeAgent", [
        { slug: "claude-opus-4-6", name: "Claude Opus 4.6", isDefault: true },
      ]),
    ];
    const cfg = makeConfig(providers, {
      defaultModelSelection: { instanceId: ANTIGRAVITY, model: "gemini-4-neon" },
      fallbackModelSelection: { instanceId: CLAUDE, model: "claude-opus-4-6" },
    });

    expect(resolveDefaultNewThreadModelSelection(cfg, null, now)).toEqual({
      instanceId: CLAUDE,
      model: "claude-opus-4-6",
    });
  });

  test("resolveDefaultNewThreadModelSelection skips uninstalled/unauthenticated providers and respects project enable overrides", () => {
    const providers = [
      makeProvider(
        CODEX,
        "codex",
        [{ slug: "gpt-5.4", name: "GPT-5.4", isDefault: true }],
        { installed: false, auth: { status: "unauthenticated" } } as Partial<ServerProvider>,
      ),
      makeProvider(
        CLAUDE,
        "claudeAgent",
        [{ slug: "claude-opus-4-6", name: "Claude Opus 4.6", isDefault: true }],
        { enabled: false },
      ),
      makeProvider(ANTIGRAVITY, "antigravity", [
        { slug: "gemini-4-neon", name: "Gemini Neon", isDefault: true },
      ]),
    ];
    const cfg = makeConfig(providers, {
      defaultModelSelection: null,
      projectSettingsOverrides: {
        [PROJ1]: {
          defaultModelSelection: { instanceId: CLAUDE, model: "claude-opus-4-6" },
          providerInstances: {
            [CLAUDE]: { enabled: true },
          },
        },
      },
    });

    // Global fallback skips uninstalled/unauthenticated Codex and disabled Claude -> picks healthy Antigravity
    expect(resolveDefaultNewThreadModelSelection(cfg, null)).toEqual({
      instanceId: ANTIGRAVITY,
      model: "gemini-4-neon",
    });

    // Project override explicitly enables Claude -> honors project default
    expect(resolveDefaultNewThreadModelSelection(cfg, { id: PROJ1 })).toEqual({
      instanceId: CLAUDE,
      model: "claude-opus-4-6",
    });
  });

  test("applyReasoningEffortOption and resolveReasoningOptionDescriptor use model-specific option ids (thought_level / reasoningEffort)", () => {
    const providers = [
      {
        ...makeProvider(ANTIGRAVITY, "antigravity", [
          { slug: "gemini-4-neon", name: "Gemini Neon", isDefault: true },
        ]),
        models: [
          {
            slug: "gemini-4-neon",
            name: "Gemini Neon",
            isCustom: false,
            isDefault: true,
            capabilities: {
              optionDescriptors: [
                {
                  id: "thought_level",
                  label: "Thinking",
                  type: "select",
                  role: "reasoning",
                  options: [
                    { id: "low", label: "Low" },
                    { id: "medium", label: "Medium" },
                    { id: "high", label: "High" },
                    { id: "xhigh", label: "XHigh" },
                  ],
                },
              ],
            },
          },
        ],
      } as unknown as ServerProvider,
    ];
    const cfg = makeConfig(providers, {
      defaultModelSelection: {
        instanceId: ANTIGRAVITY,
        model: "gemini-4-neon",
        options: [
          { id: "thought_level", value: "high" },
          { id: "fastMode", value: true },
        ],
      },
    });

    const desc = resolveReasoningOptionDescriptor(cfg, {
      instanceId: ANTIGRAVITY,
      model: "gemini-4-neon",
    });
    expect(desc?.id).toBe("thought_level");

    const updated = applyReasoningEffortOption(
      cfg.settings.defaultModelSelection!,
      "medium",
      cfg,
    );
    expect(updated.options).toEqual([
      { id: "fastMode", value: true },
      { id: "thought_level", value: "medium" },
    ]);
    expect(extractSelectionEffortLabel(updated, null, cfg)).toBe("medium");
  });

  test("resolveEffectiveModelSelection follows explicit pick -> existing thread -> server default", () => {
    const providers = [
      makeProvider(CODEX, "codex", [{ slug: "gpt-5.4", name: "GPT-5.4" }]),
      makeProvider(CLAUDE, "claudeAgent", [{ slug: "claude-opus-4-6", name: "Claude Opus 4.6" }]),
    ];
    const cfg = makeConfig(providers, {
      defaultModelSelection: {
        instanceId: CLAUDE,
        model: "claude-opus-4-6",
        options: [{ id: "effort", value: "medium" }],
      },
    });

    // New thread (no existing selection, no explicit pick) -> server default
    expect(resolveEffectiveModelSelection({ config: cfg, project: { id: PROJ1 } })).toEqual({
      instanceId: CLAUDE,
      model: "claude-opus-4-6",
      options: [{ id: "effort", value: "medium" }],
    });

    // Existing thread -> existing thread's model
    expect(
      resolveEffectiveModelSelection({
        config: cfg,
        existingSelection: { instanceId: CODEX, model: "gpt-5.4" },
      }),
    ).toEqual({
      instanceId: CODEX,
      model: "gpt-5.4",
    });

    // Explicit pick overrides both
    expect(
      resolveEffectiveModelSelection({
        config: cfg,
        existingSelection: { instanceId: CODEX, model: "gpt-5.4" },
        pickedProvider: CLAUDE,
        pickedModel: "claude-opus-4-6",
        pickedEffort: "high",
      }),
    ).toEqual({
      instanceId: CLAUDE,
      model: "claude-opus-4-6",
      options: [{ id: "effort", value: "high" }],
    });
  });

  test("resolveDefaultWorkspaceMode and resolveWorktreeStartFromOrigin honor server & project settings", () => {
    const cfg = makeConfig([], {
      defaultThreadEnvMode: "worktree",
      newWorktreesStartFromOrigin: false,
      projectSettingsOverrides: {
        [PROJ1]: {
          defaultThreadEnvMode: "local",
          newWorktreesStartFromOrigin: true,
        },
      },
    });

    expect(resolveDefaultWorkspaceMode(cfg, null, "local")).toBe("worktree");
    expect(resolveDefaultWorkspaceMode(cfg, { id: PROJ1 }, "worktree")).toBe("local");
    expect(resolveWorktreeStartFromOrigin(cfg, null)).toBe(false);
    expect(resolveWorktreeStartFromOrigin(cfg, { id: PROJ1 })).toBe(true);
  });

  test("resolveWorktreeBaseBranch prefers explicit branch -> default local -> current local -> HEAD", () => {
    const refs = [
      { name: "origin/main", current: false, isDefault: true, isRemote: true },
      { name: "feature/x", current: true, isDefault: false, isRemote: false },
      { name: "main", current: false, isDefault: true, isRemote: false },
    ] as unknown as ReadonlyArray<VcsRef>;

    expect(resolveWorktreeBaseBranch("release/1", refs)).toBe("release/1");
    expect(resolveWorktreeBaseBranch(null, refs)).toBe("main");
    expect(
      resolveWorktreeBaseBranch(
        null,
        refs.filter((r) => r.name !== "main"),
      ),
    ).toBe("feature/x");
    expect(resolveWorktreeBaseBranch(null, [])).toBe("HEAD");
  });

  test("buildNewThreadStartTurnBootstrap sets prepareWorktree with non-empty baseBranch and runSetupScript for new worktrees", () => {
    const bootstrap = buildNewThreadStartTurnBootstrap({
      projectId: PROJ1,
      projectCwd: "/repo",
      title: "Fix bug",
      modelSelection: { instanceId: CLAUDE, model: "claude-opus-4-6" },
      runtimeMode: "full-access",
      interactionMode: "default",
      workspaceMode: "worktree",
      baseBranch: null,
      explicitWorktreePath: null,
      startFromOrigin: true,
      createdAt: "2026-12-20T00:00:00.000Z",
    });

    expect(bootstrap.createThread?.worktreePath).toBeNull();
    expect(bootstrap.createThread?.branch).toBe("HEAD");
    expect(bootstrap.prepareWorktree).toEqual({
      requireWorktree: true,
      projectCwd: "/repo",
      baseBranch: "HEAD",
      startFromOrigin: true,
    });
    expect(bootstrap.runSetupScript).toBe(true);
  });

  test("buildNewThreadStartTurnBootstrap clears stale worktreePath in local mode and omits prepareWorktree when reusing existing worktree", () => {
    const localBootstrap = buildNewThreadStartTurnBootstrap({
      projectId: PROJ1,
      projectCwd: "/repo",
      title: "Local run",
      modelSelection: { instanceId: CLAUDE, model: "claude-opus-4-6" },
      runtimeMode: "full-access",
      interactionMode: "default",
      workspaceMode: "local",
      baseBranch: "main",
      explicitWorktreePath: "/repo/.worktrees/stale",
      startFromOrigin: true,
      createdAt: "2026-12-20T00:00:00.000Z",
    });
    expect(localBootstrap.createThread?.worktreePath).toBeNull();
    expect(localBootstrap.createThread?.branch).toBeNull();
    expect(localBootstrap.prepareWorktree).toBeUndefined();

    const reuseBootstrap = buildNewThreadStartTurnBootstrap({
      projectId: PROJ1,
      projectCwd: "/repo",
      title: "Reuse wt",
      modelSelection: { instanceId: CLAUDE, model: "claude-opus-4-6" },
      runtimeMode: "full-access",
      interactionMode: "default",
      workspaceMode: "worktree",
      baseBranch: "feat/existing",
      explicitWorktreePath: "/repo/.worktrees/existing",
      startFromOrigin: true,
      createdAt: "2026-12-20T00:00:00.000Z",
    });
    expect(reuseBootstrap.createThread?.worktreePath).toBe("/repo/.worktrees/existing");
    expect(reuseBootstrap.createThread?.branch).toBe("feat/existing");
    expect(reuseBootstrap.prepareWorktree).toBeUndefined();
  });
});

describe("appState draft synchronization & model reset", () => {
  test("toggling workspaceMode updates activeDraft, clears stale worktreePath, and keeps history in sync", () => {
    const app = createAppState();
    app.startNewDraft(ENV1, PROJ1, {
      workspaceMode: "worktree",
      baseBranch: "feat/old",
      worktreePath: "/tmp/old-wt",
    });
    expect(app.activeDraft()?.workspaceMode).toBe("worktree");
    expect(app.activeDraft()?.worktreePath).toBe("/tmp/old-wt");

    app.setWorkspaceMode("local");
    expect(app.activeDraft()?.workspaceMode).toBe("local");
    expect(app.activeDraft()?.worktreePath).toBeNull();

    app.setWorkspaceMode("worktree");
    expect(app.activeDraft()?.workspaceMode).toBe("worktree");
    expect(app.activeDraft()?.worktreePath).toBeNull();

    // Navigate away and back: history must remember the updated draft mode
    app.selectThread(ENV1, T1);
    app.goBack();
    expect(app.activeDraft()?.workspaceMode).toBe("worktree");
    expect(app.activeDraft()?.worktreePath).toBeNull();
  });

  test("changing baseBranch updates activeDraft.baseBranch and history", () => {
    const app = createAppState();
    app.startNewDraft(ENV1, PROJ1, { workspaceMode: "worktree", baseBranch: "main" });
    app.setBaseBranch("release/v2");
    expect(app.activeDraft()?.baseBranch).toBe("release/v2");

    app.selectThread(ENV1, T1);
    app.goBack();
    expect(app.activeDraft()?.baseBranch).toBe("release/v2");
  });

  test("startNewDraft and switching threads clear stale selectedProvider/selectedModel/selectedEffort", () => {
    const app = createAppState();
    app.selectThread(ENV1, T1);
    app.setSelectedProvider("codex");
    app.setSelectedModel("gpt-5.4");
    app.setSelectedEffort("high");

    app.startNewDraft(ENV1, PROJ1);
    expect(app.selectedProvider()).toBeNull();
    expect(app.selectedModel()).toBeNull();
    expect(app.selectedEffort()).toBeNull();

    // Picking on the draft sticks until switching away
    app.setSelectedProvider("claudeAgent");
    app.setSelectedModel("claude-opus-4-6");
    expect(app.selectedModel()).toBe("claude-opus-4-6");

    app.selectThread(ENV1, T2);
    expect(app.selectedProvider()).toBeNull();
    expect(app.selectedModel()).toBeNull();
  });

  test("resolveActiveComposerProvider honors server defaultModelSelection over first provider", () => {
    const providers = [
      makeProvider(CODEX, "codex", [{ slug: "gpt-5.4", name: "GPT-5.4" }]),
      makeProvider(CLAUDE, "claudeAgent", [{ slug: "claude-opus-4-6", name: "Claude Opus 4.6" }]),
    ];
    const cfg = makeConfig(providers, {
      defaultModelSelection: { instanceId: CLAUDE, model: "claude-opus-4-6" },
    });
    expect(resolveActiveComposerProvider(cfg, null, null)?.instanceId).toBe(CLAUDE);
  });
});

describe("live OpenTUI new-thread worktree & server default model flow", () => {
  async function launchLiveNewThreadHarness(settingsPatch: Partial<ServerConfig["settings"]> = {}) {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "t3p-nt-"));
    const cwd = "/workspace/demo-repo";
    const providers = [
      makeProvider(CODEX, "codex", [{ slug: "gpt-5.4", name: "GPT-5.4", isDefault: true }]),
      makeProvider(CLAUDE, "claudeAgent", [
        { slug: "claude-opus-4-6", name: "Claude Opus 4.6", isDefault: true },
      ]),
    ];
    const config = makeConfig(providers, {
      defaultModelSelection: {
        instanceId: CLAUDE,
        model: "claude-opus-4-6",
        options: [{ id: "thought_level", value: "high" }],
      },
      ...settingsPatch,
    });
    const shellSnapshot = {
      projects: [
        {
          id: PROJ1,
          title: "demo-repo",
          workspaceRoot: cwd,
          deletedAt: null,
          scripts: [],
        },
      ],
      threads: [
        {
          id: T1,
          projectId: PROJ1,
          title: "Existing local thread",
          status: "idle",
          runtimeMode: "full-access",
          interactionMode: "default",
          modelSelection: { instanceId: CODEX, model: "gpt-5.4" },
          worktreePath: null,
          deletedAt: null,
          archivedAt: null,
        },
      ],
    } as unknown as OrchestrationV2ShellSnapshot;

    const registry = AtomRegistry.make();
    const startTurnCalls: Array<{ environmentId: EnvironmentId; input: Record<string, unknown> }> = [];
    const runtime = {
      discovered: null,
      hasAuth: false,
      registry,
      atoms: {
        catalog: {
          catalogValueAtom: Atom.make({
            isReady: true,
            entries: new Map([
              [ENV1, { enabled: true, target: { label: "Local" }, status: "connected" }],
            ]),
          }),
        },
        allShellSnapshotsAtom: Atom.make(new Map([[ENV1, shellSnapshot]])),
        allServerConfigsAtom: Atom.make(new Map([[ENV1, config]])),
        server: {
          configValueAtom: () => Atom.make<ServerConfig | null>(config),
          providersValueAtom: () => Atom.make(config.providers),
        },
        shell: { stateValueAtom: () => Atom.make(null) },
        threadDetails: {
          threadAtom: () => Atom.make(null),
          isolatedTimelineVisibleTurnItemsAtom: () => Atom.make([]),
          pendingRequestsAtom: () => Atom.make(null),
          queueWorkflowAtom: () => Atom.make(null),
          checkpointSummariesAtom: () => Atom.make([]),
        },
        threadCommands: {
          startTurn: {
            run: (
              _registry: unknown,
              args: { environmentId: EnvironmentId; input: Record<string, unknown> },
            ) => {
              startTurnCalls.push(args);
              return Effect.succeed({ ok: true });
            },
          },
        },
        vcs: {
          readRefs: {
            run: () =>
              Effect.succeed({
                isRepo: true,
                refs: [
                  { name: "main", current: false, isDefault: true, isRemote: false },
                  { name: "dev", current: true, isDefault: false, isRemote: false },
                ],
              }),
          },
        },
        projects: {},
      },
      notifyWakeup() {},
      async dispose() {
        await registry.dispose();
      },
    } as unknown as T3ClientRuntime;

    const appState = createAppState();
    appState.selectThread(ENV1, T1, false);
    const mux = new NoneMuxProvider();
    const socketPath = path.join(tmpHome, "d.sock");
    let capturedOutput = "";

    const daemon = await startDaemonServer({
      sessionName: `newthread-${process.pid}`,
      socketPath,
      runtime,
      appState,
      mux,
      cliEntryPath: "/unused",
      mountFn: mountSurface,
    });

    const client = net.createConnection(socketPath);
    const decoder = new FrameDecoder();
    client.on("data", (chunk) => {
      for (const frame of decoder.push(chunk)) {
        if (frame.type === FrameType.OUTPUT) {
          capturedOutput += frame.payload.toString("utf8");
        }
      }
    });
    await new Promise<void>((resolve, reject) => {
      client.once("connect", () => {
        client.write(
          encodeJsonFrame(FrameType.HELLO, {
            surfaceId: "main",
            cols: 120,
            rows: 32,
            pid: process.pid,
            env: { TERM: "xterm-256color" },
          }),
        );
        resolve();
      });
      client.once("error", reject);
    });

    const waitFor = async (predicate: () => boolean, timeoutMs = 4000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (predicate()) return;
        await Bun.sleep(25);
      }
      throw new Error(`Timed out waiting for condition. Last output:\n${stripAnsi(capturedOutput).slice(-600)}`);
    };

    const sendKeys = (bytes: string) => {
      client.write(encodeFrame(FrameType.INPUT, Buffer.from(bytes, "utf8")));
    };

    const cleanup = async () => {
      client.destroy();
      await daemon.close();
      await runtime.dispose();
      fs.rmSync(tmpHome, { recursive: true, force: true });
    };

    await waitFor(() => stripAnsi(capturedOutput).includes("Existing local thread"));

    return {
      appState,
      startTurnCalls,
      sendKeys,
      waitFor,
      getScreen: () => stripAnsi(capturedOutput),
      cleanup,
    };
  }

  test("toggling worktree mode on a new draft launches in a new worktree with the server default model", async () => {
    const h = await launchLiveNewThreadHarness({ defaultThreadEnvMode: "local" });
    try {
      // Press Ctrl+N to start a new thread draft (starts in local mode per server default)
      h.sendKeys("\x0e");
      await h.waitFor(() => h.appState.activeDraft() !== null);
      await h.waitFor(() => h.getScreen().includes("claude-opus-4-6"));
      expect(h.appState.activeDraft()?.workspaceMode).toBe("local");

      // Toggle worktree mode via Alt+x (composer.workspace)
      h.sendKeys("\x1bx");
      await h.waitFor(() => h.appState.activeDraft()?.workspaceMode === "worktree");

      // Type prompt and press Enter to submit
      h.sendKeys("build feature in worktree\r");
      await h.waitFor(() => h.startTurnCalls.length === 1);

      const sent = h.startTurnCalls[0]!;
      expect(sent.input.modelSelection).toEqual({
        instanceId: CLAUDE,
        model: "claude-opus-4-6",
        options: [{ id: "thought_level", value: "high" }],
      });
      const bootstrap = sent.input.bootstrap as {
        createThread: Record<string, unknown>;
        prepareWorktree?: Record<string, unknown>;
        runSetupScript?: boolean;
      };
      expect(bootstrap.createThread.worktreePath).toBeNull();
      expect(bootstrap.createThread.branch).toBe("main");
      expect(bootstrap.prepareWorktree).toEqual({
        requireWorktree: true,
        projectCwd: "/workspace/demo-repo",
        baseBranch: "main",
        startFromOrigin: true,
      });
      expect(bootstrap.runSetupScript).toBe(true);
    } finally {
      await h.cleanup();
    }
  });

  test("new draft inherits server defaultThreadEnvMode='worktree' without manual toggle", async () => {
    const h = await launchLiveNewThreadHarness({ defaultThreadEnvMode: "worktree" });
    try {
      h.sendKeys("\x0e");
      await h.waitFor(() => h.appState.activeDraft() !== null);
      expect(h.appState.activeDraft()?.workspaceMode).toBe("worktree");

      h.sendKeys("auto worktree prompt\r");
      await h.waitFor(() => h.startTurnCalls.length === 1);

      const bootstrap = h.startTurnCalls[0]!.input.bootstrap as {
        prepareWorktree?: Record<string, unknown>;
      };
      expect(bootstrap.prepareWorktree).toEqual({
        requireWorktree: true,
        projectCwd: "/workspace/demo-repo",
        baseBranch: "main",
        startFromOrigin: true,
      });
    } finally {
      await h.cleanup();
    }
  });

  test("starting a new draft after picking a base branch on a prior draft does not leak stale baseBranch", async () => {
    const h = await launchLiveNewThreadHarness({ defaultThreadEnvMode: "worktree" });
    try {
      // Open draft 1 and pick a custom branch
      h.sendKeys("\x0e");
      await h.waitFor(() => h.appState.activeDraft() !== null);
      h.appState.setBaseBranch("feat/custom-branch");
      expect(h.appState.activeDraft()?.baseBranch).toBe("feat/custom-branch");

      // Open draft 2 via Ctrl+N: must NOT inherit draft 1's baseBranch
      const draft1Id = h.appState.activeDraft()!.draftId;
      h.sendKeys("\x0e");
      await h.waitFor(() => h.appState.activeDraft()?.draftId !== draft1Id);
      expect(h.appState.activeDraft()?.baseBranch).toBeNull();

      // Navigating back still preserves draft 1's custom branch
      h.appState.goBack();
      expect(h.appState.activeDraft()?.draftId).toBe(draft1Id);
      expect(h.appState.activeDraft()?.baseBranch).toBe("feat/custom-branch");
    } finally {
      await h.cleanup();
    }
  });
});
