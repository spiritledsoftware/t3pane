import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getTuiSettingsPath } from "../src/runtime/paths.ts";
import {
  DEFAULT_TUI_SETTINGS,
  ensureTuiSettingsFile,
  loadTuiSettings,
  saveTuiSettings,
  watchTuiSettings,
} from "../src/runtime/tuiSettings.ts";
import {
  NERD_FONT_ICONS,
  UNICODE_ICONS,
  getFileIcon,
  getIcons,
} from "../src/ui/theme/icons.ts";
import { startLiveTuiSurface } from "./helpers/liveTuiHarness.ts";

describe("~/.t3/userdata/tui-settings.json loader & Nerd Font icons", () => {
  test("resolves default path under ~/.t3/userdata/tui-settings.json", () => {
    const p = getTuiSettingsPath();
    expect(p.endsWith(path.join("userdata", "tui-settings.json"))).toBe(true);
  });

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

  test("returns complete Nerd Font and Unicode icon registries plus language Devicons", () => {
    expect(getIcons(false)).toBe(UNICODE_ICONS);
    expect(getIcons(true)).toBe(NERD_FONT_ICONS);

    // Every Nerd Font icon is non-empty and distinct from Unicode fallback for key symbols
    for (const key of Object.keys(UNICODE_ICONS) as Array<keyof typeof UNICODE_ICONS>) {
      expect(UNICODE_ICONS[key].length).toBeGreaterThan(0);
      expect(NERD_FONT_ICONS[key].length).toBeGreaterThan(0);
    }
    expect(NERD_FONT_ICONS.branch).not.toBe(UNICODE_ICONS.branch);
    expect(NERD_FONT_ICONS.pullRequest).not.toBe(UNICODE_ICONS.pullRequest);
    expect(NERD_FONT_ICONS.settings).not.toBe(UNICODE_ICONS.settings);

    // Devicons for files/dirs when enabled, plain fallback when disabled
    expect(getFileIcon("src/app.ts", false)).toBe(" ");
    expect(getFileIcon("src/", false, true)).toBe("▸");
    expect(getFileIcon("src/app.ts", true)).toBe("\ue628");
    expect(getFileIcon("Cargo.toml", true)).toBe("\ue7a8");
    expect(getFileIcon("README.md", true)).toBe("\uf48a");
    expect(getFileIcon("src/", true, true)).toBe(NERD_FONT_ICONS.folder);
  });

  test("ensureTuiSettingsFile seeds defaults once and watchTuiSettings reloads live edits", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-watch-"));
    const settingsFile = path.join(tmpDir, "tui-settings.json");
    try {
      const seeded = ensureTuiSettingsFile(settingsFile);
      expect(seeded).toEqual(DEFAULT_TUI_SETTINGS);
      expect(fs.existsSync(settingsFile)).toBe(true);

      const seen: Array<boolean> = [];
      const stop = watchTuiSettings((next) => {
        seen.push(next.nerdFontIcons);
      }, settingsFile);

      try {
        // External edit to enable Nerd Font icons
        fs.writeFileSync(settingsFile, `${JSON.stringify({ nerdFontIcons: true }, null, 2)}\n`, "utf8");
        await new Promise((r) => setTimeout(r, 150));

        // Transient malformed write should be ignored without resetting to false
        fs.writeFileSync(settingsFile, "{ invalid json", "utf8");
        await new Promise((r) => setTimeout(r, 100));

        expect(seen).toContain(true);
        expect(seen[seen.length - 1]).toBe(true);
      } finally {
        stop();
      }

      // Calling ensureTuiSettingsFile again preserves valid existing config
      saveTuiSettings({ nerdFontIcons: true }, settingsFile);
      expect(ensureTuiSettingsFile(settingsFile)).toEqual({
        ...DEFAULT_TUI_SETTINGS,
        nerdFontIcons: true,
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("renders Nerd Font glyphs in OpenTUI SidebarSurface and switches reactively when toggled", async () => {
    let settingsFile = "";
    const h = await startLiveTuiSurface({
      isolateHome: true,
      surfaceId: "sidebar",
      cols: 36,
      rows: 30,
      beforeStart: () => {
        settingsFile = getTuiSettingsPath();
        saveTuiSettings({ nerdFontIcons: true }, settingsFile);
      },
    });

    try {
      expect(h.appState.tuiSettings().nerdFontIcons).toBe(true);

      await h.waitFor(
        () =>
          h.getScreen().includes(NERD_FONT_ICONS.brand) &&
          h.getScreen().includes(NERD_FONT_ICONS.settings) &&
          h.getScreen().includes(NERD_FONT_ICONS.pullRequest),
        { description: "SidebarSurface Nerd Font icons" },
      );
      expect(h.getScreen()).toContain(NERD_FONT_ICONS.brand);
      expect(h.getScreen()).toContain(NERD_FONT_ICONS.settings);
      expect(h.getScreen()).toContain(NERD_FONT_ICONS.pullRequest);

      // Toggle back to standard Unicode live and verify re-render + disk write
      h.clearOutput();
      h.appState.updateTuiSettings({ nerdFontIcons: false });
      await h.waitForText(UNICODE_ICONS.settings);
      expect(h.getScreen()).toContain(UNICODE_ICONS.settings);
      expect(loadTuiSettings(settingsFile)).toEqual(DEFAULT_TUI_SETTINGS);
    } finally {
      await h.cleanup();
    }
  });
});
