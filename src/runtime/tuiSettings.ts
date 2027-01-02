import fs from "node:fs";
import path from "node:path";
import { DEFAULT_LEADER_KEY, validateLeaderKeyChord } from "../state/keybindings.ts";
import { getTuiSettingsPath, writeFileAtomicSecure } from "./paths.ts";

export type CompactChromeMode = "auto" | "always" | "never";

export interface TuiSettings {
  readonly nerdFontIcons: boolean;
  readonly transparentBackground: boolean;
  readonly compactChrome: CompactChromeMode;
  readonly ansiColors: boolean;
  readonly leaderKey: string;
}

export const DEFAULT_TUI_SETTINGS: TuiSettings = {
  nerdFontIcons: false,
  transparentBackground: false,
  compactChrome: "auto",
  ansiColors: false,
  leaderKey: DEFAULT_LEADER_KEY,
};

function parseCompactChromeValue(raw: unknown): CompactChromeMode | null {
  if (raw === "auto" || raw === "always" || raw === "never") return raw;
  if (raw === true) return "always";
  if (raw === false) return "never";
  return null;
}

function parseCompactChrome(raw: unknown): CompactChromeMode {
  return parseCompactChromeValue(raw) ?? DEFAULT_TUI_SETTINGS.compactChrome;
}

function parseLeaderKey(raw: unknown): string {
  return validateLeaderKeyChord(raw) ?? DEFAULT_TUI_SETTINGS.leaderKey;
}

function parseTuiSettingsObject(raw: unknown): TuiSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return DEFAULT_TUI_SETTINGS;
  }
  const obj = raw as Record<string, unknown>;
  const rawNerd =
    obj.nerdFontIcons ?? obj.nerd_font_icons ?? obj.nerdFonts ?? obj.nerd_fonts;
  const rawTransparent =
    obj.transparentBackground ??
    obj.transparent_background ??
    obj.transparent ??
    obj.transparentBg;
  const rawCompact = obj.compactChrome ?? obj.compact_chrome;
  const rawAnsi = obj.ansiColors ?? obj.ansi_colors ?? obj.ansiPalette;
  const rawLeader = obj.leaderKey ?? obj.leader_key ?? obj.leader;

  return {
    nerdFontIcons: typeof rawNerd === "boolean" ? rawNerd : DEFAULT_TUI_SETTINGS.nerdFontIcons,
    transparentBackground:
      typeof rawTransparent === "boolean"
        ? rawTransparent
        : DEFAULT_TUI_SETTINGS.transparentBackground,
    compactChrome: parseCompactChrome(rawCompact),
    ansiColors: typeof rawAnsi === "boolean" ? rawAnsi : DEFAULT_TUI_SETTINGS.ansiColors,
    leaderKey: parseLeaderKey(rawLeader),
  };
}

export function loadTuiSettings(filePath = getTuiSettingsPath()): TuiSettings {
  if (!fs.existsSync(filePath)) return DEFAULT_TUI_SETTINGS;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    return parseTuiSettingsObject(parsed);
  } catch {
    return DEFAULT_TUI_SETTINGS;
  }
}

/**
 * Ensures `~/.t3/userdata/tui-settings.json` exists with defaults on first launch
 * without overwriting an existing user config.
 */
export function ensureTuiSettingsFile(filePath = getTuiSettingsPath()): TuiSettings {
  if (!fs.existsSync(filePath)) {
    try {
      writeFileAtomicSecure(
        filePath,
        `${JSON.stringify(DEFAULT_TUI_SETTINGS, null, 2)}\n`,
        0o600,
      );
    } catch {
      return DEFAULT_TUI_SETTINGS;
    }
    return DEFAULT_TUI_SETTINGS;
  }
  return loadTuiSettings(filePath);
}

export function mergeTuiSettings(
  current: TuiSettings,
  patch: Partial<TuiSettings>,
): TuiSettings {
  return {
    nerdFontIcons:
      typeof patch.nerdFontIcons === "boolean"
        ? patch.nerdFontIcons
        : current.nerdFontIcons,
    transparentBackground:
      typeof patch.transparentBackground === "boolean"
        ? patch.transparentBackground
        : current.transparentBackground,
    compactChrome:
      parseCompactChromeValue(patch.compactChrome) ?? current.compactChrome,
    ansiColors:
      typeof patch.ansiColors === "boolean"
        ? patch.ansiColors
        : current.ansiColors,
    leaderKey: validateLeaderKeyChord(patch.leaderKey) ?? current.leaderKey,
  };
}

export function saveTuiSettings(
  patch: Partial<TuiSettings>,
  filePath = getTuiSettingsPath(),
): TuiSettings {
  let existingObj: Record<string, unknown> = {};
  let rawContent: string | null = null;
  try {
    rawContent = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
      throw err;
    }
  }
  if (rawContent !== null) {
    const parsed = JSON.parse(rawContent) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`Invalid TUI settings JSON in ${filePath}: expected an object`);
    }
    existingObj = { ...(parsed as Record<string, unknown>) };
  }

  const current = parseTuiSettingsObject(existingObj);
  const next = mergeTuiSettings(current, patch);

  // Preserve any unknown future keys while writing canonical camelCase fields
  delete existingObj.nerd_font_icons;
  delete existingObj.nerdFonts;
  delete existingObj.nerd_fonts;
  delete existingObj.transparent_background;
  delete existingObj.transparent;
  delete existingObj.transparentBg;
  delete existingObj.compact_chrome;
  delete existingObj.ansi_colors;
  delete existingObj.ansiPalette;
  delete existingObj.leader_key;
  delete existingObj.leader;

  const toWrite = {
    ...existingObj,
    nerdFontIcons: next.nerdFontIcons,
    transparentBackground: next.transparentBackground,
    compactChrome: next.compactChrome,
    ansiColors: next.ansiColors,
    leaderKey: next.leaderKey,
  };

  writeFileAtomicSecure(filePath, `${JSON.stringify(toWrite, null, 2)}\n`, 0o600);
  return next;
}

/**
 * Watches `~/.t3/userdata/tui-settings.json` so manual edits apply live without restart.
 */
export function watchTuiSettings(
  onChange: (next: TuiSettings) => void,
  filePath = getTuiSettingsPath(),
): () => void {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  if (!fs.existsSync(dir)) return () => {};

  let lastJson = "";
  const emitIfChanged = () => {
    let loaded: TuiSettings;
    if (!fs.existsSync(filePath)) {
      loaded = DEFAULT_TUI_SETTINGS;
    } else {
      try {
        const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
        loaded = parseTuiSettingsObject(parsed);
      } catch {
        // Ignore transient mid-save truncated JSON while an external editor writes the file.
        return;
      }
    }
    const serialized = JSON.stringify(loaded);
    if (serialized !== lastJson) {
      lastJson = serialized;
      onChange(loaded);
    }
  };
  lastJson = JSON.stringify(loadTuiSettings(filePath));

  try {
    const watcher = fs.watch(dir, (_eventType, filename) => {
      const name = filename?.toString();
      if (!name || name === base || name.startsWith(`${base}.`)) {
        emitIfChanged();
      }
    });
    watcher.unref?.();
    return () => {
      try {
        watcher.close();
      } catch {}
    };
  } catch {
    return () => {};
  }
}
