import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import {
  loadTuiKeybindingsFile,
  resetAllKeybindingOverrides,
  resetCommandKeybindingOverrides,
  unbindKeybindingRule,
  upsertUserKeybindingRule,
  type KeybindingSlot,
} from "../src/runtime/tuiKeybindings.ts";
import type { TuiKeybindingCommand } from "../src/state/keybindingCommands.ts";
import { verifyCheatsheetMatchesLiveStepping } from "./helpers/keybindingVerification.ts";
import {
  compileKeybindingTable,
  createTuiKeyContext,
  getEffectiveKeybindingRows,
  type RawUserKeybindingRule,
} from "../src/state/keybindings.ts";

type KbAct =
  | {
      op: "upsert";
      key: string;
      command: TuiKeybindingCommand;
      when?: string;
      replaceSlot?: KeybindingSlot;
    }
  | { op: "unbind"; key: string; when?: string; isDefault?: boolean }
  | { op: "reset-command"; command: TuiKeybindingCommand }
  | { op: "reset-all" }
  | { op: "set-leader"; leaderKey: string }
  | { op: "set-context"; editableFocus: boolean; normalMode: boolean };

interface KbApp {
  readonly tmpDir: string;
  readonly filePath: string;
  leaderKey: string;
  editableFocus: boolean;
  normalMode: boolean;
  lastMutationOk: boolean;
  lastMutationRules: ReadonlyArray<RawUserKeybindingRule>;
}

interface KbSnap {
  readonly leaderKey: string;
  readonly editableFocus: boolean;
  readonly normalMode: boolean;
  readonly fileOk: boolean;
  readonly fileRules: ReadonlyArray<RawUserKeybindingRule>;
  readonly lastMutationOk: boolean;
  readonly lastMutationRules: ReadonlyArray<RawUserKeybindingRule>;
}

const kbHost = host<KbApp, KbAct, { ok: boolean }, KbSnap>({
  open() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-tear-kb-"));
    const filePath = path.join(tmpDir, "tui-keybindings.json");
    // Seed with a JSONC file containing comments to exercise comment-preserving edits
    fs.writeFileSync(
      filePath,
      "// user overrides\n[\n]\n",
      "utf8",
    );
    return {
      tmpDir,
      filePath,
      leaderKey: "space",
      editableFocus: false,
      normalMode: true,
      lastMutationOk: true,
      lastMutationRules: [],
    };
  },
  act(app, a) {
    switch (a.op) {
      case "upsert": {
        const res = upsertUserKeybindingRule(
          { key: a.key, command: a.command, ...(a.when ? { when: a.when } : {}) },
          { filePath: app.filePath, replaceSlot: a.replaceSlot },
        );
        app.lastMutationOk = res.ok;
        app.lastMutationRules = res.rules ?? [];
        return { ok: res.ok };
      }
      case "unbind": {
        const res = unbindKeybindingRule(
          { key: a.key, when: a.when, isDefault: a.isDefault },
          { filePath: app.filePath },
        );
        app.lastMutationOk = res.ok;
        app.lastMutationRules = res.rules ?? [];
        return { ok: res.ok };
      }
      case "reset-command": {
        const res = resetCommandKeybindingOverrides(a.command, { filePath: app.filePath });
        app.lastMutationOk = res.ok;
        app.lastMutationRules = res.rules ?? [];
        return { ok: res.ok };
      }
      case "reset-all": {
        const res = resetAllKeybindingOverrides({ filePath: app.filePath });
        app.lastMutationOk = res.ok;
        app.lastMutationRules = res.rules ?? [];
        return { ok: res.ok };
      }
      case "set-leader":
        app.leaderKey = a.leaderKey;
        return { ok: true };
      case "set-context":
        app.editableFocus = a.editableFocus;
        app.normalMode = a.normalMode;
        return { ok: true };
    }
  },
  observe(app) {
    const loaded = loadTuiKeybindingsFile({
      filePath: app.filePath,
      allowLegacyMigration: false,
    });
    return {
      leaderKey: app.leaderKey,
      editableFocus: app.editableFocus,
      normalMode: app.normalMode,
      fileOk: loaded.ok,
      fileRules: loaded.rules,
      lastMutationOk: app.lastMutationOk,
      lastMutationRules: app.lastMutationRules,
    };
  },
  close(app) {
    try {
      fs.rmSync(app.tmpDir, { recursive: true, force: true });
    } catch {}
  },
});

export default test<KbAct, undefined, { kb: typeof kbHost }>({
  id: "keybindings-model",
  maxSteps: 14,
  hosts: { kb: kbHost },
  choices(): Choice<KbAct>[] {
    return [
      choice<KbAct>({ op: "upsert", key: "g", command: "diff.toggle" }),
      choice<KbAct>({ op: "upsert", key: "g d", command: "files.toggle" }),
      choice<KbAct>({ op: "upsert", key: "g d x", command: "settings.open" }),
      choice<KbAct>({ op: "upsert", key: "g escape", command: "diff.toggle" }),
      choice<KbAct>({ op: "upsert", key: "<leader> p", command: "sidebar.toggle" }),
      choice<KbAct>({ op: "upsert", key: "ctrl+b", command: "diff.toggle" }),
      choice<KbAct>({ op: "upsert", key: "shift+/", command: "commandPalette.toggle" }),
      choice<KbAct>({ op: "upsert", key: "?", command: "settings.open", when: "!editableFocus" }),
      choice<KbAct>({
        op: "upsert",
        key: "g f",
        command: "diff.toggle",
        replaceSlot: { key: "g d", when: "!editableFocus && !overlayOpen", isDefault: true },
      }),
      choice<KbAct>({ op: "unbind", key: "g", isDefault: true }),
      choice<KbAct>({ op: "unbind", key: "g d", when: "!editableFocus && !overlayOpen", isDefault: true }),
      choice<KbAct>({ op: "unbind", key: "<leader> p", when: "leaderReady", isDefault: true }),
      choice<KbAct>({ op: "unbind", key: "?", when: "!editableFocus && !overlayOpen", isDefault: true }),
      choice<KbAct>({ op: "unbind", key: "ctrl+b", isDefault: false }),
      choice<KbAct>({ op: "reset-command", command: "diff.toggle" }),
      choice<KbAct>({ op: "reset-command", command: "keymap.open" }),
      choice<KbAct>({ op: "reset-all" }),
      choice<KbAct>({ op: "set-leader", leaderKey: "space" }),
      choice<KbAct>({ op: "set-leader", leaderKey: "ctrl+b" }),
      choice<KbAct>({ op: "set-leader", leaderKey: "g" }),
      choice<KbAct>({ op: "set-context", editableFocus: false, normalMode: true }),
      choice<KbAct>({ op: "set-context", editableFocus: true, normalMode: false }),
    ];
  },
  act(w, a) {
    w.hosts.kb.send(a);
  },
  check(w) {
    const s = w.snapshots.kb;
    assert(s.lastMutationOk, "mutation-succeeded", "keybinding mutation failed");
    assert(s.fileOk, "jsonc-file-valid", "tui-keybindings.json failed to parse after mutation");
    expect(s.fileRules, "file-matches-mutation-rules").toEqual(s.lastMutationRules);

    const { rules } = compileKeybindingTable(s.fileRules, s.leaderKey, { isMac: true });
    const ctx = createTuiKeyContext(
      {
        editableFocus: s.editableFocus,
        normalMode: s.normalMode,
        insertMode: !s.normalMode,
        overlayOpen: false,
        threadFocus: true,
        isMac: true,
      },
      s.leaderKey,
    );

    verifyCheatsheetMatchesLiveStepping(
      rules,
      ctx,
      (condition, id, message) => assert(condition, id, message),
      (actual, expected, id, message) => expect(actual, `${id}: ${message}`).toEqual(expected),
    );

    // Effective rows for Settings UI must never contain duplicate (canonicalKey, when) slots
    const effectiveRows = getEffectiveKeybindingRows(rules);
    const seenSlots = new Set<string>();
    for (const row of effectiveRows) {
      const slot = JSON.stringify([row.canonicalKey, row.when ?? null]);
      assert(
        !seenSlots.has(slot),
        "no-duplicate-effective-slots",
        `duplicate effective row slot ${slot}`,
      );
      seenSlots.add(slot);
    }
  },
});
