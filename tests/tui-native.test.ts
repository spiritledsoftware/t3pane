import { describe, expect, test } from "bun:test";
import type { ServerProvider } from "@t3tools/contracts";
import { buildEditorArgv, resolveEditorCommand } from "../src/runtime/editor.ts";
import {
  PROGRAM_STATUS_APP,
  PROGRAM_STATUS_MAX_MSG_BYTES,
  PROGRAM_STATUS_MAX_SEQUENCE_BYTES,
  PROGRAM_STATUS_MAX_TITLE_BYTES,
  buildOsc52Clipboard,
  buildOsc8Hyperlink,
  buildOscNotification,
  buildOscProgramStatus,
  buildOscProgramStatusClear,
  buildOscTitle,
  isValidProgramStatusId,
  sanitizeOsc7501Text,
} from "../src/runtime/osc.ts";
import {
  buildModelPreviewInfo,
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

  test("builds spec-compliant OSC 7501 Program Status Protocol sequences", () => {
    const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

    expect(
      buildOscProgramStatus({
        state: "blocked",
        kind: "permission",
        app: PROGRAM_STATUS_APP,
        msg: "Approve deploy?",
      }),
    ).toBe(`\x1b]7501;state=blocked:kind=permission:app=t3pane:msg=${b64("Approve deploy?")}\x1b\\`);

    // kind is emitted only for blocked; progress only for working/blocked (clamped 0..100)
    expect(
      buildOscProgramStatus({
        state: "working",
        kind: "permission",
        progress: 42.6,
        id: "local/thread-1",
        title: "US East",
        msg: "Pushing image",
      }),
    ).toBe(
      `\x1b]7501;state=working:progress=43:id=local/thread-1:title=${b64("US East")}:msg=${b64("Pushing image")}\x1b\\`,
    );
    expect(
      buildOscProgramStatus({
        state: "done",
        kind: "question",
        progress: 100,
        app: "t3pane",
      }),
    ).toBe("\x1b]7501;state=done:app=t3pane\x1b\\");

    // clear omits non-id keys
    expect(buildOscProgramStatusClear()).toBe("\x1b]7501;state=clear\x1b\\");
    expect(buildOscProgramStatusClear("local/thread-1")).toBe(
      "\x1b]7501;state=clear:id=local/thread-1\x1b\\",
    );
    expect(
      buildOscProgramStatus({
        state: "clear",
        id: "local/thread-1",
        app: "t3pane",
        msg: "ignored",
      }),
    ).toBe("\x1b]7501;state=clear:id=local/thread-1\x1b\\");

    // Strips C0, DEL, and C1 control chars and collapses whitespace to single line
    const sanitized = sanitizeOsc7501Text("  Line 1\n\tLine\x00\x1b\x7f\u0085\u009b 2\r\n", 100);
    expect(sanitized).toBe("Line 1 Line 2");

    // Enforces UTF-8 byte limits without splitting multi-byte characters
    const longEmoji = "🚀".repeat(80); // 320 UTF-8 bytes
    const clippedTitle = sanitizeOsc7501Text(longEmoji, PROGRAM_STATUS_MAX_TITLE_BYTES);
    expect(Buffer.byteLength(clippedTitle, "utf8")).toBeLessThanOrEqual(
      PROGRAM_STATUS_MAX_TITLE_BYTES,
    );
    expect(clippedTitle).toBe("🚀".repeat(48)); // 48 * 4 = 192 bytes exact

    const oversizedSeq = buildOscProgramStatus({
      state: "working",
      app: "t3pane",
      title: "t".repeat(400),
      msg: "m".repeat(4000),
    });
    expect(Buffer.byteLength(oversizedSeq, "utf8")).toBeLessThanOrEqual(
      PROGRAM_STATUS_MAX_SEQUENCE_BYTES,
    );
    const msgMatch = oversizedSeq.match(/msg=([A-Za-z0-9+/=]+)/);
    expect(msgMatch).not.toBeNull();
    expect(Buffer.from(msgMatch![1]!, "base64").byteLength).toBeLessThanOrEqual(
      PROGRAM_STATUS_MAX_MSG_BYTES,
    );

    // Invalid id returns empty string and never silently falls back to root
    expect(isValidProgramStatusId("local/thread-1")).toBe(true);
    expect(isValidProgramStatusId("bad:id")).toBe(false);
    expect(isValidProgramStatusId("a".repeat(33))).toBe(false);
    expect(isValidProgramStatusId("a/b/c/d/e/f/g/h/i")).toBe(false); // depth 9 > 8
    expect(buildOscProgramStatus({ state: "working", id: "bad:id", app: "t3pane" })).toBe("");
    expect(buildOscProgramStatusClear("bad;id")).toBe("");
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
