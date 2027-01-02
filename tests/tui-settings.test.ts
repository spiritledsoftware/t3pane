import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_TUI_SETTINGS,
  loadTuiSettings,
  saveTuiSettings,
} from "../src/runtime/tuiSettings.ts";

describe("~/.t3/userdata/tui-settings.json loader & Nerd Font icons", () => {
  test("loads defaults when file is absent and persists nerdFontIcons while preserving extra keys", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-settings-"));
    const settingsFile = path.join(tmpDir, "tui-settings.json");
    try {
      expect(loadTuiSettings(settingsFile)).toEqual(DEFAULT_TUI_SETTINGS);

      // Write file with extra future setting + snake_case aliases
      fs.writeFileSync(
        settingsFile,
        JSON.stringify(
          {
            nerd_font_icons: true,
            transparent_background: true,
            compact_chrome: "always",
            ansi_colors: true,
            customFutureFlag: 42,
          },
          null,
          2,
        ),
        "utf8",
      );
      expect(loadTuiSettings(settingsFile)).toEqual({
        nerdFontIcons: true,
        transparentBackground: true,
        compactChrome: "always",
        ansiColors: true,
        leaderKey: "space",
      });

      // Save partial patch -> writes canonical camelCase and preserves customFutureFlag
      const saved = saveTuiSettings(
        { nerdFontIcons: false, compactChrome: "auto", ansiColors: false },
        settingsFile,
      );
      expect(saved).toEqual({
        nerdFontIcons: false,
        transparentBackground: true,
        compactChrome: "auto",
        ansiColors: false,
        leaderKey: "space",
      });

      const raw = JSON.parse(fs.readFileSync(settingsFile, "utf8")) as Record<string, unknown>;
      expect(raw.nerdFontIcons).toBe(false);
      expect(raw.transparentBackground).toBe(true);
      expect(raw.compactChrome).toBe("auto");
      expect(raw.ansiColors).toBe(false);
      expect(raw.customFutureFlag).toBe(42);
      expect(raw.nerd_font_icons).toBeUndefined();
      expect(raw.transparent_background).toBeUndefined();
      expect(raw.compact_chrome).toBeUndefined();
      expect(raw.ansi_colors).toBeUndefined();

      // Toggle back on
      expect(saveTuiSettings({ nerdFontIcons: true, transparentBackground: false }, settingsFile)).toEqual({
        ...DEFAULT_TUI_SETTINGS,
        nerdFontIcons: true,
      });
      expect(loadTuiSettings(settingsFile)).toEqual({
        ...DEFAULT_TUI_SETTINGS,
        nerdFontIcons: true,
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("preserves existing Leader Key when saving an invalid Leader Key Chord", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-settings-leader-"));
    const settingsFile = path.join(tmpDir, "tui-settings.json");
    try {
      const initial = saveTuiSettings({ leaderKey: "ctrl+b" }, settingsFile);
      expect(initial.leaderKey).toBe("ctrl+b");

      for (const invalidLeader of ["escape", "", "<leader>", "ctrl+a b"]) {
        const saved = saveTuiSettings({ leaderKey: invalidLeader }, settingsFile);
        expect(saved.leaderKey).toBe("ctrl+b");
        expect(loadTuiSettings(settingsFile)).toEqual(saved);
      }

      // Legacy alias on disk is also preserved when a patch supplies an invalid Leader Key
      fs.writeFileSync(
        settingsFile,
        JSON.stringify({ leader_key: "ctrl+a", futureKey: "keep" }),
        "utf8",
      );
      const afterLegacy = saveTuiSettings({ leaderKey: "escape" }, settingsFile);
      expect(afterLegacy.leaderKey).toBe("ctrl+a");
      expect(loadTuiSettings(settingsFile)).toEqual(afterLegacy);

      const raw = JSON.parse(fs.readFileSync(settingsFile, "utf8")) as Record<string, unknown>;
      expect(raw.leaderKey).toBe("ctrl+a");
      expect(raw.leader_key).toBeUndefined();
      expect(raw.futureKey).toBe("keep");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("preserves existing settings when patch contains explicit undefined or invalid-typed fields", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-settings-undef-"));
    const settingsFile = path.join(tmpDir, "tui-settings.json");
    try {
      fs.writeFileSync(
        settingsFile,
        JSON.stringify(
          {
            nerdFontIcons: true,
            transparentBackground: true,
            compactChrome: "always",
            ansiColors: true,
            leaderKey: "ctrl+b",
            futureSetting: 99,
          },
          null,
          2,
        ),
        "utf8",
      );

      const expectedCustom = {
        nerdFontIcons: true,
        transparentBackground: true,
        compactChrome: "always" as const,
        ansiColors: true,
        leaderKey: "ctrl+b",
      };

      const afterAllUndefined = saveTuiSettings(
        {
          nerdFontIcons: undefined,
          transparentBackground: undefined,
          compactChrome: undefined,
          ansiColors: undefined,
          leaderKey: undefined,
        },
        settingsFile,
      );
      expect(afterAllUndefined).toEqual(expectedCustom);
      expect(loadTuiSettings(settingsFile)).toEqual(expectedCustom);

      const afterMixedPatch = saveTuiSettings(
        {
          nerdFontIcons: undefined,
          transparentBackground: false,
          compactChrome: undefined,
        },
        settingsFile,
      );
      expect(afterMixedPatch).toEqual({
        ...expectedCustom,
        transparentBackground: false,
      });
      expect(loadTuiSettings(settingsFile)).toEqual(afterMixedPatch);

      const afterInvalidTypes = saveTuiSettings(
        {
          nerdFontIcons: "yes",
          transparentBackground: 1,
          compactChrome: "invalid-mode",
          ansiColors: null,
          leaderKey: 42,
        } as unknown as Parameters<typeof saveTuiSettings>[0],
        settingsFile,
      );
      expect(afterInvalidTypes).toEqual(afterMixedPatch);
      expect(loadTuiSettings(settingsFile)).toEqual(afterMixedPatch);

      const raw = JSON.parse(fs.readFileSync(settingsFile, "utf8")) as Record<string, unknown>;
      expect(raw.futureSetting).toBe(99);
      expect(raw.nerdFontIcons).toBe(true);
      expect(raw.transparentBackground).toBe(false);
      expect(raw.compactChrome).toBe("always");
      expect(raw.ansiColors).toBe(true);
      expect(raw.leaderKey).toBe("ctrl+b");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("throws and preserves existing file on malformed JSON or non-ENOENT read errors, while still creating on ENOENT", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-settings-corrupt-"));
    const newFile = path.join(tmpDir, "missing-tui-settings.json");
    const corruptFile = path.join(tmpDir, "corrupt-tui-settings.json");
    const arrayFile = path.join(tmpDir, "array-tui-settings.json");
    const dirAsFile = path.join(tmpDir, "dir-settings.json");
    try {
      // ENOENT: creates new file cleanly
      const created = saveTuiSettings({ nerdFontIcons: true }, newFile);
      expect(created).toEqual({ ...DEFAULT_TUI_SETTINGS, nerdFontIcons: true });
      expect(fs.existsSync(newFile)).toBe(true);

      // Malformed JSON: must throw and NOT overwrite existing contents
      const rawBroken = '{"nerdFontIcons": true, "customFlag": 123';
      fs.writeFileSync(corruptFile, rawBroken, "utf8");
      expect(() => saveTuiSettings({ ansiColors: true }, corruptFile)).toThrow();
      expect(fs.readFileSync(corruptFile, "utf8")).toBe(rawBroken);

      // Non-object JSON: must throw and NOT overwrite existing contents
      fs.writeFileSync(arrayFile, "[1, 2, 3]", "utf8");
      expect(() => saveTuiSettings({ ansiColors: true }, arrayFile)).toThrow(
        /expected an object/i,
      );
      expect(fs.readFileSync(arrayFile, "utf8")).toBe("[1, 2, 3]");

      // Non-ENOENT read error (EISDIR): must throw
      fs.mkdirSync(dirAsFile);
      expect(() => saveTuiSettings({ ansiColors: true }, dirAsFile)).toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
