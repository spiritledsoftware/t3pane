import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { KeyEvent } from "@opentui/core";
import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import {
  loadTuiKeybindingsFile,
  resetAllKeybindingOverrides,
  resetCommandKeybindingOverrides,
  unbindKeybindingRule,
  upsertUserKeybindingRule,
} from "../src/runtime/tuiKeybindings.ts";
import type { TuiKeybindingCommand } from "../src/state/keybindingCommands.ts";
import {
  compileKeybindingTable,
  createTuiKeyContext,
  parseTuiKeySequence,
  stepKeySequence,
  type RawUserKeybindingRule,
} from "../src/state/keybindings.ts";

function canonicalChordToKeyEvent(canonical: string): KeyEvent {
  if (canonical === "?") {
    return { name: "/", shift: true, sequence: "?" } as unknown as KeyEvent;
  }
  const parts = canonical.split("+");
  const keyName = parts[parts.length - 1] ?? "";
  const mods = new Set(parts.slice(0, -1));
  return {
    name: keyName === "space" ? " " : keyName,
    ctrl: mods.has("ctrl"),
    super: mods.has("super"),
    option: mods.has("alt"),
    meta: mods.has("alt"),
    shift: mods.has("shift"),
    sequence: keyName.length === 1 && mods.size === 0 ? keyName : "",
  } as unknown as KeyEvent;
}

function executeKeySequence(
  rawKey: string,
  rules: ReadonlyArray<RawUserKeybindingRule>,
): { kind: "command"; command: TuiKeybindingCommand } | { kind: "prefix" } | { kind: "none" } {
  const parsed = parseTuiKeySequence(rawKey, "space", true);
  if (!parsed.ok) return { kind: "none" };
  const { rules: compiled } = compileKeybindingTable(rules, "space", { isMac: true });
  const ctx = createTuiKeyContext(
    { editableFocus: false, normalMode: true, insertMode: false, overlayOpen: false, isMac: true },
    "space",
  );
  let pending: ReadonlyArray<string> = [];
  for (let i = 0; i < parsed.chordKeys.length; i++) {
    const step = stepKeySequence(
      pending,
      canonicalChordToKeyEvent(parsed.chordKeys[i]!),
      compiled,
      ctx,
    );
    if (i < parsed.chordKeys.length - 1) {
      if (step.kind !== "prefix") return { kind: "none" };
      pending = step.pendingChords;
    } else {
      if (step.kind === "command") return { kind: "command", command: step.command };
      if (step.kind === "prefix") return { kind: "prefix" };
      return { kind: "none" };
    }
  }
  return { kind: "none" };
}

type StoreAct =
  | { op: "upsert"; key: string; command: TuiKeybindingCommand }
  | { op: "unbind"; key: string; isDefault: boolean }
  | { op: "reset-command"; command: TuiKeybindingCommand }
  | { op: "reset-all" };

interface StoreReply {
  readonly op: StoreAct["op"];
  readonly ok: boolean;
  readonly key?: string;
  readonly command?: TuiKeybindingCommand;
  readonly resolvedKind?: string;
  readonly resolvedCommand?: string | null;
}

interface StoreApp {
  readonly tmpDir: string;
  readonly filePath: string;
}

interface StoreSnap {
  readonly fileOk: boolean;
  readonly rules: ReadonlyArray<RawUserKeybindingRule>;
}

const storeHost = host<StoreApp, StoreAct, StoreReply, StoreSnap>({
  open() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-tear-kbstore-"));
    const filePath = path.join(tmpDir, "tui-keybindings.json");
    fs.writeFileSync(filePath, "// overrides\n[\n]\n", "utf8");
    return { tmpDir, filePath };
  },
  act(app, a): StoreReply {
    switch (a.op) {
      case "upsert": {
        const res = upsertUserKeybindingRule(
          { key: a.key, command: a.command },
          { filePath: app.filePath },
        );
        const exec = executeKeySequence(a.key, res.rules ?? []);
        return {
          op: a.op,
          ok: res.ok,
          key: a.key,
          command: a.command,
          resolvedKind: exec.kind,
          resolvedCommand: exec.kind === "command" ? exec.command : null,
        };
      }
      case "unbind": {
        const res = unbindKeybindingRule(
          { key: a.key, isDefault: a.isDefault },
          { filePath: app.filePath },
        );
        const exec = executeKeySequence(a.key, res.rules ?? []);
        return {
          op: a.op,
          ok: res.ok,
          key: a.key,
          resolvedKind: exec.kind,
          resolvedCommand: exec.kind === "command" ? exec.command : null,
        };
      }
      case "reset-command": {
        const res = resetCommandKeybindingOverrides(a.command, { filePath: app.filePath });
        return { op: a.op, ok: res.ok, command: a.command };
      }
      case "reset-all": {
        const res = resetAllKeybindingOverrides({ filePath: app.filePath });
        return { op: a.op, ok: res.ok };
      }
    }
  },
  observe(app) {
    const loaded = loadTuiKeybindingsFile({
      filePath: app.filePath,
      allowLegacyMigration: false,
    });
    return {
      fileOk: loaded.ok,
      rules: loaded.rules,
    };
  },
  close(app) {
    try {
      fs.rmSync(app.tmpDir, { recursive: true, force: true });
    } catch {}
  },
});

export const tuiKeybindingsStoreTest = test<StoreAct, undefined, { s: typeof storeHost }>({
  id: "tui-keybindings-store-aliases",
  maxSteps: 10,
  hosts: { s: storeHost },
  choices(): Choice<StoreAct>[] {
    return [
      choice<StoreAct>({ op: "upsert", key: "shift+/", command: "settings.open" }),
      choice<StoreAct>({ op: "upsert", key: "?", command: "diff.toggle" }),
      choice<StoreAct>({ op: "upsert", key: "return", command: "sidebar.toggle" }),
      choice<StoreAct>({ op: "unbind", key: "?", isDefault: true }),
      choice<StoreAct>({ op: "unbind", key: "enter", isDefault: false }),
      choice<StoreAct>({ op: "reset-all" }),
    ];
  },
  act(w, a) {
    w.hosts.s.send(a);
  },
  reply(_w, _sent, reply) {
    const r = reply as StoreReply;
    assert(r.ok, "mutation-ok", `mutation ${r.op} failed`);
    if (r.op === "upsert") {
      assert(
        r.resolvedKind === "command" && r.resolvedCommand === r.command,
        "upsert-rule-takes-effect",
        `after upserting "${r.key}" -> "${r.command}", stepping "${r.key}" resolved to ${r.resolvedKind} (${r.resolvedCommand})`,
      );
    } else if (r.op === "unbind") {
      assert(
        r.resolvedKind !== "command",
        "unbind-suppresses-key-sequence",
        `after unbinding "${r.key}", stepping "${r.key}" still executed "${r.resolvedCommand}"`,
      );
    }
  },
  check(w) {
    assert(w.snapshots.s.fileOk, "jsonc-remains-valid", "tui-keybindings.json became invalid JSONC");
  },
});

export const tuiKeybindingsOrderingTest = test<StoreAct, undefined, { s: typeof storeHost }>({
  id: "tui-keybindings-store-ordering",
  maxSteps: 10,
  hosts: { s: storeHost },
  choices(): Choice<StoreAct>[] {
    return [
      choice<StoreAct>({ op: "upsert", key: "g d", command: "files.toggle" }, 2),
      choice<StoreAct>({ op: "upsert", key: "g d", command: "settings.open" }, 2),
      choice<StoreAct>({ op: "upsert", key: "g", command: "diff.toggle" }),
      choice<StoreAct>({ op: "unbind", key: "g", isDefault: true }, 2),
      choice<StoreAct>({ op: "reset-command", command: "files.toggle" }),
      choice<StoreAct>({ op: "reset-all" }),
    ];
  },
  act(w, a) {
    w.hosts.s.send(a);
  },
  reply(_w, _sent, reply) {
    const r = reply as StoreReply;
    assert(r.ok, "mutation-ok", `mutation ${r.op} failed`);
    if (r.op === "upsert") {
      assert(
        r.resolvedKind === "command" && r.resolvedCommand === r.command,
        "upsert-rule-takes-effect",
        `after upserting "${r.key}" -> "${r.command}", stepping "${r.key}" resolved to ${r.resolvedKind} (${r.resolvedCommand})`,
      );
    } else if (r.op === "unbind") {
      assert(
        r.resolvedKind !== "command",
        "unbind-suppresses-key-sequence",
        `after unbinding "${r.key}", stepping "${r.key}" still executed "${r.resolvedCommand}"`,
      );
    }
  },
  check(w) {
    assert(w.snapshots.s.fileOk, "jsonc-remains-valid", "tui-keybindings.json became invalid JSONC");
  },
});
