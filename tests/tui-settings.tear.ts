import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import {
  ensureTuiSettingsFile,
  loadTuiSettings,
  saveTuiSettings,
  type CompactChromeMode,
  type TuiSettings,
} from "../src/runtime/tuiSettings.ts";

type SettingsAct =
  | { op: "ensure" }
  | { op: "save-nerd"; value: boolean }
  | { op: "save-leader"; leaderKey: string }
  | { op: "save-undefined-patch" }
  | { op: "save-invalid-types" }
  | { op: "write-legacy-with-extra" }
  | { op: "save-compact"; value: CompactChromeMode };

interface SettingsReply {
  readonly op: SettingsAct["op"];
  readonly before: TuiSettings;
  readonly returned: TuiSettings;
  readonly reloaded: TuiSettings;
  readonly rawUnknownPreserved: boolean;
  readonly rawLegacyCleared: boolean;
}

interface SettingsApp {
  readonly tmpDir: string;
  readonly filePath: string;
}

const INVALID_LEADERS = new Set(["escape", "", "<leader>"]);

const settingsHost = host<SettingsApp, SettingsAct, SettingsReply, TuiSettings>({
  open() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-tear-settings-"));
    const filePath = path.join(tmpDir, "tui-settings.json");
    return { tmpDir, filePath };
  },
  act(app, a): SettingsReply {
    const before = loadTuiSettings(app.filePath);
    const hadExtraBefore = (() => {
      if (!fs.existsSync(app.filePath)) return false;
      try {
        const obj = JSON.parse(fs.readFileSync(app.filePath, "utf8")) as Record<string, unknown>;
        return obj.futureKey === 42;
      } catch {
        return false;
      }
    })();

    let returned: TuiSettings;
    switch (a.op) {
      case "ensure":
        returned = ensureTuiSettingsFile(app.filePath);
        break;
      case "save-nerd":
        returned = saveTuiSettings({ nerdFontIcons: a.value }, app.filePath);
        break;
      case "save-leader":
        returned = saveTuiSettings({ leaderKey: a.leaderKey }, app.filePath);
        break;
      case "save-undefined-patch":
        returned = saveTuiSettings(
          {
            nerdFontIcons: undefined,
            transparentBackground: true,
            compactChrome: undefined,
            ansiColors: undefined,
            leaderKey: undefined,
          },
          app.filePath,
        );
        break;
      case "save-invalid-types":
        returned = saveTuiSettings(
          {
            nerdFontIcons: "yes",
            transparentBackground: 1,
            compactChrome: "bogus",
            ansiColors: null,
            leaderKey: 123,
          } as unknown as Partial<TuiSettings>,
          app.filePath,
        );
        break;
      case "write-legacy-with-extra":
        fs.writeFileSync(
          app.filePath,
          JSON.stringify({ nerd_font_icons: true, leader_key: "ctrl+b", futureKey: 42 }),
          "utf8",
        );
        returned = loadTuiSettings(app.filePath);
        break;
      case "save-compact":
        returned = saveTuiSettings({ compactChrome: a.value }, app.filePath);
        break;
    }

    const reloaded = loadTuiSettings(app.filePath);
    let rawObj: Record<string, unknown> | null = null;
    try {
      rawObj = JSON.parse(fs.readFileSync(app.filePath, "utf8")) as Record<string, unknown>;
    } catch {
      rawObj = null;
    }

    const rawUnknownPreserved = !hadExtraBefore || rawObj?.futureKey === 42;
    const isSaveOp = a.op !== "ensure" && a.op !== "write-legacy-with-extra";
    const rawLegacyCleared =
      !isSaveOp ||
      (rawObj !== null &&
        rawObj.nerd_font_icons === undefined &&
        rawObj.leader_key === undefined);

    return {
      op: a.op,
      before,
      returned,
      reloaded,
      rawUnknownPreserved,
      rawLegacyCleared,
    };
  },
  observe(app) {
    return loadTuiSettings(app.filePath);
  },
  close(app) {
    try {
      fs.rmSync(app.tmpDir, { recursive: true, force: true });
    } catch {}
  },
});

export default test<SettingsAct, undefined, { st: typeof settingsHost }>({
  id: "tui-settings-persistence",
  maxSteps: 10,
  hosts: { st: settingsHost },
  choices(): Choice<SettingsAct>[] {
    return [
      choice<SettingsAct>({ op: "ensure" }),
      choice<SettingsAct>({ op: "save-nerd", value: true }, 2),
      choice<SettingsAct>({ op: "save-nerd", value: false }),
      choice<SettingsAct>({ op: "save-leader", leaderKey: "ctrl+b" }, 2),
      choice<SettingsAct>({ op: "save-leader", leaderKey: "escape" }),
      choice<SettingsAct>({ op: "save-leader", leaderKey: "<leader>" }),
      choice<SettingsAct>({ op: "save-undefined-patch" }, 2),
      choice<SettingsAct>({ op: "save-invalid-types" }),
      choice<SettingsAct>({ op: "write-legacy-with-extra" }),
      choice<SettingsAct>({ op: "save-compact", value: "always" }),
      choice<SettingsAct>({ op: "save-compact", value: "never" }),
    ];
  },
  act(w, a) {
    w.hosts.st.send(a);
  },
  reply(_w, sent, reply) {
    const r = reply as SettingsReply;
    expect(r.reloaded, "save-roundtrips-load").toEqual(r.returned);
    assert(r.rawUnknownPreserved, "unknown-keys-preserved", "unknown futureKey was dropped on save");
    assert(r.rawLegacyCleared, "legacy-keys-cleared", "legacy alias keys remained after save");
    if (sent.action.op === "save-undefined-patch") {
      expect(r.returned.nerdFontIcons, "undefined-patch-preserves-nerd-font").toEqual(
        r.before.nerdFontIcons,
      );
      expect(r.returned.compactChrome, "undefined-patch-preserves-compact-chrome").toEqual(
        r.before.compactChrome,
      );
      expect(r.returned.ansiColors, "undefined-patch-preserves-ansi-colors").toEqual(
        r.before.ansiColors,
      );
      expect(r.returned.leaderKey, "undefined-patch-preserves-leader-key").toEqual(
        r.before.leaderKey,
      );
      expect(r.returned.transparentBackground, "undefined-patch-applies-defined-field").toEqual(
        true,
      );
    }
    if (sent.action.op === "save-invalid-types") {
      expect(r.returned, "invalid-types-preserve-current").toEqual(r.before);
    }
    if (sent.action.op === "save-leader" && INVALID_LEADERS.has(sent.action.leaderKey)) {
      expect(r.returned.leaderKey, "invalid-leader-preserves-current").toEqual(r.before.leaderKey);
    }
  },
});
