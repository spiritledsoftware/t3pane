import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { KeyEvent } from "@opentui/core";
import { STATIC_KEYBINDING_COMMANDS } from "@t3tools/contracts";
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
import {
  getLegacyUserKeybindingsPath,
  getTuiKeybindingsPath,
} from "../src/runtime/paths.ts";
import { createAppState } from "../src/state/appState.ts";
import { mountSurface } from "../src/ui/mountSurface.tsx";
import {
  ensureKeybindingsStarterFile,
  loadTuiKeybindingsFile,
  resetAllKeybindingOverrides,
  resetCommandKeybindingOverrides,
  unbindKeybindingRule,
  upsertUserKeybindingRule,
  watchTuiKeybindings,
} from "../src/runtime/tuiKeybindings.ts";
import {
  DEFAULT_TUI_SETTINGS,
  loadTuiSettings,
  saveTuiSettings,
} from "../src/runtime/tuiSettings.ts";
import {
  COMMAND_METADATA,
  TUI_ONLY_KEYBINDING_COMMANDS,
  isValidTuiKeybindingCommand,
  type TuiKeybindingCommand,
} from "../src/state/keybindingCommands.ts";
import {
  compileKeybindingTable,
  createTuiKeyContext,
  formatKeyEventChord,
  formatLeaderDisplay,
  formatPrefixHeader,
  getActiveContinuations,
  getCheatsheetKeybindingRows,
  getEffectiveKeybindingRows,
  normalizeRecordedSequence,
  parseTuiChord,
  parseTuiKeySequence,
  stepKeySequence,
  validateLeaderKeyChord,
  type RawUserKeybindingRule,
  type TuiKeyContextInput,
} from "../src/state/keybindings.ts";

function fakeKey(partial: Partial<KeyEvent> & { name: string }): KeyEvent {
  const ev = {
    name: partial.name,
    ctrl: partial.ctrl ?? false,
    meta: partial.meta ?? false,
    option: partial.option ?? false,
    shift: partial.shift ?? false,
    super: partial.super ?? false,
    sequence: partial.sequence ?? "",
    defaultPrevented: false,
    preventDefault() {
      ev.defaultPrevented = true;
    },
  };
  return ev as unknown as KeyEvent;
}

function ctx(overrides: Partial<TuiKeyContextInput> = {}, leaderKey = "space") {
  return createTuiKeyContext(
    {
      isMac: true,
      mux: "none",
      singlePane: true,
      ...overrides,
    },
    leaderKey,
  );
}

async function waitForCondition(
  predicate: () => boolean,
  describeState: () => string,
  options: { readonly timeoutMs?: number; readonly intervalMs?: number } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 2000;
  const intervalMs = options.intervalMs ?? 20;
  const deadline = Date.now() + timeoutMs;

  while (!predicate()) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new Error(
        `Timed out after ${timeoutMs}ms waiting for condition (${describeState()})`,
      );
    }
    await Bun.sleep(Math.min(intervalMs, remainingMs));
  }
}

describe("Command ID taxonomy & metadata", () => {
  test("accepts every upstream STATIC_KEYBINDING_COMMANDS entry, script.<id>.run, and TUI-only commands", () => {
    for (const cmd of STATIC_KEYBINDING_COMMANDS) {
      expect(isValidTuiKeybindingCommand(cmd)).toBe(true);
      expect(COMMAND_METADATA[cmd]).toBeDefined();
    }
    for (const cmd of TUI_ONLY_KEYBINDING_COMMANDS) {
      expect(isValidTuiKeybindingCommand(cmd)).toBe(true);
      expect(COMMAND_METADATA[cmd]).toBeDefined();
    }
    expect(isValidTuiKeybindingCommand("script.build-app.run")).toBe(true);
    expect(isValidTuiKeybindingCommand("script.INVALID!.run")).toBe(false);
    expect(isValidTuiKeybindingCommand("totally.fake.command")).toBe(false);
  });
});

describe("Chord parsing, normalization, and Leader Key validation", () => {
  test("parses super, mod, alt/option, shift, return/enter, arrows, and shifted punctuation", () => {
    const superK = parseTuiChord("super+k");
    expect(superK?.metaKey).toBe(true);
    expect(superK?.key).toBe("k");

    const modK = parseTuiChord("mod+k");
    expect(modK?.modKey).toBe(true);

    const enter = parseTuiChord("return");
    expect(enter?.key).toBe("enter");

    const arrow = parseTuiChord("arrowup");
    expect(arrow?.key).toBe("up");

    const q = parseTuiChord("?");
    expect(q?.key).toBe("?");

    expect(formatKeyEventChord(fakeKey({ name: "k", ctrl: true }))).toBe("ctrl+k");
    expect(formatKeyEventChord(fakeKey({ name: "k", super: true }))).toBe("super+k");
    expect(formatKeyEventChord(fakeKey({ name: "m", option: true }))).toBe("alt+m");
    expect(formatKeyEventChord(fakeKey({ name: "p", meta: true, shift: true }))).toBe("alt+shift+p");
    expect(formatKeyEventChord(fakeKey({ name: "f6", shift: true }))).toBe("shift+f6");
    expect(formatKeyEventChord(fakeKey({ name: "q", ctrl: true, shift: true }))).toBe("ctrl+shift+q");
    expect(formatKeyEventChord(fakeKey({ name: "return" }))).toBe("enter");
    expect(formatKeyEventChord(fakeKey({ name: "/", shift: true, sequence: "?" }))).toBe("?");
  });

  test("validates Leader Key as a single Chord (including combos) and rejects escape, multi-chord, and <leader>", () => {
    expect(validateLeaderKeyChord("space")).toBe("space");
    expect(validateLeaderKeyChord(",")).toBe(",");
    expect(validateLeaderKeyChord("ctrl+x")).toBe("ctrl+x");
    expect(validateLeaderKeyChord("alt+space")).toBe("alt+space");
    expect(validateLeaderKeyChord("Ctrl+Space")).toBe("ctrl+space");

    expect(validateLeaderKeyChord("escape")).toBeNull();
    expect(validateLeaderKeyChord("esc")).toBeNull();
    expect(validateLeaderKeyChord("<leader>")).toBeNull();
    expect(validateLeaderKeyChord("space f")).toBeNull();
    expect(validateLeaderKeyChord("")).toBeNull();

    expect(formatLeaderDisplay("space")).toBe("SPC");
    expect(formatLeaderDisplay("ctrl+x")).toBe("Ctrl+X");
    expect(formatLeaderDisplay(",")).toBe(",");
  });

  test("expands <leader> whole-chord tokens, enforces max 4 chords, and rejects composite ctrl+<leader>", () => {
    const expanded = parseTuiKeySequence("<Leader> f", "ctrl+x");
    expect(expanded.ok).toBe(true);
    if (expanded.ok) {
      expect(expanded.chords.length).toBe(2);
      expect(expanded.chords[0]!.ctrlKey).toBe(true);
      expect(expanded.chords[0]!.key).toBe("x");
      expect(expanded.chords[1]!.key).toBe("f");
      expect(expanded.usesLeader).toBe(true);
    }

    const composite = parseTuiKeySequence("ctrl+<leader> f", "space");
    expect(composite.ok).toBe(false);

    const tooLong = parseTuiKeySequence("a b c d e", "space");
    expect(tooLong.ok).toBe(false);

    const fourChords = parseTuiKeySequence("<leader> g d x", "space");
    expect(fourChords.ok).toBe(true);
  });

  test("auto-normalizes multi-chord recorded sequences starting with leaderKey but never single chords", () => {
    expect(normalizeRecordedSequence(["ctrl+x", "f"], "ctrl+x")).toBe("<leader> f");
    expect(normalizeRecordedSequence(["space", "g", "d"], "space")).toBe("<leader> g d");
    expect(normalizeRecordedSequence(["ctrl+x"], "ctrl+x")).toBe("ctrl+x");
    expect(normalizeRecordedSequence(["g", "d"], "space")).toBe("g d");
  });
});

describe("Unified sequence resolution, additive layering, tombstones, & when contexts", () => {
  test("resolves defaults including <leader>, g prefix, ?, shifted punctuation, and terminalFocus guards", () => {
    const { rules } = compileKeybindingTable([], "space");

    // Ctrl+K works in editor, blocked in terminalFocus
    expect(
      stepKeySequence([], fakeKey({ name: "k", ctrl: true }), rules, ctx({ editableFocus: true })).kind,
    ).toBe("command");
    expect(
      stepKeySequence([], fakeKey({ name: "k", ctrl: true }), rules, ctx({ terminalFocus: true, editableFocus: true }))
        .kind,
    ).toBe("none");

    // F6 and Ctrl+Q still work in terminalFocus
    const f6 = stepKeySequence([], fakeKey({ name: "f6" }), rules, ctx({ terminalFocus: true, editableFocus: true }));
    expect(f6).toEqual({ kind: "command", command: "workspace.focusNext" });
    const quit = stepKeySequence([], fakeKey({ name: "q", ctrl: true }), rules, ctx({ terminalFocus: true, editableFocus: true }));
    expect(quit).toEqual({ kind: "command", command: "session.quit" });

    // `?` matches both `{ name: "?" }` and `{ name: "/", shift: true, sequence: "?" }`
    expect(stepKeySequence([], fakeKey({ name: "?", sequence: "?" }), rules, ctx())).toEqual({
      kind: "command",
      command: "keymap.open",
    });
    expect(stepKeySequence([], fakeKey({ name: "/", shift: true, sequence: "?" }), rules, ctx())).toEqual({
      kind: "command",
      command: "keymap.open",
    });

    // Bare leader (`space`) enters prefix in NORMAL, ignored in editableFocus
    const spcNormal = stepKeySequence([], fakeKey({ name: "space", sequence: " " }), rules, ctx());
    expect(spcNormal.kind).toBe("prefix");
    if (spcNormal.kind === "prefix") {
      const spcF = stepKeySequence(spcNormal.pendingChords, fakeKey({ name: "f" }), rules, ctx());
      expect(spcF).toEqual({ kind: "command", command: "filePicker.toggle" });
    }
    expect(
      stepKeySequence([], fakeKey({ name: "space", sequence: " " }), rules, ctx({ editableFocus: true })).kind,
    ).toBe("none");
  });

  test("combo leaderKey (ctrl+x) works inside composer INSERT mode via leaderReady and overrides single-chord defaults", () => {
    // Also test leaderKey = ctrl+b overriding default sidebar.toggle on ctrl+b
    const { rules: ctrlXRules } = compileKeybindingTable([], "ctrl+x");
    const insertCtx = ctx({ editableFocus: true, composerFocus: true, insertMode: true }, "ctrl+x");
    const step1 = stepKeySequence([], fakeKey({ name: "x", ctrl: true }), ctrlXRules, insertCtx);
    expect(step1.kind).toBe("prefix");
    if (step1.kind === "prefix") {
      const step2 = stepKeySequence(step1.pendingChords, fakeKey({ name: "p" }), ctrlXRules, insertCtx);
      expect(step2).toEqual({ kind: "command", command: "commandPalette.toggle" });
    }
    // Still blocked inside active PTY terminalFocus
    const termCtx = ctx({ terminalFocus: true, editableFocus: true }, "ctrl+x");
    expect(stepKeySequence([], fakeKey({ name: "x", ctrl: true }), ctrlXRules, termCtx).kind).toBe("none");

    // Setting leaderKey to ctrl+b wins over default single-chord ctrl+b sidebar.toggle
    const { rules: ctrlBRules } = compileKeybindingTable([], "ctrl+b");
    const bStep = stepKeySequence([], fakeKey({ name: "b", ctrl: true }), ctrlBRules, ctx({}, "ctrl+b"));
    expect(bStep.kind).toBe("prefix");
  });

  test("additive layering keeps sibling default bindings while command: null tombstones keys and whole prefixes", () => {
    const userRules: RawUserKeybindingRule[] = [
      { key: "ctrl+o", command: "commandPalette.toggle" },
      { key: "ctrl+b", command: null, when: "mux.tmux" },
      { key: "<leader> s", command: null },
    ];
    const { rules } = compileKeybindingTable(userRules, "space");

    // Both new ctrl+o AND default ctrl+k work for commandPalette.toggle
    expect(stepKeySequence([], fakeKey({ name: "o", ctrl: true }), rules, ctx())).toEqual({
      kind: "command",
      command: "commandPalette.toggle",
    });
    expect(stepKeySequence([], fakeKey({ name: "k", ctrl: true }), rules, ctx())).toEqual({
      kind: "command",
      command: "commandPalette.toggle",
    });

    // ctrl+b unbound inside mux.tmux, active outside tmux
    expect(stepKeySequence([], fakeKey({ name: "b", ctrl: true }), rules, ctx({ mux: "tmux" })).kind).toBe("none");
    expect(stepKeySequence([], fakeKey({ name: "b", ctrl: true }), rules, ctx({ mux: "rex" }))).toEqual({
      kind: "command",
      command: "sidebar.toggle",
    });

    // mux.tern Context Key activates only under Tern
    const { rules: ternRules } = compileKeybindingTable(
      [{ key: "super+k", command: null, when: "mux.tern" }],
      "space",
    );
    expect(stepKeySequence([], fakeKey({ name: "k", super: true }), ternRules, ctx({ mux: "tern" })).kind).toBe("none");
    expect(stepKeySequence([], fakeKey({ name: "k", super: true }), ternRules, ctx({ mux: "rex" }))).toEqual({
      kind: "command",
      command: "commandPalette.toggle",
    });

    // `<leader> s` is tombstoned and hidden from continuations, while `<leader> f` still works
    const spc = stepKeySequence([], fakeKey({ name: "space" }), rules, ctx());
    expect(spc.kind).toBe("prefix");
    if (spc.kind === "prefix") {
      expect(spc.continuations.some((c) => c.chord === "s")).toBe(false);
      expect(spc.continuations.some((c) => c.chord === "f")).toBe(true);
      expect(stepKeySequence(spc.pendingChords, fakeKey({ name: "s" }), rules, ctx())).toEqual({
        kind: "cancel",
      });
    }

    // Whole-prefix tombstone `{ key: "<leader>", command: null }` suppresses prefix entry entirely
    const { rules: wipedRules } = compileKeybindingTable([{ key: "<leader>", command: null }], "space");
    expect(stepKeySequence([], fakeKey({ name: "space" }), wipedRules, ctx()).kind).toBe("none");
  });

  test("supports 3-4 chord nested sequences, last-rule-wins exact vs prefix, and Esc cancel", () => {
    const userRules: RawUserKeybindingRule[] = [
      { key: "<leader> x a", command: "usage.cost", when: "leaderReady" },
      { key: "<leader> x b", command: "usage.tokens", when: "leaderReady" },
      { key: "g", command: "thread.scrollTop", when: "!editableFocus && !overlayOpen" },
    ];
    const { rules } = compileKeybindingTable(userRules, "space");

    // User binding `"g"` after default `"g d"` wins immediately without prefix state
    expect(stepKeySequence([], fakeKey({ name: "g" }), rules, ctx())).toEqual({
      kind: "command",
      command: "thread.scrollTop",
    });

    // Nested 3-chord sequence shows `+prefix (2)` under `<leader>` -> `x`
    const s1 = stepKeySequence([], fakeKey({ name: "space" }), rules, ctx());
    expect(s1.kind).toBe("prefix");
    if (s1.kind === "prefix") {
      const groupItem = s1.continuations.find((c) => c.chord === "x");
      expect(groupItem?.kind).toBe("group");
      if (groupItem?.kind === "group") {
        expect(groupItem.count).toBe(2);
      }
      const s2 = stepKeySequence(s1.pendingChords, fakeKey({ name: "x" }), rules, ctx());
      expect(s2.kind).toBe("prefix");
      if (s2.kind === "prefix") {
        expect(stepKeySequence(s2.pendingChords, fakeKey({ name: "a" }), rules, ctx())).toEqual({
          kind: "command",
          command: "usage.cost",
        });
        expect(stepKeySequence(s2.pendingChords, fakeKey({ name: "escape" }), rules, ctx())).toEqual({
          kind: "cancel",
        });
      }
    }
  });

  test("skips invalid user rules individually and reports diagnostics while applying valid ones", () => {
    const { rules, diagnostics } = compileKeybindingTable(
      [
        { key: "ctrl+o", command: "commandPalette.toggle" },
        { key: "ctrl+y", command: "not.a.real.command" as never },
        { key: "a b c d e", command: "chat.new" },
        { key: "alt+k", command: "chat.new", when: "((broken" },
      ],
      "space",
    );
    expect(diagnostics.length).toBe(3);
    expect(stepKeySequence([], fakeKey({ name: "o", ctrl: true }), rules, ctx())).toEqual({
      kind: "command",
      command: "commandPalette.toggle",
    });
  });

  test("DEFAULT_TUI_KEYBINDINGS includes Option A defaults (usage, modelPicker, effort, host, thread jump)", () => {
    const { rules } = compileKeybindingTable([], "space");
    expect(stepKeySequence([], fakeKey({ name: "3", option: true }), rules, ctx())).toEqual({
      kind: "command",
      command: "thread.jump.3",
    });
    expect(
      stepKeySequence([], fakeKey({ name: "2", option: true }), rules, ctx({ modelPickerOpen: true, overlayOpen: true })),
    ).toEqual({
      kind: "command",
      command: "modelPicker.jump.2",
    });
    expect(stepKeySequence([], fakeKey({ name: "t" }), rules, ctx({ usagePageOpen: true }))).toEqual({
      kind: "command",
      command: "usage.tokens",
    });
    expect(stepKeySequence([], fakeKey({ name: "w" }), rules, ctx({ usagePageOpen: true }))).toEqual({
      kind: "command",
      command: "usage.period.week",
    });
    expect(getActiveContinuations(["space"], rules, ctx()).length).toBeGreaterThanOrEqual(10);
  });

  test("detailsFocus allows Alt+I toggle while suppressing Ctrl+D, Ctrl+U, and g-prefix global rules", () => {
    const { rules } = compileKeybindingTable([], "space");
    const detailsCtx = ctx({ overlayOpen: true, detailsFocus: true, threadFocus: false });
    expect(stepKeySequence([], fakeKey({ name: "i", option: true }), rules, detailsCtx)).toEqual({
      kind: "command",
      command: "threadPanel.toggle",
    });
    expect(stepKeySequence([], fakeKey({ name: "d", ctrl: true }), rules, detailsCtx)).toEqual({
      kind: "none",
    });
    expect(stepKeySequence([], fakeKey({ name: "u", ctrl: true }), rules, detailsCtx)).toEqual({
      kind: "none",
    });
    expect(stepKeySequence([], fakeKey({ name: "g" }), rules, detailsCtx)).toEqual({
      kind: "none",
    });
    // Non-details modal overlays still block Alt+I
    const modalCtx = ctx({ overlayOpen: true, detailsFocus: false });
    expect(stepKeySequence([], fakeKey({ name: "i", option: true }), rules, modalCtx)).toEqual({
      kind: "none",
    });
  });
});

describe("tui-keybindings.json JSONC persistence, migration, comment preservation, & tui-settings leaderKey", () => {
  test("resolves canonical path under ~/.t3/userdata/tui-keybindings.json", () => {
    expect(getTuiKeybindingsPath().endsWith(path.join("userdata", "tui-keybindings.json"))).toBe(true);
    expect(getLegacyUserKeybindingsPath().endsWith(path.join("t3pane", "keybindings.json"))).toBe(true);
  });

  test("persists leaderKey in tui-settings.json with snake_case aliases and validation fallback", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-leader-settings-"));
    const file = path.join(tmpDir, "tui-settings.json");
    try {
      expect(DEFAULT_TUI_SETTINGS.leaderKey).toBe("space");
      saveTuiSettings({ leaderKey: "ctrl+x" }, file);
      expect(loadTuiSettings(file).leaderKey).toBe("ctrl+x");

      // Alias leader_key + invalid escape falls back to space
      fs.writeFileSync(file, JSON.stringify({ leader_key: "alt+space" }), "utf8");
      expect(loadTuiSettings(file).leaderKey).toBe("alt+space");

      fs.writeFileSync(file, JSON.stringify({ leaderKey: "escape" }), "utf8");
      expect(loadTuiSettings(file).leaderKey).toBe("space");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("lazy load, JSONC comments preserved on Settings UI edits, syntax-error guardrail, and one-time legacy migration", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-kb-io-"));
    const kbPath = path.join(tmpDir, "userdata", "tui-keybindings.json");
    const legacyPath = path.join(tmpDir, "legacy", "keybindings.json");
    try {
      // Absent -> returns empty without creating file
      const empty = loadTuiKeybindingsFile({ filePath: kbPath, legacyPath });
      expect(empty.ok).toBe(true);
      expect(empty.rules).toEqual([]);
      expect(fs.existsSync(kbPath)).toBe(false);

      // Legacy migration copies once non-destructively
      fs.mkdirSync(path.dirname(legacyPath), { recursive: true });
      fs.writeFileSync(
        legacyPath,
        JSON.stringify([{ key: "ctrl+o", command: "commandPalette.toggle" }], null, 2),
        "utf8",
      );
      const migrated = loadTuiKeybindingsFile({ filePath: kbPath, legacyPath });
      expect(migrated.ok).toBe(true);
      expect(migrated.rules).toEqual([{ key: "ctrl+o", command: "commandPalette.toggle" }]);
      expect(fs.existsSync(kbPath)).toBe(true);
      expect(fs.existsSync(legacyPath)).toBe(true);

      // Hand-edited JSONC with comments & trailing commas
      fs.writeFileSync(
        kbPath,
        `[\n  // Keep tmux prefix free\n  { "key": "ctrl+b", "command": null, "when": "mux.tmux" },\n]\n`,
        "utf8",
      );
      const res = upsertUserKeybindingRule(
        { key: "ctrl+o", command: "commandPalette.toggle" },
        { filePath: kbPath },
      );
      expect(res.ok).toBe(true);
      const afterText = fs.readFileSync(kbPath, "utf8");
      expect(afterText).toContain("// Keep tmux prefix free");
      expect(afterText).toContain("commandPalette.toggle");

      // Unbind & reset preserve comments
      const unbindRes = unbindKeybindingRule({ key: "<leader> s", when: "leaderReady" }, { filePath: kbPath });
      expect(unbindRes.ok).toBe(true);
      expect(fs.readFileSync(kbPath, "utf8")).toContain("// Keep tmux prefix free");

      const resetCmdRes = resetCommandKeybindingOverrides("commandPalette.toggle", { filePath: kbPath });
      expect(resetCmdRes.ok).toBe(true);
      expect(fs.readFileSync(kbPath, "utf8")).toContain("// Keep tmux prefix free");

      // Syntax error blocks mutation (except resetAll)
      fs.writeFileSync(kbPath, "[ { broken jsonc", "utf8");
      const blocked = upsertUserKeybindingRule(
        { key: "ctrl+y", command: "chat.new" },
        { filePath: kbPath },
      );
      expect(blocked.ok).toBe(false);
      expect(fs.readFileSync(kbPath, "utf8")).toBe("[ { broken jsonc");

      // Reset all succeeds and writes clean []
      const resetAll = resetAllKeybindingOverrides({ filePath: kbPath });
      expect(resetAll.ok).toBe(true);
      expect(loadTuiKeybindingsFile({ filePath: kbPath, legacyPath }).rules).toEqual([]);

      // Starter file helper
      fs.unlinkSync(kbPath);
      ensureKeybindingsStarterFile(kbPath);
      expect(fs.existsSync(kbPath)).toBe(true);
      expect(loadTuiKeybindingsFile({ filePath: kbPath, legacyPath }).ok).toBe(true);

      // Directory watch reloads external edits and does NOT re-migrate legacy file on external deletion
      fs.writeFileSync(legacyPath, JSON.stringify([{ key: "ctrl+y", command: "chat.new" }]), "utf8");
      const updates: number[] = [];
      const stop = watchTuiKeybindings(
        (result) => {
          if (result.ok) updates.push(result.rules.length);
        },
        { filePath: kbPath, legacyPath, debounceMs: 50 },
      );
      try {
        fs.writeFileSync(kbPath, `[{ "key": "ctrl+o", "command": "chat.new" }]\n`, "utf8");
        await waitForCondition(
          () => updates.includes(1),
          () => `expected updates to contain 1; observed updates=${JSON.stringify(updates)}`,
        );
        expect(updates).toContain(1);

        fs.unlinkSync(kbPath);
        await waitForCondition(
          () => updates.at(-1) === 0,
          () =>
            `expected updates.at(-1) to be 0; observed updates=${JSON.stringify(updates)}, fileExists=${fs.existsSync(kbPath)}`,
        );
        expect(updates.at(-1)).toBe(0);
        expect(fs.existsSync(kbPath)).toBe(false);
      } finally {
        stop();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("regression: bare '+', bare uppercase rejection, non-object JSONC items, tombstones, cheatsheet filtering, and terminalOpen/previewOpen", () => {
    // 1. Bare '+' parses cleanly; bare uppercase 'G' is rejected with canonical shift+g error
    const plus = parseTuiChord("+");
    expect(plus).not.toBeNull();
    expect(plus?.key).toBe("+");
    expect(parseTuiChord("G")).toBeNull();
    const upperSeq = parseTuiKeySequence("G");
    expect(upperSeq.ok).toBe(false);
    if (!upperSeq.ok) {
      expect(upperSeq.error).toContain("shift+g");
    }

    // 2. terminalOpen & previewOpen Context Keys work in when evaluation
    const compiledOpen = compileKeybindingTable([
      { key: "ctrl+y", command: "terminal.close", when: "terminalOpen && !previewOpen" },
    ]);
    expect(
      stepKeySequence([], fakeKey({ name: "y", ctrl: true }), compiledOpen.rules, ctx({ terminalOpen: true, previewOpen: false })),
    ).toEqual({ kind: "command", command: "terminal.close" });
    expect(
      stepKeySequence([], fakeKey({ name: "y", ctrl: true }), compiledOpen.rules, ctx({ terminalOpen: false, previewOpen: false })),
    ).toEqual({ kind: "none" });

    // 3. getEffectiveKeybindingRows preserves conditional tombstones & tracks hasDefaultBinding
    const compiledEff = compileKeybindingTable([
      { key: "ctrl+b", command: null, when: "mux.tmux" },
      { key: "ctrl+k", command: null, when: "!terminalFocus" },
      { key: "g", command: "chat.new" },
    ]);
    const effRows = getEffectiveKeybindingRows(compiledEff.rules);
    const condTombstone = effRows.find((r) => r.canonicalKey === "ctrl+b" && r.when === "mux.tmux");
    expect(condTombstone?.command).toBeNull();
    expect(condTombstone?.origin).toBe("unbound");

    const tombstonedDefault = effRows.find(
      (r) => r.canonicalKey === "ctrl+k" && r.command === "commandPalette.toggle",
    );
    expect(tombstonedDefault?.origin).toBe("unbound");
    expect(tombstonedDefault?.hasDefaultBinding).toBe(true);

    // 4. getCheatsheetKeybindingRows respects active mux context, tombstones, and exact-over-prefix shadowing
    const tmuxSheet = getCheatsheetKeybindingRows(compiledEff.rules, ctx({ mux: "tmux" }));
    expect(tmuxSheet.some((r) => r.canonicalKey === "ctrl+b")).toBe(false);
    expect(tmuxSheet.some((r) => r.canonicalKey === "ctrl+k")).toBe(false);
    // Exact rule "g" overrides longer "g d" prefix sequences in cheatsheet
    expect(tmuxSheet.some((r) => r.canonicalKey === "g" && r.command === "chat.new")).toBe(true);
    expect(tmuxSheet.some((r) => r.canonicalKey === "g d")).toBe(false);

    const noneSheet = getCheatsheetKeybindingRows(compiledEff.rules, ctx({ mux: "none" }));
    expect(noneSheet.some((r) => r.canonicalKey === "ctrl+b")).toBe(true);

    // 5. Non-object JSONC array items don't crash file mutations and reset clears default tombstones
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-kb-reg-"));
    try {
      const kbPath = path.join(tmpDir, "tui-keybindings.json");
      fs.writeFileSync(
        kbPath,
        `[\n  null,\n  42,\n  { "key": "ctrl+k", "command": null, "when": "!terminalFocus" },\n  { "key": "ctrl+b", "command": null, "when": "mux.tmux" }\n]\n`,
        "utf8",
      );
      const resetDefault = resetCommandKeybindingOverrides("commandPalette.toggle", {
        filePath: kbPath,
      });
      expect(resetDefault.ok).toBe(true);
      const afterReset = loadTuiKeybindingsFile({ filePath: kbPath, allowLegacyMigration: false });
      expect(afterReset.rules.some((r) => r && typeof r === "object" && r.key === "ctrl+k")).toBe(false);
      // Conditional tombstone for ctrl+b remains until explicitly reset with command: null + slot
      expect(afterReset.rules.some((r) => r && typeof r === "object" && r.key === "ctrl+b")).toBe(true);

      const resetNull = resetCommandKeybindingOverrides(null, {
        filePath: kbPath,
        alsoRemoveSlot: { key: "ctrl+b", when: "mux.tmux" },
      });
      expect(resetNull.ok).toBe(true);
      const afterNullReset = loadTuiKeybindingsFile({ filePath: kbPath, allowLegacyMigration: false });
      expect(afterNullReset.rules.some((r) => r && typeof r === "object" && r.key === "ctrl+b")).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // 6. formatLeaderDisplay / formatPrefixHeader handle '+', 'shift+=', and 'ctrl++' without throwing
    expect(formatLeaderDisplay("+")).toBe("+");
    expect(formatLeaderDisplay("shift+=")).toBe("+");
    expect(formatLeaderDisplay("ctrl++")).toBe("Ctrl+Shift+=");
    expect(formatPrefixHeader(["+"], "+")).toBe("+ · Leader");

    // 7. getCheatsheetKeybindingRows excludes exact rules shadowed by a later longer prefix (e.g. leaderKey="ctrl+b")
    const ctrlBLeader = compileKeybindingTable([], "ctrl+b");
    const ctrlBSheet = getCheatsheetKeybindingRows(ctrlBLeader.rules, ctx({}, "ctrl+b"));
    expect(ctrlBSheet.some((r) => r.canonicalKey === "ctrl+b")).toBe(false);
    expect(ctrlBSheet.some((r) => r.canonicalKey === "ctrl+b s" && r.command === "sidebar.toggle")).toBe(true);

    // 8. Unconditional override preserves hasDefaultBinding when replacing a conditional default
    const uncondOverride = compileKeybindingTable([{ key: "ctrl+k", command: "chat.new" }]);
    const uncondRow = getEffectiveKeybindingRows(uncondOverride.rules).find(
      (r) => r.canonicalKey === "ctrl+k",
    );
    expect(uncondRow?.command).toBe("chat.new");
    expect(uncondRow?.hasDefaultBinding).toBe(true);

    // 9. Command channels clear after consume*Command (no replay on surface remount) & reference hints isolate per surface
    const state = createAppState();
    state.emitModelPickerCommand("jump", 0);
    const mpSeq = state.modelPickerCommand()?.seq;
    expect(mpSeq).toBeDefined();
    state.consumeModelPickerCommand(mpSeq! + 999);
    expect(state.modelPickerCommand()?.seq).toBe(mpSeq);
    state.consumeModelPickerCommand(mpSeq!);
    expect(state.modelPickerCommand()).toBeNull();

    state.emitTerminalCommand("new", { commandText: "bun run dev\r" });
    const termSeq = state.terminalCommand()?.seq;
    expect(termSeq).toBeDefined();
    state.consumeTerminalCommand(termSeq!);
    expect(state.terminalCommand()).toBeNull();

    state.emitThreadCommand("main", "editQueuedMessage");
    const thSeq = state.threadCommand()?.seq;
    expect(thSeq).toBeDefined();
    state.consumeThreadCommand(thSeq!);
    expect(state.threadCommand()).toBeNull();

    state.setSurfaceReferenceHint("diff", { surface: "diff", filePath: "src/a.ts", citeText: "src/a.ts" });
    state.setSurfaceReferenceHint("files", { surface: "files", filePath: "src/b.ts", citeText: "src/b.ts" });
    expect(state.getSurfaceReferenceHint("diff")?.filePath).toBe("src/a.ts");
    expect(state.getSurfaceReferenceHint("files")?.filePath).toBe("src/b.ts");
    state.setSurfaceReferenceHint("files", null);
    expect(state.getSurfaceReferenceHint("diff")?.filePath).toBe("src/a.ts");
    expect(state.getSurfaceReferenceHint("files")).toBeNull();
  });

  test("canonical Key Sequence matching across unbind, replaceSlot, reset, and <leader> aliases", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-kb-canonical-"));
    const kbPath = path.join(tmpDir, "tui-keybindings.json");
    try {
      // 1. Unbinding "enter" removes an existing "return" Keybinding Rule
      fs.writeFileSync(kbPath, "// User overrides\n[\n]\n", "utf8");
      expect(
        upsertUserKeybindingRule(
          { key: "return", command: "sidebar.toggle" },
          { filePath: kbPath },
        ).ok,
      ).toBe(true);
      const unbindEnter = unbindKeybindingRule(
        { key: "enter", isDefault: false },
        { filePath: kbPath },
      );
      expect(unbindEnter.ok).toBe(true);
      expect(unbindEnter.rules).toEqual([]);
      const compiledAfterEnterUnbind = compileKeybindingTable(unbindEnter.rules ?? [], "space");
      expect(
        stepKeySequence([], fakeKey({ name: "return" }), compiledAfterEnterUnbind.rules, ctx()),
      ).toEqual({ kind: "none" });

      // 2. Unbinding "?" removes an existing "shift+/" Keybinding Rule and tombstones default "?"
      expect(
        upsertUserKeybindingRule(
          { key: "shift+/", command: "settings.open" },
          { filePath: kbPath },
        ).ok,
      ).toBe(true);
      const unbindQuestion = unbindKeybindingRule(
        { key: "?", isDefault: true },
        { filePath: kbPath },
      );
      expect(unbindQuestion.ok).toBe(true);
      expect(unbindQuestion.rules).toEqual([{ key: "?", command: null }]);
      const compiledAfterQuestionUnbind = compileKeybindingTable(
        unbindQuestion.rules ?? [],
        "space",
      );
      expect(
        stepKeySequence(
          [],
          fakeKey({ name: "/", shift: true, sequence: "?" }),
          compiledAfterQuestionUnbind.rules,
          ctx(),
        ),
      ).toEqual({ kind: "none" });

      // 3. replaceSlot matches aliases (whitespace, modifier order, <leader> token) without leaving stale rules
      fs.writeFileSync(
        kbPath,
        `[\n  // Preserve comment\n  { "key": "<Leader>  Shift+/", "command": "settings.open", "when": "leaderReady" },\n  { "key": "shift+ctrl+q", "command": "session.quit" },\n]\n`,
        "utf8",
      );
      const replacedLeader = upsertUserKeybindingRule(
        { key: "<leader> k", command: "settings.open", when: "leaderReady" },
        {
          filePath: kbPath,
          replaceSlot: { key: "<leader> ?", when: "leaderReady", isDefault: true },
        },
      );
      expect(replacedLeader.ok).toBe(true);
      expect(replacedLeader.rules?.some((r) => r.key.includes("Shift+/"))).toBe(false);
      expect(replacedLeader.rules?.some((r) => r.key === "<leader> ?" && r.command === null)).toBe(
        true,
      );
      expect(fs.readFileSync(kbPath, "utf8")).toContain("// Preserve comment");

      // Replacing a default slot with an alias of the same canonical Key Sequence does not emit a redundant tombstone
      const replacedSameSlot = upsertUserKeybindingRule(
        { key: "ctrl+shift+q", command: "session.detach" },
        {
          filePath: kbPath,
          replaceSlot: { key: "shift+ctrl+q", isDefault: true },
        },
      );
      expect(replacedSameSlot.ok).toBe(true);
      expect(
        replacedSameSlot.rules?.filter((r) => r.key.toLowerCase().includes("q")),
      ).toEqual([{ key: "ctrl+shift+q", command: "session.detach" }]);

      // 4. resetCommandKeybindingOverrides removes default tombstones written with alias Key Sequences
      fs.writeFileSync(
        kbPath,
        `// Keep header comment\n[\n  { "key": "shift+/", "command": null, "when": "!editableFocus && !overlayOpen" },\n  { "key": "g   d", "command": null, "when": "!editableFocus && !overlayOpen" },\n]\n`,
        "utf8",
      );
      const resetKeymap = resetCommandKeybindingOverrides("keymap.open", { filePath: kbPath });
      expect(resetKeymap.ok).toBe(true);
      expect(resetKeymap.rules).toEqual([
        { key: "g   d", command: null, when: "!editableFocus && !overlayOpen" },
      ]);
      const resetDiff = resetCommandKeybindingOverrides("diff.toggle", { filePath: kbPath });
      expect(resetDiff.ok).toBe(true);
      expect(resetDiff.rules).toEqual([]);
      expect(fs.readFileSync(kbPath, "utf8")).toContain("// Keep header comment");

      // 5. Invalid bare-uppercase Chords never collide with valid lowercase Key Sequences
      fs.writeFileSync(
        kbPath,
        `[\n  { "key": "G", "command": "diff.toggle" },\n  { "key": "g", "command": "files.toggle" },\n  { "key": "enter G", "command": "settings.open" },\n  { "key": "return g", "command": "sidebar.toggle" }\n]\n`,
        "utf8",
      );
      const unbindLowerG = unbindKeybindingRule(
        { key: "g", isDefault: false },
        { filePath: kbPath },
      );
      expect(unbindLowerG.ok).toBe(true);
      expect(unbindLowerG.rules).toEqual([
        { key: "G", command: "diff.toggle" },
        { key: "enter G", command: "settings.open" },
        { key: "return g", command: "sidebar.toggle" },
      ]);

      const unbindUpperG = unbindKeybindingRule(
        { key: "G", isDefault: false },
        { filePath: kbPath },
      );
      expect(unbindUpperG.ok).toBe(true);
      expect(unbindUpperG.rules).toEqual([
        { key: "enter G", command: "settings.open" },
        { key: "return g", command: "sidebar.toggle" },
      ]);

      const unbindReturnLowerG = unbindKeybindingRule(
        { key: "enter g", isDefault: false },
        { filePath: kbPath },
      );
      expect(unbindReturnLowerG.ok).toBe(true);
      expect(unbindReturnLowerG.rules).toEqual([{ key: "enter G", command: "settings.open" }]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("upserting an existing Keybinding Rule moves it to the end for last-rule-wins precedence while preserving JSONC comments", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-kb-order-"));
    const kbPath = path.join(tmpDir, "tui-keybindings.json");
    try {
      fs.writeFileSync(
        kbPath,
        `// Top-level JSONC comment\n[\n  // Existing g d rule\n  { "key": "g   d", "command": "files.toggle" },\n  // Suppress g Chord Prefix\n  { "key": "g", "command": null }\n]\n`,
        "utf8",
      );

      // Re-upserting "g d" must move it after the "g" Chord Prefix tombstone so it executes immediately
      const reupserted = upsertUserKeybindingRule(
        { key: "g d", command: "settings.open" },
        { filePath: kbPath },
      );
      expect(reupserted.ok).toBe(true);
      expect(reupserted.rules).toEqual([
        { key: "g", command: null },
        { key: "g d", command: "settings.open" },
      ]);

      const afterText = fs.readFileSync(kbPath, "utf8");
      expect(afterText).toContain("// Top-level JSONC comment");
      expect(loadTuiKeybindingsFile({ filePath: kbPath, allowLegacyMigration: false }).ok).toBe(
        true,
      );

      // Updating a rule that is already last updates in place and preserves its preceding comment
      fs.writeFileSync(
        kbPath,
        `// Top-level JSONC comment\n[\n  { "key": "g", "command": null },\n  // Custom g d rule\n  { "key": "g d", "command": "files.toggle" }\n]\n`,
        "utf8",
      );
      const updatedInPlace = upsertUserKeybindingRule(
        { key: "g d", command: "settings.open" },
        { filePath: kbPath },
      );
      expect(updatedInPlace.ok).toBe(true);
      expect(updatedInPlace.rules).toEqual([
        { key: "g", command: null },
        { key: "g d", command: "settings.open" },
      ]);
      const inPlaceText = fs.readFileSync(kbPath, "utf8");
      expect(inPlaceText).toContain("// Top-level JSONC comment");
      expect(inPlaceText).toContain("// Custom g d rule");

      // Re-saving the tail rule onto an alias of the same canonical slot via replaceSlot preserves its comment
      fs.writeFileSync(
        kbPath,
        `// Top-level JSONC comment\n[\n  { "key": "g", "command": null },\n  // Tail alias rule\n  { "key": "shift+/", "command": "files.toggle" }\n]\n`,
        "utf8",
      );
      const replacedTailInPlace = upsertUserKeybindingRule(
        { key: "?", command: "settings.open" },
        {
          filePath: kbPath,
          replaceSlot: { key: "shift+/", isDefault: true },
        },
      );
      expect(replacedTailInPlace.ok).toBe(true);
      expect(replacedTailInPlace.rules).toEqual([
        { key: "g", command: null },
        { key: "?", command: "settings.open" },
      ]);
      const replacedTailText = fs.readFileSync(kbPath, "utf8");
      expect(replacedTailText).toContain("// Top-level JSONC comment");
      expect(replacedTailText).toContain("// Tail alias rule");

      const { rules } = compileKeybindingTable(reupserted.rules ?? [], "space");
      const step1 = stepKeySequence([], fakeKey({ name: "g" }), rules, ctx());
      expect(step1.kind).toBe("prefix");
      if (step1.kind === "prefix") {
        expect(stepKeySequence(step1.pendingChords, fakeKey({ name: "d" }), rules, ctx())).toEqual({
          kind: "command",
          command: "settings.open",
        });
      }

      // Also verify deduplicating multiple alias entries in a hand-edited file moves the single result to the end
      fs.writeFileSync(
        kbPath,
        `[\n  { "key": "shift+/", "command": "diff.toggle" },\n  { "key": "return", "command": "sidebar.toggle" },\n  { "key": "?", "command": "files.toggle" }\n]\n`,
        "utf8",
      );
      const deduped = upsertUserKeybindingRule(
        { key: "?", command: "settings.open" },
        { filePath: kbPath },
      );
      expect(deduped.ok).toBe(true);
      expect(deduped.rules).toEqual([
        { key: "return", command: "sidebar.toggle" },
        { key: "?", command: "settings.open" },
      ]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Keymap Cheatsheet prefix shadowing alignment", () => {
  function canonicalChordToFakeKey(canonical: string): KeyEvent {
    if (canonical === "?") {
      return fakeKey({ name: "/", shift: true, sequence: "?" });
    }
    if (canonical === "+") {
      return fakeKey({ name: "+", sequence: "+" });
    }
    const parts = canonical.endsWith("++")
      ? [...canonical.slice(0, -2).split("+").filter(Boolean), "+"]
      : canonical.split("+");
    const keyName = parts[parts.length - 1] ?? "";
    const mods = new Set(parts.slice(0, -1));
    return fakeKey({
      name: keyName === "space" ? " " : keyName,
      ctrl: mods.has("ctrl"),
      super: mods.has("super"),
      option: mods.has("alt"),
      meta: mods.has("alt"),
      shift: mods.has("shift"),
      sequence: keyName.length === 1 && mods.size === 0 ? keyName : "",
    });
  }

  function expectCheatsheetMatchesLiveStepping(
    userRules: ReadonlyArray<RawUserKeybindingRule>,
    keyCtx = ctx(),
    leaderKey = "space",
  ) {
    const { rules } = compileKeybindingTable(userRules, leaderKey, { isMac: true });
    const sheet = getCheatsheetKeybindingRows(rules, keyCtx);
    const sheetByKey = new Map(sheet.map((r) => [r.canonicalKey, r.command]));
    expect(sheetByKey.size).toBe(sheet.length);

    // Forward: every cheatsheet row executes its exact command via stepKeySequence
    for (const row of sheet) {
      let pending: ReadonlyArray<string> = [];
      for (let i = 0; i < row.chordKeys.length; i++) {
        const step = stepKeySequence(
          pending,
          canonicalChordToFakeKey(row.chordKeys[i]!),
          rules,
          keyCtx,
        );
        if (i < row.chordKeys.length - 1) {
          expect(step.kind).toBe("prefix");
          if (step.kind === "prefix") {
            pending = step.pendingChords;
          }
        } else {
          expect(step).toEqual({ kind: "command", command: row.command! });
        }
      }
    }

    // Reverse: every sequence reachable via getActiveContinuations + stepKeySequence is in cheatsheet
    const reachable = new Map<string, TuiKeybindingCommand | null>();
    const explore = (prefix: ReadonlyArray<string>) => {
      for (const entry of getActiveContinuations(prefix, rules, keyCtx)) {
        const step = stepKeySequence(prefix, canonicalChordToFakeKey(entry.chord), rules, keyCtx);
        const fullKey = [...prefix, entry.chord].join(" ");
        if (entry.kind === "command") {
          expect(step).toEqual({ kind: "command", command: entry.command });
          reachable.set(fullKey, entry.command);
        } else {
          expect(step.kind).toBe("prefix");
          if (step.kind === "prefix") {
            explore(step.pendingChords);
          }
        }
      }
    };
    explore([]);

    expect(sheetByKey).toEqual(reachable);
  }

  test("shadowed exact rule on a Chord Prefix does not hide earlier sibling extensions from cheatsheet", () => {
    const { rules } = compileKeybindingTable(
      [
        { key: "g", command: "diff.toggle" },
        { key: "g f", command: "files.toggle" },
      ],
      "space",
    );
    const activeCtx = ctx();
    const sheet = getCheatsheetKeybindingRows(rules, activeCtx);

    // "g" is shadowed by the later longer sequence "g f", so "g" is excluded
    expect(sheet.some((r) => r.canonicalKey === "g")).toBe(false);
    // "g f" and earlier default extensions ("g p", "g i", "g d") remain reachable and visible
    expect(sheet.some((r) => r.canonicalKey === "g f" && r.command === "files.toggle")).toBe(true);
    expect(sheet.some((r) => r.canonicalKey === "g p" && r.command === "pullRequests.open")).toBe(true);
    expect(sheet.some((r) => r.canonicalKey === "g i" && r.command === "issues.open")).toBe(true);
    expect(sheet.some((r) => r.canonicalKey === "g d" && r.command === "diff.toggle")).toBe(true);

    // Live stepping confirms "g p" still executes pullRequests.open
    const s1 = stepKeySequence([], fakeKey({ name: "g" }), rules, activeCtx);
    expect(s1.kind).toBe("prefix");
    if (s1.kind === "prefix") {
      expect(stepKeySequence(s1.pendingChords, fakeKey({ name: "p" }), rules, activeCtx)).toEqual({
        kind: "command",
        command: "pullRequests.open",
      });
    }
  });

  test("handles deeper 3-chord prefix re-activation and exact-rule-wins shadowing", () => {
    const activeCtx = ctx();

    // Case 1: g d x (earlier), g (middle), g f (later) -> g is shadowed; g d x and g f are reachable
    const reactivated = compileKeybindingTable(
      [
        { key: "g d x", command: "settings.open" },
        { key: "g", command: "diff.toggle" },
        { key: "g f", command: "files.toggle" },
      ],
      "space",
    );
    const reactivatedSheet = getCheatsheetKeybindingRows(reactivated.rules, activeCtx);
    expect(reactivatedSheet.some((r) => r.canonicalKey === "g")).toBe(false);
    expect(reactivatedSheet.some((r) => r.canonicalKey === "g d")).toBe(false);
    expect(reactivatedSheet.some((r) => r.canonicalKey === "g d x" && r.command === "settings.open")).toBe(true);
    expect(reactivatedSheet.some((r) => r.canonicalKey === "g f" && r.command === "files.toggle")).toBe(true);
    expect(reactivatedSheet.some((r) => r.canonicalKey === "g p" && r.command === "pullRequests.open")).toBe(true);

    // Case 2: g has the highest index (no later extension) -> g appears, g d x / g p / g f are excluded
    const exactWins = compileKeybindingTable(
      [
        { key: "g d x", command: "settings.open" },
        { key: "g f", command: "files.toggle" },
        { key: "g", command: "diff.toggle" },
      ],
      "space",
    );
    const exactWinsSheet = getCheatsheetKeybindingRows(exactWins.rules, activeCtx);
    expect(exactWinsSheet.some((r) => r.canonicalKey === "g" && r.command === "diff.toggle")).toBe(true);
    expect(exactWinsSheet.some((r) => r.canonicalKey === "g d x")).toBe(false);
    expect(exactWinsSheet.some((r) => r.canonicalKey === "g f")).toBe(false);
    expect(exactWinsSheet.some((r) => r.canonicalKey === "g p")).toBe(false);
  });

  test("cheatsheet is bidirectionally equivalent to stepKeySequence and getActiveContinuations across shadowing scenarios", () => {
    expectCheatsheetMatchesLiveStepping([
      { key: "g", command: "diff.toggle" },
      { key: "g f", command: "files.toggle" },
    ]);
    expectCheatsheetMatchesLiveStepping([
      { key: "g d x", command: "settings.open" },
      { key: "g", command: "diff.toggle" },
      { key: "g f", command: "files.toggle" },
    ]);
    expectCheatsheetMatchesLiveStepping([
      { key: "g d x", command: "settings.open" },
      { key: "g d", command: "files.toggle" },
      { key: "g", command: "diff.toggle" },
      { key: "g f", command: "usage.open" },
    ]);
    expectCheatsheetMatchesLiveStepping(
      [
        { key: "ctrl+b", command: "diff.toggle" },
        { key: "<leader> p", command: "sidebar.toggle" },
      ],
      ctx({}, "ctrl+b"),
      "ctrl+b",
    );
  });

  test("rejects bare escape as a continuation chord so it cannot shadow earlier exact rules or leak into cheatsheet", () => {
    // Bare "escape" at index 0 and modified "g ctrl+escape" remain valid
    expect(parseTuiKeySequence("escape").ok).toBe(true);
    expect(parseTuiKeySequence("g ctrl+escape").ok).toBe(true);
    expect(parseTuiKeySequence("g escape").ok).toBe(false);
    expect(parseTuiKeySequence("g esc").ok).toBe(false);
    expect(parseTuiKeySequence("<leader> escape").ok).toBe(false);

    const activeCtx = ctx();
    const { rules, diagnostics } = compileKeybindingTable(
      [
        { key: "g", command: "chat.new" },
        { key: "g escape", command: "diff.toggle" },
      ],
      "space",
    );

    expect(diagnostics.length).toBe(1);
    expect(diagnostics[0]?.message).toContain("escape");

    const sheet = getCheatsheetKeybindingRows(rules, activeCtx);
    expect(sheet.some((r) => r.canonicalKey === "g escape")).toBe(false);
    expect(sheet.some((r) => r.canonicalKey === "g" && r.command === "chat.new")).toBe(true);

    const gConts = getActiveContinuations(["g"], rules, activeCtx);
    expect(gConts.some((c) => c.chord === "escape")).toBe(false);

    expect(stepKeySequence([], fakeKey({ name: "g" }), rules, activeCtx)).toEqual({
      kind: "command",
      command: "chat.new",
    });
  });
});

describe("Live OpenTUI prependListener dispatch, combo leaderKey WhichKeyBar, & Keymap Cheatsheet", () => {
  const ESC = String.fromCharCode(0x1b);
  const BEL = String.fromCharCode(0x07);
  const stripAnsi = (text: string) =>
    text
      .replace(new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, "g"), "")
      .replace(new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, "g"), "")
      .replace(new RegExp(`${ESC}[P_^][^${ESC}]*${ESC}\\\\`, "g"), "")
      .replace(new RegExp(`${ESC}[@-Z\\\\-_]`, "g"), "");

  test("triggers Ctrl+X combo leader WhichKeyBar inside INSERT mode and renders dynamic Keymap & Settings", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-kb-live-"));
    const prevT3Home = process.env.T3_HOME;
    process.env.T3_HOME = tmpHome;

    const registry = AtomRegistry.make();
    const runtime = {
      discovered: null,
      hasAuth: false,
      registry,
      atoms: {
        catalog: { catalogValueAtom: Atom.make({ isReady: true, entries: new Map() }) },
        allShellSnapshotsAtom: Atom.make(new Map()),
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
    appState.updateTuiSettings({ leaderKey: "ctrl+x" });
    const sockPath = path.join(tmpHome, `kb-live-${process.pid}.sock`);

    const daemon = await startDaemonServer({
      sessionName: `kb-live-${process.pid}`,
      socketPath: sockPath,
      runtime,
      appState,
      mux: new NoneMuxProvider(),
      cliEntryPath: "/unused",
      mountFn: mountSurface,
    });

    try {
      let out = "";
      const sock = net.createConnection(sockPath);
      const decoder = new FrameDecoder();
      await new Promise<void>((resolve, reject) => {
        sock.on("connect", () => {
          sock.write(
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
        sock.on("error", reject);
      });
      sock.on("data", (chunk: Buffer) => {
        for (const f of decoder.push(chunk)) {
          if (f.type === FrameType.OUTPUT) out += f.payload.toString("utf8");
        }
      });

      const waitForText = async (needle: string, timeoutMs = 4000) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          if (stripAnsi(out).includes(needle)) return true;
          await Bun.sleep(25);
        }
        return false;
      };

      expect(await waitForText("Ctrl+X leader")).toBe(true);

      // Send Ctrl+X (0x18) while in INSERT mode -> opens WhichKeyBar with "Ctrl+X · Leader"
      out = "";
      sock.write(encodeFrame(FrameType.INPUT, Buffer.from([0x18])));
      expect(await waitForText("Ctrl+X · Leader")).toBe(true);

      // Press `?` continuation -> opens dynamic "Keymap & Key Sequences" overlay!
      out = "";
      sock.write(encodeFrame(FrameType.INPUT, Buffer.from("?", "utf8")));
      expect(await waitForText("Keymap & Key Sequences")).toBe(true);
      expect(await waitForText("Ctrl+X · Leader (<leader>)")).toBe(true);

      // Dismiss overlay with Esc, then open Settings -> Keybindings and verify Leader Key row renders
      out = "";
      sock.write(encodeFrame(FrameType.INPUT, Buffer.from([0x1b])));
      await Bun.sleep(60);
      appState.setSettingsSection("keybindings");
      appState.setSingleMainView("settings");
      expect(await waitForText("Leader Key (<leader>)")).toBe(true);
      expect(await waitForText("Leader: [ctrl+x]")).toBe(true);

      sock.end();
    } finally {
      await daemon.close();
      await runtime.dispose();
      if (prevT3Home === undefined) delete process.env.T3_HOME;
      else process.env.T3_HOME = prevT3Home;
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});
