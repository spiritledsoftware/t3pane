import { describe, expect, test } from "bun:test";
import type { ServerProvider } from "@t3tools/contracts";
import { buildEditorArgv, resolveEditorCommand } from "../src/runtime/editor.ts";
import {
  buildOsc52Clipboard,
  buildOsc8Hyperlink,
  buildOscNotification,
  buildOscTitle,
  formatSurfacePaneTitle,
} from "../src/runtime/osc.ts";
import { getLeaderBindings, resolveLeaderChord } from "../src/state/leader.ts";
import {
  buildModelPreviewInfo,
  shouldUseSplitPicker,
  sliceFilePreview,
} from "../src/ui/overlays/telescopePreview.ts";
import {
  computeComposerLines,
  extractBlockFileRef,
  extractBlockYankText,
  findNextBlockIndex,
  groupTimelineItems,
  summarizeWorkGroupDigest,
  summarizeWorkItem,
  type ProjectedVisibleItem,
} from "../src/ui/thread/timeline.ts";
import { UNICODE_ICONS } from "../src/ui/theme/icons.ts";

describe("which-key leader router", () => {
  test("resolves all g go-to surface chords and gg scroll-top", () => {
    expect(resolveLeaderChord("g", "d")?.command).toBe("diff.toggle");
    expect(resolveLeaderChord("g", "f")?.command).toBe("files.toggle");
    expect(resolveLeaderChord("g", "p")?.command).toBe("pullRequests.open");
    expect(resolveLeaderChord("g", "i")?.command).toBe("issues.open");
    expect(resolveLeaderChord("g", "t")?.command).toBe("terminal.toggle");
    expect(resolveLeaderChord("g", "u")?.command).toBe("usage.open");
    expect(resolveLeaderChord("g", "w")?.command).toBe("workflows.open");
    expect(resolveLeaderChord("g", "c")?.command).toBe("connections.open");
    expect(resolveLeaderChord("g", "s")?.command).toBe("settings.open");
    expect(resolveLeaderChord("g", "m")?.command).toBe("preview.toggle");
    expect(resolveLeaderChord("g", "g")?.special).toBe("scroll-top");
    expect(resolveLeaderChord("g", "q")).toBeNull();
  });

  test("resolves all Space workspace & Telescope picker chords", () => {
    expect(resolveLeaderChord("space", "m")?.command).toBe("modelPicker.toggle");
    expect(resolveLeaderChord("space", "e")?.command).toBe("composer.effort");
    expect(resolveLeaderChord("space", "x")?.command).toBe("composer.workspace");
    expect(resolveLeaderChord("space", "b")?.command).toBe("composer.branch");
    expect(resolveLeaderChord("space", "p")?.command).toBe("commandPalette.toggle");
    expect(resolveLeaderChord("space", "n")?.command).toBe("chat.new");
    expect(resolveLeaderChord("space", "z")?.command).toBe("zenMode.toggle");
    expect(resolveLeaderChord("space", "t")?.overlay).toBe("thread-switcher");
    expect(resolveLeaderChord("space", "f")?.overlay).toBe("file-picker");
    expect(resolveLeaderChord("space", "/")?.overlay).toBe("content-search");
    expect(resolveLeaderChord("space", "r")?.overlay).toBe("pr-picker");
    expect(resolveLeaderChord("space", "?")?.overlay).toBe("keymap-cheatsheet");
    expect(getLeaderBindings("space").length).toBeGreaterThanOrEqual(10);
    expect(getLeaderBindings("g").length).toBeGreaterThanOrEqual(10);
  });
});

describe("transcript timeline, block navigation, & auto-grow composer", () => {
  const mkItem = (item: Record<string, unknown>): ProjectedVisibleItem =>
    ({ item }) as unknown as ProjectedVisibleItem;

  test("groups consecutive work items and steps turns / work-groups with [[ ]], [t ]t", () => {
    const items = [
      mkItem({ id: "u1", type: "user_message", text: "Fix auth", status: "completed" }),
      mkItem({ id: "r1", type: "reasoning", text: "Thinking...", status: "completed" }),
      mkItem({ id: "c1", type: "command_execution", input: "bun test", output: "ok\n", status: "completed" }),
      mkItem({ id: "f1", type: "file_change", fileName: "src/auth.ts", additions: 5, deletions: 2, status: "completed" }),
      mkItem({
        id: "a1",
        type: "assistant_message",
        text: "Updated `src/auth.ts:42`:\n```ts\nexport const ok = true;\n```",
        status: "completed",
      }),
      mkItem({ id: "c2", type: "command_execution", input: "bun run typecheck", status: "completed" }),
      mkItem({ id: "a2", type: "assistant_message", text: "All green.", status: "completed" }),
    ];

    const blocks = groupTimelineItems(items);
    expect(blocks.map((b) => b.kind)).toEqual(["item", "work-group", "item", "work-group", "item"]);

    // Turn jumps `]]` / `[[`
    expect(findNextBlockIndex(blocks, 0, 1, "turn")).toBe(2);
    expect(findNextBlockIndex(blocks, 2, 1, "turn")).toBe(4);
    expect(findNextBlockIndex(blocks, 4, -1, "turn")).toBe(2);

    // Work-group jumps `]t` / `[t`
    expect(findNextBlockIndex(blocks, 0, 1, "work-group")).toBe(1);
    expect(findNextBlockIndex(blocks, 1, 1, "work-group")).toBe(3);
    expect(findNextBlockIndex(blocks, 4, -1, "work-group")).toBe(3);

    // Work-group digest & 1-line tool summaries
    const wg = blocks[1]!;
    expect(wg.kind).toBe("work-group");
    if (wg.kind === "work-group") {
      expect(summarizeWorkGroupDigest(wg.items)).toBe("1 edit · 1 cmd");
      const cmdSummary = summarizeWorkItem(wg.items[1]!.item, UNICODE_ICONS);
      expect(cmdSummary.title).toContain("bun test");
      const editSummary = summarizeWorkItem(wg.items[2]!.item, UNICODE_ICONS);
      expect(editSummary.title).toContain("Edit src/auth.ts (+5 -2)");
    }

    // Yank prefers fenced code block from assistant message
    const yanked = extractBlockYankText(blocks[2]!);
    expect(yanked).toEqual({ label: "Yanked code block", text: "export const ok = true;" });

    // Extract file:line for `gf`
    expect(extractBlockFileRef(blocks[2]!)).toEqual({ path: "src/auth.ts", line: 42 });
    expect(extractBlockFileRef(blocks[1]!)).toEqual({ path: "src/auth.ts" });
  });

  test("computes dynamic 1–8 line composer height with wrapping and newlines", () => {
    expect(computeComposerLines("", 60)).toBe(1);
    expect(computeComposerLines("short prompt", 60)).toBe(1);
    expect(computeComposerLines("line1\nline2\nline3", 60)).toBe(3);
    expect(computeComposerLines("a".repeat(125), 40)).toBe(4);
    expect(computeComposerLines("x\n".repeat(20), 60, 8)).toBe(8);
  });
});

describe("Telescope preview & split breakpoint helpers", () => {
  test("switches split picker cleanly at 90 columns", () => {
    expect(shouldUseSplitPicker(80)).toBe(false);
    expect(shouldUseSplitPicker(89)).toBe(false);
    expect(shouldUseSplitPicker(90)).toBe(true);
    expect(shouldUseSplitPicker(140)).toBe(true);
  });

  test("slices file contents centered around a match line", () => {
    const lines = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`);
    const slice = sliceFilePreview(lines.join("\n"), 50, 20);
    expect(slice.totalLines).toBe(100);
    expect(slice.startLine).toBe(40);
    expect(slice.endLine).toBe(59);
    expect(slice.focusLine).toBe(50);
    expect(slice.code).toContain("line 50");
  });

  test("builds structured model preview metadata", () => {
    const provider = {
      instanceId: "antigravity",
      driver: "antigravity",
      displayName: "Antigravity",
      enabled: true,
      status: "ready",
      models: [
        {
          slug: "gemini-4-neon",
          name: "Gemini Neon",
          contextWindow: 1_000_000,
          capabilities: {
            streaming: true,
            tools: true,
            reasoningEffortLevels: ["low", "medium", "high", "xhigh"],
          },
        },
      ],
    } as unknown as ServerProvider;

    const info = buildModelPreviewInfo(provider, provider.models[0]!);
    expect(info.title).toBe("Gemini Neon");
    expect(info.providerLabel).toBe("Antigravity");
    expect(info.contextWindow).toBe("1.0M tokens");
    expect(info.effortLevels).toEqual(["low", "medium", "high", "xhigh"]);
    expect(info.capabilities).toContain("streaming");
  });
});

describe("native OSC terminal protocols & $EDITOR helpers", () => {
  test("builds valid OSC 52, OSC 8, OSC 2, and OSC 9/777 sequences", () => {
    expect(buildOsc52Clipboard("hello")).toBe(`\x1b]52;c;${Buffer.from("hello").toString("base64")}\x07`);
    expect(buildOsc8Hyperlink("https://github.com/org/repo/pull/1", "PR #1")).toBe(
      "\x1b]8;;https://github.com/org/repo/pull/1\x1b\\PR #1\x1b]8;;\x1b\\",
    );
    expect(buildOscTitle("Fix\x07\x1b auth")).toBe("\x1b]2;Fix auth\x07");
    expect(buildOscNotification("Done", { title: "t3pane" })).toBe("\x1b]9;t3pane: Done\x07");
    expect(buildOscNotification("Done", { title: "t3pane", useOsc777: true })).toBe(
      "\x1b]777;notify;t3pane;Done\x07",
    );
  });

  test("formats dynamic surface pane titles for running, approval, done, and idle", () => {
    expect(
      formatSurfacePaneTitle({
        running: true,
        approvalNeeded: false,
        spinner: "⠙",
        threadTitle: "Fix auth",
      }),
    ).toBe("⠙ Fix auth — t3pane");
    expect(
      formatSurfacePaneTitle({
        running: true,
        approvalNeeded: true,
        threadTitle: "Fix auth",
      }),
    ).toBe("? Approval needed — Fix auth · t3pane");
    expect(
      formatSurfacePaneTitle({
        running: false,
        approvalNeeded: false,
        doneUnread: true,
        threadTitle: "Fix auth",
      }),
    ).toBe("✓ Fix auth — t3pane");
  });

  test("resolves $VISUAL/$EDITOR and builds editor-specific file:line argv", () => {
    expect(resolveEditorCommand({ VISUAL: "nvim -u NONE", EDITOR: "vi" })).toEqual({
      cmd: "nvim",
      args: ["-u", "NONE"],
    });
    expect(resolveEditorCommand({})).toEqual({ cmd: "vi", args: [] });

    expect(buildEditorArgv({ cmd: "nvim", args: [] }, "/tmp/a.ts", 42)).toEqual([
      "nvim",
      "+42",
      "/tmp/a.ts",
    ]);
    expect(buildEditorArgv({ cmd: "hx", args: [] }, "/tmp/a.ts", 42)).toEqual([
      "hx",
      "/tmp/a.ts:42",
    ]);
    expect(buildEditorArgv({ cmd: "code", args: ["--wait"] }, "/tmp/a.ts", 42)).toEqual([
      "code",
      "--wait",
      "-g",
      "/tmp/a.ts:42",
    ]);
  });
});
