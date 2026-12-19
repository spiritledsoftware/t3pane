import fs from "node:fs";
import path from "node:path";
import { getTuiSettingsPath, writeFileAtomicSecure } from "./paths.ts";

export interface TuiSettings {
  readonly nerdFontIcons: boolean;
}

export const DEFAULT_TUI_SETTINGS: TuiSettings = {
  nerdFontIcons: false,
};

function parseTuiSettingsObject(raw: unknown): TuiSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return DEFAULT_TUI_SETTINGS;
  }
  const obj = raw as Record<string, unknown>;
  const rawNerd =
    obj.nerdFontIcons ?? obj.nerd_font_icons ?? obj.nerdFonts ?? obj.nerd_fonts;
  return {
    nerdFontIcons: typeof rawNerd === "boolean" ? rawNerd : DEFAULT_TUI_SETTINGS.nerdFontIcons,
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

export function saveTuiSettings(
  patch: Partial<TuiSettings>,
  filePath = getTuiSettingsPath(),
): TuiSettings {
  let existingObj: Record<string, unknown> = {};
  if (fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        existingObj = { ...(parsed as Record<string, unknown>) };
      }
    } catch {}
  }

  const current = parseTuiSettingsObject(existingObj);
  const next: TuiSettings = {
    ...current,
    ...patch,
  };

  // Preserve any unknown future keys while writing canonical camelCase fields
  delete existingObj.nerd_font_icons;
  delete existingObj.nerdFonts;
  delete existingObj.nerd_fonts;
  const toWrite = {
    ...existingObj,
    nerdFontIcons: next.nerdFontIcons,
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
