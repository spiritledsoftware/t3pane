import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { ProviderWorkspaceSnapshotRefreshState } from "@t3tools/client-runtime/providerSkills";
import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ShellSnapshot,
  type ServerConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import {
  FrameDecoder,
  FrameType,
  encodeFrame,
  encodeJsonFrame,
} from "../src/attach/protocol.ts";
import { startDaemonServer } from "../src/daemon/server.ts";
import { NoneMuxProvider } from "../src/mux/providers/none.ts";
import type { T3ClientRuntime } from "../src/runtime/clientRuntime.ts";
import { createAppState } from "../src/state/appState.ts";
import { mountSurface } from "../src/ui/mountSurface.tsx";
import {
  applyComposerTriggerReplacement,
  computeTriggerDescWidth,
  computeTriggerMaxVisible,
  computeTriggerWindow,
  detectComposerMenuTrigger,
  resolveActiveComposerProvider,
  searchComposerSkills,
  triggerDismissKey,
  wrapTriggerIndex,
} from "../src/ui/thread/composerTriggers.ts";

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const stripAnsi = (text: string) =>
  text
    .replace(new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, "g"), "")
    .replace(new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, "g"), "")
    .replace(new RegExp(`${ESC}[P_^][^${ESC}]*${ESC}\\\\`, "g"), "")
    .replace(new RegExp(`${ESC}[@-Z\\\\-_]`, "g"), "");

function makeProvider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("antigravity"),
    driver: ProviderDriverKind.make("antigravity"),
    displayName: "Antigravity",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-20T00:00:00.000Z",
    models: [
      {
        slug: "gemini-4-neon",
        name: "Gemini Neon",
        capabilities: { streaming: true, tools: true },
      },
    ],
    slashCommands: [],
    skills: [],
    ...overrides,
  } as unknown as ServerProvider;
}

describe("composerTriggers pure helpers", () => {
  test("detects $, @, and / triggers at cursor and excludes currency amounts and colons", () => {
    expect(detectComposerMenuTrigger("$", 1)).toEqual({
      kind: "$",
      query: "",
      rangeStart: 0,
      rangeEnd: 1,
    });
    expect(detectComposerMenuTrigger("please run $rev now", 15)).toEqual({
      kind: "$",
      query: "rev",
      rangeStart: 11,
      rangeEnd: 15,
    });
    expect(detectComposerMenuTrigger("line 1\n$diag", 12)).toEqual({
      kind: "$",
      query: "diag",
      rangeStart: 7,
      rangeEnd: 12,
    });

    // Currency amounts must not trigger the skill picker
    expect(detectComposerMenuTrigger("$5", 2)).toBeNull();
    expect(detectComposerMenuTrigger("$10k", 4)).toBeNull();
    expect(detectComposerMenuTrigger("costs $9.99", 11)).toBeNull();
    expect(detectComposerMenuTrigger("$20/month", 9)).toBeNull();

    // Bare colon must not hijack Vim / prose colons
    expect(detectComposerMenuTrigger(":review", 7)).toBeNull();

    // `@` and `/` triggers continue to work
    expect(detectComposerMenuTrigger("check @src/app.ts", 17)).toEqual({
      kind: "@",
      query: "src/app.ts",
      rangeStart: 6,
      rangeEnd: 17,
    });
    expect(detectComposerMenuTrigger("/mod", 4)).toEqual({
      kind: "/",
      query: "mod",
      rangeStart: 0,
      rangeEnd: 4,
    });
    expect(detectComposerMenuTrigger("run /mod", 8)).toBeNull();
    expect(detectComposerMenuTrigger("/src/a.ts", 9)).toBeNull();
  });

  test("resolves active provider with explicit selection > thread selection > first enabled", () => {
    const p1 = makeProvider({ instanceId: ProviderInstanceId.make("codex"), displayName: "Codex" });
    const p2 = makeProvider({
      instanceId: ProviderInstanceId.make("antigravity"),
      displayName: "Antigravity",
    });
    const cfg = { providers: [p1, p2] } as unknown as ServerConfig;

    expect(resolveActiveComposerProvider(cfg, "antigravity", "codex")?.instanceId).toBe(
      p2.instanceId,
    );
    expect(resolveActiveComposerProvider(cfg, null, "antigravity")?.instanceId).toBe(p2.instanceId);
    expect(resolveActiveComposerProvider(cfg, null, null)?.instanceId).toBe(p1.instanceId);
  });

  test("filters, deduplicates, prefers cwd workspaceSnapshots, handles uppercase queries, and avoids spurious description subsequence matches", () => {
    const cwd = "/workspace/demo-repo";
    const provider = makeProvider({
      skills: [{ name: "fallback-skill", path: "/global/SKILL.md", enabled: true }],
      workspaceSnapshots: [
        {
          cwd,
          checkedAt: "2026-12-20T00:00:00.000Z",
          slashCommands: [],
          skills: [
            { name: "code-review", path: "/dup-disabled/SKILL.md", enabled: false },
            {
              name: "code-review",
              path: "/repo/code-review/SKILL.md",
              enabled: true,
              shortDescription: "Review branch changes along standards and spec",
              description: "Detailed dual-axis review checklist",
            },
            {
              name: "diagnosing-bugs",
              path: "/repo/diagnosing-bugs/SKILL.md",
              enabled: true,
              description: "Diagnosis loop for hard performance bugs and tracing",
            },
            {
              name: "tdd",
              path: "/repo/tdd/SKILL.md",
              enabled: true,
              description: "Test-driven development red-green-refactor workflow",
            },
            {
              name: "agent-only",
              path: "/repo/agent-only/SKILL.md",
              enabled: true,
              userInvocable: false,
            },
          ],
        },
      ],
    });

    const all = searchComposerSkills(provider, cwd, "");
    expect(all.map((s) => s.label)).toEqual(["$code-review", "$diagnosing-bugs", "$tdd"]);

    // Other cwd falls back to global skills
    const fallback = searchComposerSkills(provider, "/other/repo", "");
    expect(fallback.map((s) => s.label)).toEqual(["$fallback-skill"]);

    // Case-insensitive matching works for uppercase queries like `$TDD` and `$Review`
    expect(searchComposerSkills(provider, cwd, "TDD").map((s) => s.label)).toEqual(["$tdd"]);
    const revMatched = searchComposerSkills(provider, cwd, "Review");
    expect(revMatched.map((s) => s.label)).toEqual(["$code-review"]);
    expect(revMatched[0]?.matchIndices).toEqual([6, 7, 8, 9, 10, 11]);

    // Contiguous description substring matches work ("performance" and fallback full description
    // "checklist" even when shortDescription is present), while scattered subsequences like `$path`
    // ("p...a...t...h") do NOT match unrelated descriptions
    expect(searchComposerSkills(provider, cwd, "performance").map((s) => s.label)).toEqual([
      "$diagnosing-bugs",
    ]);
    expect(searchComposerSkills(provider, cwd, "checklist").map((s) => s.label)).toEqual([
      "$code-review",
    ]);
    expect(searchComposerSkills(provider, cwd, "path")).toEqual([]);
  });

  test("replaces full trigger tokens cleanly, keys dismissal without query, and computes responsive bounds", () => {
    expect(applyComposerTriggerReplacement("$rev", 0, 4, "$code-review")).toEqual({
      text: "$code-review ",
      cursor: 13,
    });
    expect(applyComposerTriggerReplacement("run $rev please", 4, 8, "$code-review")).toEqual({
      text: "run $code-review please",
      cursor: 17,
    });
    // Mid-token caret replacement replaces the entire token instead of leaving a tail fragment
    expect(applyComposerTriggerReplacement("run $code-review now", 4, 9, "$code-review")).toEqual({
      text: "run $code-review now",
      cursor: 17,
    });

    // Dismissal key ignores query so typing more characters of `$HOME` stays dismissed
    expect(triggerDismissKey({ kind: "$", rangeStart: 5 })).toBe("$:5");
    expect(wrapTriggerIndex(-1, 3)).toBe(2);

    // Responsive sizing helpers
    expect(computeTriggerMaxVisible(14)).toBe(3);
    expect(computeTriggerMaxVisible(18)).toBe(5);
    expect(computeTriggerMaxVisible(30)).toBe(8);
    expect(computeTriggerDescWidth(44, 30)).toBe(0);
    expect(computeTriggerDescWidth(50, 32)).toBe(0);
    expect(computeTriggerDescWidth(80, 14)).toBe(56);

    expect(computeTriggerWindow(50, 0, 8)).toEqual({ start: 0, end: 8, activeIndex: 0 });
    expect(computeTriggerWindow(50, 25, 8)).toEqual({ start: 21, end: 29, activeIndex: 25 });
    expect(computeTriggerWindow(50, 49, 8)).toEqual({ start: 42, end: 50, activeIndex: 49 });
    expect(computeTriggerWindow(50, -1, 8)).toEqual({ start: 42, end: 50, activeIndex: 49 });
  });
});

interface LiveHarnessOptions {
  readonly provider: ServerProvider;
  readonly initialRefreshState?: ProviderWorkspaceSnapshotRefreshState;
}

async function createLiveThreadHarness(options: LiveHarnessOptions) {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-skill-picker-"));
  const prevT3Home = process.env.T3_HOME;
  process.env.T3_HOME = tmpHome;

  const envId = EnvironmentId.make("env-local");
  const projectId = ProjectId.make("proj-1");
  const threadId = ThreadId.make("thread-1");
  const cwd = "/workspace/demo-repo";
  const instanceId = options.provider.instanceId;

  const makeConfig = (provider: ServerProvider): ServerConfig =>
    ({
      environment: { environmentId: envId, label: "Local", serverVersion: "1.0.0" },
      providers: [provider],
      availableEditors: [],
      environmentThemes: [],
    }) as unknown as ServerConfig;

  const initialConfig = makeConfig(options.provider);
  const shellSnapshot = {
    projects: [
      {
        id: projectId,
        title: "demo-repo",
        workspaceRoot: cwd,
        deletedAt: null,
      },
    ],
    threads: [
      {
        id: threadId,
        projectId,
        title: "Fix skill picker",
        status: "idle",
        runtimeMode: "full-access",
        interactionMode: "default",
        modelSelection: {
          instanceId,
          model: "gemini-4-neon",
        },
        worktreePath: cwd,
        deletedAt: null,
        archivedAt: null,
      },
    ],
  } as unknown as OrchestrationV2ShellSnapshot;

  const registry = AtomRegistry.make();
  const configAtom = Atom.make<ServerConfig | null>(initialConfig);
  const allConfigsAtom = Atom.make(new Map<EnvironmentId, ServerConfig>([[envId, initialConfig]]));
  const allShellsAtom = Atom.make(
    new Map<EnvironmentId, OrchestrationV2ShellSnapshot>([[envId, shellSnapshot]]),
  );
  const refreshStateAtom = Atom.make<ProviderWorkspaceSnapshotRefreshState>(
    options.initialRefreshState ?? {
      requestedAt: null,
      retryNotBefore: null,
      failedAttempts: 0,
      hadSnapshot: true,
      snapshotPending: false,
    },
  );

  const refreshTargets: Array<{ environmentId: string; instanceId: string; cwd: string }> = [];
  const startTurnCalls: Array<unknown> = [];

  const runtime = {
    discovered: null,
    hasAuth: false,
    registry,
    atoms: {
      catalog: {
        catalogValueAtom: Atom.make({
          isReady: true,
          entries: new Map([
            [envId, { enabled: true, target: { label: "Local" }, status: "connected" }],
          ]),
        }),
      },
      allShellSnapshotsAtom: allShellsAtom,
      allServerConfigsAtom: allConfigsAtom,
      server: {
        configValueAtom: () => configAtom,
        providersValueAtom: () => Atom.make(initialConfig.providers),
      },
      providerWorkspaceSnapshotRefresh: (target: {
        environmentId: EnvironmentId;
        instanceId: ProviderInstanceId;
        cwd: string;
      }) => {
        refreshTargets.push(target);
        return refreshStateAtom;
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
        startTurn: Atom.fn(() =>
          Effect.sync(() => {
            startTurnCalls.push(true);
          }),
        ),
      },
    },
    notifyWakeup() {},
    async dispose() {
      await registry.dispose();
    },
  } as unknown as T3ClientRuntime;

  const appState = createAppState();
  appState.selectThread(envId, threadId, false);
  const sockPath = path.join(
    tmpHome,
    `skill-live-${process.pid}-${Math.random().toString(36).slice(2)}.sock`,
  );

  let daemon: Awaited<ReturnType<typeof startDaemonServer>> | null = null;
  let sock: net.Socket | null = null;

  const cleanup = async () => {
    sock?.destroy();
    if (daemon) await daemon.close();
    await runtime.dispose();
    if (prevT3Home === undefined) delete process.env.T3_HOME;
    else process.env.T3_HOME = prevT3Home;
    fs.rmSync(tmpHome, { recursive: true, force: true });
  };

  try {
    daemon = await startDaemonServer({
      sessionName: `skill-live-${process.pid}`,
      socketPath: sockPath,
      runtime,
      appState,
      mux: new NoneMuxProvider(),
      cliEntryPath: "/unused",
      mountFn: mountSurface,
    });

    let out = "";
    sock = net.createConnection(sockPath);
    const decoder = new FrameDecoder();
    await new Promise<void>((resolve, reject) => {
      sock!.on("connect", () => {
        sock!.write(
          encodeJsonFrame(FrameType.HELLO, {
            surfaceId: "main",
            cols: 120,
            rows: 36,
            pid: process.pid,
            env: { TERM: "xterm-256color" },
          }),
        );
        resolve();
      });
      sock!.on("error", reject);
    });
    sock.on("data", (chunk: Buffer) => {
      for (const f of decoder.push(chunk)) {
        if (f.type === FrameType.OUTPUT) out += f.payload.toString("utf8");
      }
    });

    const waitForText = async (needle: string, timeoutMs = 1500) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (stripAnsi(out).includes(needle)) return true;
        await Bun.sleep(20);
      }
      return false;
    };

    return {
      envId,
      threadId,
      cwd,
      instanceId,
      appState,
      refreshTargets,
      startTurnCalls,
      sendInput(data: string | Buffer) {
        sock!.write(
          encodeFrame(FrameType.INPUT, typeof data === "string" ? Buffer.from(data, "utf8") : data),
        );
      },
      clearOutput() {
        out = "";
      },
      getPlainOutput() {
        return stripAnsi(out);
      },
      waitForText,
      updateProvider(
        nextProvider: ServerProvider,
        nextRefreshState?: ProviderWorkspaceSnapshotRefreshState,
      ) {
        const nextConfig = makeConfig(nextProvider);
        registry.set(configAtom, nextConfig);
        registry.set(allConfigsAtom, new Map([[envId, nextConfig]]));
        if (nextRefreshState) {
          registry.set(refreshStateAtom, nextRefreshState);
        }
      },
      cleanup,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

describe("TUI composer $ skill picker (live OpenTUI)", () => {
  const defaultWorkspaceProvider = () =>
    makeProvider({
      skills: [
        {
          name: "global-fallback-skill",
          path: "/global/SKILL.md",
          enabled: true,
          description: "Fallback skill when no workspace snapshot exists",
        },
      ],
      workspaceSnapshots: [
        {
          cwd: "/workspace/demo-repo",
          checkedAt: "2026-12-20T00:00:00.000Z",
          slashCommands: [],
          skills: [
            {
              name: "code-review",
              path: "/workspace/demo-repo/.agents/skills/code-review/SKILL.md",
              enabled: true,
              shortDescription: "Review branch changes along standards and spec",
              scope: "project",
            },
            {
              name: "diagnosing-bugs",
              path: "/workspace/demo-repo/.agents/skills/diagnosing-bugs/SKILL.md",
              enabled: true,
              description: "Diagnosis loop for hard bugs",
              scope: "personal",
            },
            {
              name: "disabled-skill",
              path: "/workspace/demo-repo/.agents/skills/disabled/SKILL.md",
              enabled: false,
              description: "Should not appear",
            },
            {
              name: "agent-only-skill",
              path: "/workspace/demo-repo/.agents/skills/agent-only/SKILL.md",
              enabled: true,
              userInvocable: false,
              description: "Should not appear",
            },
          ],
        },
      ],
    });

  test("typing $ opens provider skill picker, filters case-insensitively, and inserts $skill on Enter without submitting", async () => {
    const h = await createLiveThreadHarness({ provider: defaultWorkspaceProvider() });
    try {
      expect(await h.waitForText("Fix skill picker", 2500)).toBe(true);

      // Type `$` -> opens skill picker showing workspace skills only (excluding disabled/agent-only)
      h.clearOutput();
      h.sendInput("$");
      expect(await h.waitForText("$code-review")).toBe(true);
      expect(h.getPlainOutput()).toContain("$diagnosing-bugs");
      expect(h.getPlainOutput()).not.toContain("disabled-skill");
      expect(h.getPlainOutput()).not.toContain("agent-only-skill");
      expect(h.refreshTargets.some((t) => t.instanceId === h.instanceId && t.cwd === h.cwd)).toBe(
        true,
      );

      // Narrow with mixed-case `Diag` and press Enter -> inserts `$diagnosing-bugs ` without submitting
      h.clearOutput();
      h.sendInput("Diag");
      expect(await h.waitForText("$diagnosing-bugs")).toBe(true);

      h.sendInput("\r");
      await Bun.sleep(100);
      expect(h.appState.getDraftText(h.threadId)).toBe("$diagnosing-bugs ");
      expect(h.startTurnCalls.length).toBe(0);

      // Continue typing after insertion
      h.sendInput("check auth");
      await Bun.sleep(80);
      expect(h.appState.getDraftText(h.threadId)).toBe("$diagnosing-bugs check auth");
    } finally {
      await h.cleanup();
    }
  });

  test("Ctrl+N / Ctrl+P navigate picker instead of firing global chat.new / filePicker.toggle, and Esc keeps $HOME dismissed", async () => {
    const h = await createLiveThreadHarness({ provider: defaultWorkspaceProvider() });
    try {
      expect(await h.waitForText("Fix skill picker", 2500)).toBe(true);

      // Mid-sentence `$` -> Ctrl+N (0x0e) selects `$diagnosing-bugs` without starting a new thread
      h.clearOutput();
      h.sendInput("please run $");
      expect(await h.waitForText("$code-review")).toBe(true);

      h.sendInput(Buffer.from([0x0e])); // Ctrl+N -> index 1 ($diagnosing-bugs)
      await Bun.sleep(40);
      expect(h.appState.activeThread()?.threadId).toBe(h.threadId);
      expect(h.appState.overlay().kind).toBe("none");

      h.sendInput(Buffer.from([0x10])); // Ctrl+P -> back to index 0 ($code-review), no file picker
      await Bun.sleep(40);
      expect(h.appState.overlay().kind).toBe("none");

      h.sendInput(Buffer.from([0x0e])); // Ctrl+N -> index 1 ($diagnosing-bugs)
      await Bun.sleep(40);
      h.sendInput("\t");
      await Bun.sleep(100);
      expect(h.appState.getDraftText(h.threadId)).toBe("please run $diagnosing-bugs ");

      // Type `$`, dismiss with Esc (stays in INSERT), then type `HOME` -> picker stays dismissed
      h.clearOutput();
      h.sendInput("$");
      expect(await h.waitForText("$code-review")).toBe(true);

      h.sendInput(Buffer.from([0x1b]));
      await Bun.sleep(80);
      expect(h.appState.threadMode()).toBe("insert");

      h.clearOutput();
      h.sendInput("HOME");
      await Bun.sleep(80);
      expect(h.appState.getDraftText(h.threadId)).toBe("please run $diagnosing-bugs $HOME");
      expect(h.getPlainOutput()).not.toContain("No skills matching");

      // Second Esc exits INSERT mode into NORMAL mode
      h.sendInput(Buffer.from([0x1b]));
      await Bun.sleep(80);
      expect(h.appState.threadMode()).toBe("normal");
    } finally {
      await h.cleanup();
    }
  });

  test("preserves single-Enter /clear execution and Escape dismissal on uppercase /Mod", async () => {
    const h = await createLiveThreadHarness({ provider: defaultWorkspaceProvider() });
    try {
      expect(await h.waitForText("Fix skill picker", 2500)).toBe(true);

      // Uppercase `/Mod` + Esc must dismiss cleanly (not trap in INSERT mode)
      h.clearOutput();
      h.sendInput("/Mod");
      expect(await h.waitForText("/model")).toBe(true);

      h.sendInput(Buffer.from([0x1b])); // dismiss popover
      await Bun.sleep(60);
      expect(h.appState.threadMode()).toBe("insert");

      h.sendInput(Buffer.from([0x1b])); // exit INSERT -> NORMAL
      await Bun.sleep(60);
      expect(h.appState.threadMode()).toBe("normal");

      // Re-enter INSERT, clear draft, type `/clear` + Enter -> executes immediately (starts fresh draft)
      h.sendInput("i");
      await Bun.sleep(40);
      h.sendInput(Buffer.from([0x7f, 0x7f, 0x7f, 0x7f])); // backspace 4 chars
      await Bun.sleep(40);
      h.sendInput("/clear\r");
      await Bun.sleep(100);
      expect(h.appState.activeDraft()).not.toBeNull();
      expect(h.appState.activeThread()).toBeNull();
    } finally {
      await h.cleanup();
    }
  });

  test("preserves multi-step Up/Down prompt history recall even when entries end with $skill", async () => {
    const h = await createLiveThreadHarness({ provider: defaultWorkspaceProvider() });
    try {
      expect(await h.waitForText("Fix skill picker", 2500)).toBe(true);

      h.appState.pushPromptHistory("first prompt");
      h.appState.pushPromptHistory("run $code-review");

      // Up #1 -> recalls most recent entry (`run $code-review`) without opening skill picker
      h.sendInput("\x1b[A");
      await Bun.sleep(60);
      expect(h.appState.getDraftText(h.threadId)).toBe("run $code-review");

      // Up #2 -> steps back to `first prompt` (proves historyCursor was not wiped by onContentChange)
      h.sendInput("\x1b[A");
      await Bun.sleep(60);
      expect(h.appState.getDraftText(h.threadId)).toBe("first prompt");

      // Down #1 -> steps forward to `run $code-review`, Down #2 -> restores empty draft
      h.sendInput("\x1b[B");
      await Bun.sleep(60);
      expect(h.appState.getDraftText(h.threadId)).toBe("run $code-review");

      h.sendInput("\x1b[B");
      await Bun.sleep(60);
      expect(h.appState.getDraftText(h.threadId)).toBe("");
    } finally {
      await h.cleanup();
    }
  });

  test("shows scanning state while workspace skills load on demand, then reactively populates skills", async () => {
    const emptyProvider = makeProvider({ skills: [] });
    const h = await createLiveThreadHarness({
      provider: emptyProvider,
      initialRefreshState: {
        requestedAt: Date.now(),
        retryNotBefore: null,
        failedAttempts: 0,
        hadSnapshot: false,
        snapshotPending: true,
      },
    });
    try {
      expect(await h.waitForText("Fix skill picker", 2500)).toBe(true);

      h.clearOutput();
      h.sendInput("$");
      expect(await h.waitForText("Scanning skills…")).toBe(true);

      // Simulate on-demand refreshProviders completing with discovered workspace skills
      h.clearOutput();
      h.updateProvider(defaultWorkspaceProvider(), {
        requestedAt: null,
        retryNotBefore: null,
        failedAttempts: 0,
        hadSnapshot: true,
        snapshotPending: false,
      });
      expect(await h.waitForText("$code-review")).toBe(true);
      expect(h.getPlainOutput()).toContain("$diagnosing-bugs");
    } finally {
      await h.cleanup();
    }
  });
});
