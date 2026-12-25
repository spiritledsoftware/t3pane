import { describe, expect, test } from "bun:test";
import type { ProviderWorkspaceSnapshotRefreshState } from "@t3tools/client-runtime/providerSkills";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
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
import { startLiveTuiSurface } from "./helpers/liveTuiHarness.ts";
import {
  createStubRuntime,
  makeProjectShell,
  makeRuntimeCommand,
  makeServerConfig,
  makeServerProvider,
  makeShellSnapshot,
  makeThreadShell,
} from "./helpers/mockRuntime.ts";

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
    const p1 = makeServerProvider({
      instanceId: ProviderInstanceId.make("codex"),
      displayName: "Codex",
    });
    const p2 = makeServerProvider({
      instanceId: ProviderInstanceId.make("antigravity"),
      displayName: "Antigravity",
    });
    const cfg = makeServerConfig({ providers: [p1, p2] });

    expect(resolveActiveComposerProvider(cfg, "antigravity", "codex")?.instanceId).toBe(
      p2.instanceId,
    );
    expect(resolveActiveComposerProvider(cfg, null, "antigravity")?.instanceId).toBe(p2.instanceId);
    expect(resolveActiveComposerProvider(cfg, null, null)?.instanceId).toBe(p1.instanceId);
  });

  test("filters, deduplicates, prefers cwd workspaceSnapshots, handles uppercase queries, and avoids spurious description subsequence matches", () => {
    const cwd = "/workspace/demo-repo";
    const provider = makeServerProvider({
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
  const envId = EnvironmentId.make("env-local");
  const projectId = ProjectId.make("proj-1");
  const threadId = ThreadId.make("thread-1");
  const cwd = "/workspace/demo-repo";
  const instanceId = options.provider.instanceId;

  const makeConfig = (provider: ServerProvider) =>
    makeServerConfig({
      environment: { environmentId: envId, label: "Local", serverVersion: "1.0.0" },
      providers: [provider],
    });

  const initialConfig = makeConfig(options.provider);
  const shellSnapshot = makeShellSnapshot({
    projects: [
      makeProjectShell({
        id: projectId,
        title: "demo-repo",
        workspaceRoot: cwd,
      }),
    ],
    threads: [
      makeThreadShell({
        id: threadId,
        projectId,
        title: "Fix skill picker",
        status: "idle",
        runtimeMode: "full-access",
        interactionMode: "default",
        providerInstanceId: instanceId,
        modelSelection: {
          instanceId,
          model: "gemini-4-neon",
        },
        worktreePath: cwd,
      }),
    ],
  });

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

  const runtime = createStubRuntime({
    environments: [
      {
        environmentId: envId,
        label: "Local",
        snapshot: shellSnapshot,
        serverConfig: initialConfig,
      },
    ],
    providerWorkspaceSnapshotRefresh: (target) => {
      refreshTargets.push(target);
      return refreshStateAtom;
    },
    threadCommands: {
      startTurn: makeRuntimeCommand("test:startTurn", (args) => {
        startTurnCalls.push(args);
      }),
    },
  });

  const h = await startLiveTuiSurface({
    runtime,
    configureAppState: (appState) => {
      appState.selectThread(envId, threadId, false);
    },
    surfaceId: "main",
    cols: 120,
    rows: 36,
  });

  return {
    envId,
    threadId,
    cwd,
    instanceId,
    appState: h.appState,
    refreshTargets,
    startTurnCalls,
    sendInput: h.sendKeys,
    clearOutput: h.clearOutput,
    getPlainOutput: h.getScreen,
    waitFor: (predicate: () => boolean, timeoutMs = 1500) => h.waitFor(predicate, { timeoutMs }),
    waitForText: (needle: string, timeoutMs = 1500) => h.waitForText(needle, { timeoutMs }),
    updateProvider(
      nextProvider: ServerProvider,
      nextRefreshState?: ProviderWorkspaceSnapshotRefreshState,
    ) {
      runtime.stub.setServerConfig(envId, makeConfig(nextProvider));
      if (nextRefreshState) {
        runtime.registry.set(refreshStateAtom, nextRefreshState);
      }
    },
    cleanup: h.cleanup,
  };
}

describe("TUI composer $ skill picker (live OpenTUI)", () => {
  const defaultWorkspaceProvider = () =>
    makeServerProvider({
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
      await h.waitForText("Fix skill picker", 2500);

      // Type `$` -> opens skill picker showing workspace skills only (excluding disabled/agent-only)
      h.clearOutput();
      h.sendInput("$");
      await h.waitForText("$code-review");
      expect(h.getPlainOutput()).toContain("$diagnosing-bugs");
      expect(h.getPlainOutput()).not.toContain("disabled-skill");
      expect(h.getPlainOutput()).not.toContain("agent-only-skill");
      expect(h.refreshTargets.some((t) => t.instanceId === h.instanceId && t.cwd === h.cwd)).toBe(
        true,
      );

      // Narrow with mixed-case `Diag` and press Enter -> inserts `$diagnosing-bugs ` without submitting
      h.clearOutput();
      h.sendInput("Diag");
      await h.waitForText("$diagnosing-bugs");

      h.sendInput("\r");
      await h.waitFor(() => h.appState.getDraftText(h.threadId) === "$diagnosing-bugs ");
      expect(h.appState.getDraftText(h.threadId)).toBe("$diagnosing-bugs ");
      expect(h.startTurnCalls.length).toBe(0);

      // Continue typing after insertion
      h.sendInput("check auth");
      await h.waitFor(() => h.appState.getDraftText(h.threadId) === "$diagnosing-bugs check auth");
      expect(h.appState.getDraftText(h.threadId)).toBe("$diagnosing-bugs check auth");
    } finally {
      await h.cleanup();
    }
  });

  test("Ctrl+N / Ctrl+P navigate picker instead of firing global chat.new / filePicker.toggle, and Esc keeps $HOME dismissed", async () => {
    const h = await createLiveThreadHarness({ provider: defaultWorkspaceProvider() });
    try {
      await h.waitForText("Fix skill picker", 2500);

      // Mid-sentence `$` -> Ctrl+N (0x0e) selects `$diagnosing-bugs` without starting a new thread
      h.clearOutput();
      h.sendInput("please run $");
      await h.waitForText("$code-review");

      h.sendInput(Buffer.from([0x0e])); // Ctrl+N -> index 1 ($diagnosing-bugs)
      h.sendInput(Buffer.from([0x10])); // Ctrl+P -> back to index 0 ($code-review), no file picker
      h.sendInput(Buffer.from([0x0e])); // Ctrl+N -> index 1 ($diagnosing-bugs)
      h.clearOutput();
      h.sendInput("\t");
      await h.waitFor(() => h.appState.getDraftText(h.threadId) === "please run $diagnosing-bugs ");
      await h.waitForText("diagnosing-bugs");
      expect(h.appState.activeThread()?.threadId).toBe(h.threadId);
      expect(h.appState.overlay().kind).toBe("none");
      expect(h.appState.getDraftText(h.threadId)).toBe("please run $diagnosing-bugs ");

      // Type `$`, dismiss with Esc (stays in INSERT), then type `HOME` -> picker stays dismissed
      h.clearOutput();
      h.sendInput("$");
      await h.waitForText("$code-review");

      h.clearOutput();
      h.sendInput(Buffer.from([0x1b]));
      await h.waitFor(() => h.getPlainOutput().length > 0);
      expect(h.appState.threadMode()).toBe("insert");

      h.clearOutput();
      h.sendInput("HOME");
      await h.waitFor(
        () => h.appState.getDraftText(h.threadId) === "please run $diagnosing-bugs $HOME",
      );
      expect(h.appState.getDraftText(h.threadId)).toBe("please run $diagnosing-bugs $HOME");
      expect(h.getPlainOutput()).not.toContain("No skills matching");

      // Second Esc exits INSERT mode into NORMAL mode
      h.sendInput(Buffer.from([0x1b]));
      await h.waitFor(() => h.appState.threadMode() === "normal");
      expect(h.appState.threadMode()).toBe("normal");
    } finally {
      await h.cleanup();
    }
  });

  test("preserves single-Enter /clear execution and Escape dismissal on uppercase /Mod", async () => {
    const h = await createLiveThreadHarness({ provider: defaultWorkspaceProvider() });
    try {
      await h.waitForText("Fix skill picker", 2500);

      // Uppercase `/Mod` + Esc must dismiss cleanly (not trap in INSERT mode)
      h.clearOutput();
      h.sendInput("/Mod");
      await h.waitForText("/model");

      h.clearOutput();
      h.sendInput(Buffer.from([0x1b])); // dismiss popover (stays in INSERT)
      await h.waitFor(() => h.getPlainOutput().length > 0);
      expect(h.appState.threadMode()).toBe("insert");

      h.sendInput(Buffer.from([0x1b])); // exit INSERT -> NORMAL
      await h.waitFor(() => h.appState.threadMode() === "normal");
      expect(h.appState.threadMode()).toBe("normal");

      // Re-enter INSERT, clear draft, type `/clear` + Enter -> executes immediately (starts fresh draft)
      h.sendInput("i");
      await h.waitFor(() => h.appState.threadMode() === "insert");
      h.sendInput(Buffer.from([0x7f, 0x7f, 0x7f, 0x7f])); // backspace 4 chars
      await h.waitFor(() => h.appState.getDraftText(h.threadId) === "");
      h.sendInput("/clear\r");
      await h.waitFor(
        () => h.appState.activeDraft() !== null && h.appState.activeThread() === null,
      );
      expect(h.appState.activeDraft()).not.toBeNull();
      expect(h.appState.activeThread()).toBeNull();
    } finally {
      await h.cleanup();
    }
  });

  test("preserves multi-step Up/Down prompt history recall even when entries end with $skill", async () => {
    const h = await createLiveThreadHarness({ provider: defaultWorkspaceProvider() });
    try {
      await h.waitForText("Fix skill picker", 2500);

      h.appState.pushPromptHistory("first prompt");
      h.appState.pushPromptHistory("run $code-review");

      // Up #1 -> recalls most recent entry (`run $code-review`) without opening skill picker
      h.sendInput("\x1b[A");
      await h.waitFor(() => h.appState.getDraftText(h.threadId) === "run $code-review");
      expect(h.appState.getDraftText(h.threadId)).toBe("run $code-review");

      // Up #2 -> steps back to `first prompt` (proves historyCursor was not wiped by onContentChange)
      h.sendInput("\x1b[A");
      await h.waitFor(() => h.appState.getDraftText(h.threadId) === "first prompt");
      expect(h.appState.getDraftText(h.threadId)).toBe("first prompt");

      // Down #1 -> steps forward to `run $code-review`, Down #2 -> restores empty draft
      h.sendInput("\x1b[B");
      await h.waitFor(() => h.appState.getDraftText(h.threadId) === "run $code-review");
      expect(h.appState.getDraftText(h.threadId)).toBe("run $code-review");

      h.sendInput("\x1b[B");
      await h.waitFor(() => h.appState.getDraftText(h.threadId) === "");
      expect(h.appState.getDraftText(h.threadId)).toBe("");
    } finally {
      await h.cleanup();
    }
  });

  test("shows scanning state while workspace skills load on demand, then reactively populates skills", async () => {
    const emptyProvider = makeServerProvider({ skills: [] });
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
      await h.waitForText("Fix skill picker", 2500);

      h.clearOutput();
      h.sendInput("$");
      await h.waitForText("Scanning skills…");

      // Simulate on-demand refreshProviders completing with discovered workspace skills
      h.clearOutput();
      h.updateProvider(defaultWorkspaceProvider(), {
        requestedAt: null,
        retryNotBefore: null,
        failedAttempts: 0,
        hadSnapshot: true,
        snapshotPending: false,
      });
      await h.waitForText("$code-review");
      expect(h.getPlainOutput()).toContain("$diagnosing-bugs");
    } finally {
      await h.cleanup();
    }
  });
});
