import fs from "node:fs";
import path from "node:path";
import {
  applyEdits,
  modify,
  parse as parseJsonc,
  printParseErrorCode,
  type ParseError,
} from "jsonc-parser";
import type { TuiKeybindingCommand } from "../state/keybindingCommands.ts";
import type { RawUserKeybindingRule } from "../state/keybindings.ts";
import {
  ensureDir,
  getLegacyUserKeybindingsPath,
  getTuiKeybindingsPath,
  writeFileAtomicSecure,
} from "./paths.ts";

export interface LoadKeybindingsResult {
  readonly ok: boolean;
  readonly rules: ReadonlyArray<RawUserKeybindingRule>;
  readonly error?: string;
  readonly migratedFromLegacy?: boolean;
}

export interface KeybindingMutationResult {
  readonly ok: boolean;
  readonly rules?: ReadonlyArray<RawUserKeybindingRule>;
  readonly error?: string;
}

const JSONC_FORMAT_OPTIONS = {
  tabSize: 2,
  insertSpaces: true,
  eol: "\n",
} as const;

const STARTER_KEYBINDINGS_TEMPLATE = `// t3pane keybinding overrides (JSONC — comments & trailing commas supported).
// Rules layer on top of defaults (last match wins).
// Use "<leader>" to reference leaderKey from tui-settings.json, and "command": null to unbind.
[
]
`;

function parseKeybindingsJsoncText(text: string): {
  readonly ok: boolean;
  readonly rules: ReadonlyArray<RawUserKeybindingRule>;
  readonly error?: string;
} {
  const cleaned = text.replace(/^\uFEFF/, "");
  const errors: ParseError[] = [];
  const parsed = parseJsonc(cleaned, errors, {
    allowTrailingComma: true,
    disallowComments: false,
  }) as unknown;

  if (errors.length > 0) {
    const first = errors[0]!;
    return {
      ok: false,
      rules: [],
      error: `JSONC syntax error (${printParseErrorCode(first.error)}) at offset ${first.offset}`,
    };
  }
  if (!Array.isArray(parsed)) {
    return {
      ok: false,
      rules: [],
      error: "tui-keybindings.json root must be a JSON array",
    };
  }
  return {
    ok: true,
    rules: parsed as ReadonlyArray<RawUserKeybindingRule>,
  };
}

export function loadTuiKeybindingsFile(options?: {
  readonly filePath?: string;
  readonly legacyPath?: string;
}): LoadKeybindingsResult {
  const filePath = options?.filePath ?? getTuiKeybindingsPath();
  const legacyPath = options?.legacyPath ?? getLegacyUserKeybindingsPath();

  if (!fs.existsSync(filePath)) {
    if (legacyPath && fs.existsSync(legacyPath)) {
      try {
        const legacyText = fs.readFileSync(legacyPath, "utf8");
        const parsedLegacy = parseKeybindingsJsoncText(legacyText);
        if (parsedLegacy.ok && parsedLegacy.rules.length > 0) {
          writeFileAtomicSecure(filePath, legacyText.endsWith("\n") ? legacyText : `${legacyText}\n`, 0o600);
          return {
            ok: true,
            rules: parsedLegacy.rules,
            migratedFromLegacy: true,
          };
        }
      } catch {
        // Ignore unreadable legacy file and proceed with empty overrides
      }
    }
    return { ok: true, rules: [] };
  }

  try {
    const text = fs.readFileSync(filePath, "utf8");
    const parsed = parseKeybindingsJsoncText(text);
    return parsed;
  } catch (err) {
    return {
      ok: false,
      rules: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function ensureKeybindingsStarterFile(filePath = getTuiKeybindingsPath()): string {
  if (!fs.existsSync(filePath)) {
    writeFileAtomicSecure(filePath, STARTER_KEYBINDINGS_TEMPLATE, 0o600);
  }
  return filePath;
}

function readExistingForMutation(filePath: string):
  | { readonly ok: true; readonly text: string; readonly rules: ReadonlyArray<RawUserKeybindingRule> }
  | { readonly ok: false; readonly error: string } {
  if (!fs.existsSync(filePath)) {
    return { ok: true, text: "[]\n", rules: [] };
  }
  try {
    const text = fs.readFileSync(filePath, "utf8");
    const parsed = parseKeybindingsJsoncText(text);
    if (!parsed.ok) {
      return {
        ok: false,
        error: `${parsed.error ?? "Invalid JSONC"}. Fix syntax in ${filePath} (press e) or Shift+R to reset.`,
      };
    }
    return { ok: true, text, rules: parsed.rules };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function formatRuleObject(rule: RawUserKeybindingRule): Record<string, unknown> {
  const out: Record<string, unknown> = {
    key: rule.key.trim(),
    command: rule.command,
  };
  if (rule.when && rule.when.trim()) {
    out.when = rule.when.trim();
  }
  return out;
}

function sameRuleSlot(a: RawUserKeybindingRule, b: { key: string; when?: string }): boolean {
  return (
    typeof a.key === "string" &&
    a.key.trim().toLowerCase() === b.key.trim().toLowerCase() &&
    (a.when?.trim() ?? "") === (b.when?.trim() ?? "")
  );
}

/**
 * Adds or updates a rule in `tui-keybindings.json` while preserving JSONC comments and formatting.
 * Optionally tombstones an old default binding slot in the same write (used by Settings UI rebind).
 */
export function upsertUserKeybindingRule(
  rule: RawUserKeybindingRule,
  options?: {
    readonly filePath?: string;
    readonly replaceSlot?: { readonly key: string; readonly when?: string; readonly isDefault: boolean };
  },
): KeybindingMutationResult {
  const filePath = options?.filePath ?? getTuiKeybindingsPath();
  const state = readExistingForMutation(filePath);
  if (!state.ok) return { ok: false, error: state.error };

  let text = state.text;
  let currentRules = [...state.rules];

  const applyEdit = (jsonPath: Array<string | number>, value: unknown) => {
    const edits = modify(text, jsonPath, value, { formattingOptions: JSONC_FORMAT_OPTIONS });
    text = applyEdits(text, edits);
    const reparsed = parseKeybindingsJsoncText(text);
    if (reparsed.ok) {
      currentRules = [...reparsed.rules];
    }
  };

  if (options?.replaceSlot) {
    const slot = options.replaceSlot;
    // Remove any existing user entries on the replaced slot (reverse order so indices stay valid)
    for (let i = currentRules.length - 1; i >= 0; i--) {
      if (sameRuleSlot(currentRules[i]!, slot)) {
        applyEdit([i], undefined);
      }
    }
    if (slot.isDefault && !sameRuleSlot(rule, slot)) {
      const tombstone = formatRuleObject({ key: slot.key, command: null, when: slot.when });
      applyEdit([currentRules.length], tombstone);
    }
  }

  // Replace existing user entry on the new rule's exact slot, or append
  const existingIdx = currentRules.findIndex((r) => sameRuleSlot(r, rule));
  const formatted = formatRuleObject(rule);
  if (existingIdx >= 0) {
    applyEdit([existingIdx], formatted);
  } else {
    applyEdit([currentRules.length], formatted);
  }

  const finalText = text.endsWith("\n") ? text : `${text}\n`;
  writeFileAtomicSecure(filePath, finalText, 0o600);
  return { ok: true, rules: currentRules };
}

export function unbindKeybindingRule(
  target: { readonly key: string; readonly when?: string; readonly isDefault?: boolean },
  options?: { readonly filePath?: string },
): KeybindingMutationResult {
  const filePath = options?.filePath ?? getTuiKeybindingsPath();
  const state = readExistingForMutation(filePath);
  if (!state.ok) return { ok: false, error: state.error };

  let text = state.text;
  let currentRules = [...state.rules];

  const applyEdit = (jsonPath: Array<string | number>, value: unknown) => {
    const edits = modify(text, jsonPath, value, { formattingOptions: JSONC_FORMAT_OPTIONS });
    text = applyEdits(text, edits);
    const reparsed = parseKeybindingsJsoncText(text);
    if (reparsed.ok) currentRules = [...reparsed.rules];
  };

  for (let i = currentRules.length - 1; i >= 0; i--) {
    if (sameRuleSlot(currentRules[i]!, target)) {
      applyEdit([i], undefined);
    }
  }

  if (target.isDefault !== false) {
    const tombstone = formatRuleObject({ key: target.key, command: null, when: target.when });
    applyEdit([currentRules.length], tombstone);
  }

  const finalText = text.endsWith("\n") ? text : `${text}\n`;
  writeFileAtomicSecure(filePath, finalText, 0o600);
  return { ok: true, rules: currentRules };
}

export function resetCommandKeybindingOverrides(
  command: TuiKeybindingCommand,
  options?: { readonly filePath?: string; readonly alsoRemoveSlot?: { readonly key: string; readonly when?: string } },
): KeybindingMutationResult {
  const filePath = options?.filePath ?? getTuiKeybindingsPath();
  if (!fs.existsSync(filePath)) return { ok: true, rules: [] };

  const state = readExistingForMutation(filePath);
  if (!state.ok) return { ok: false, error: state.error };

  let text = state.text;
  let currentRules = [...state.rules];

  for (let i = currentRules.length - 1; i >= 0; i--) {
    const r = currentRules[i]!;
    const matchesCmd = r.command === command;
    const matchesSlot = options?.alsoRemoveSlot ? sameRuleSlot(r, options.alsoRemoveSlot) : false;
    if (matchesCmd || matchesSlot) {
      const edits = modify(text, [i], undefined, { formattingOptions: JSONC_FORMAT_OPTIONS });
      text = applyEdits(text, edits);
      const reparsed = parseKeybindingsJsoncText(text);
      if (reparsed.ok) currentRules = [...reparsed.rules];
    }
  }

  const finalText = text.endsWith("\n") ? text : `${text}\n`;
  writeFileAtomicSecure(filePath, finalText, 0o600);
  return { ok: true, rules: currentRules };
}

export function resetAllKeybindingOverrides(options?: {
  readonly filePath?: string;
}): KeybindingMutationResult {
  const filePath = options?.filePath ?? getTuiKeybindingsPath();
  writeFileAtomicSecure(filePath, "[]\n", 0o600);
  return { ok: true, rules: [] };
}

export function watchTuiKeybindings(
  onReload: (result: LoadKeybindingsResult) => void,
  options?: {
    readonly filePath?: string;
    readonly legacyPath?: string;
    readonly debounceMs?: number;
  },
): () => void {
  const filePath = options?.filePath ?? getTuiKeybindingsPath();
  const legacyPath = options?.legacyPath ?? getLegacyUserKeybindingsPath();
  const debounceMs = options?.debounceMs ?? 300;
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);

  try {
    ensureDir(dir);
  } catch {
    return () => {};
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastSnapshot = "";
  const initial = loadTuiKeybindingsFile({ filePath, legacyPath });
  lastSnapshot = JSON.stringify(initial);

  const scheduleReload = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const next = loadTuiKeybindingsFile({ filePath, legacyPath });
      const snap = JSON.stringify(next);
      if (snap !== lastSnapshot) {
        lastSnapshot = snap;
        onReload(next);
      }
    }, debounceMs);
    timer.unref?.();
  };

  try {
    const watcher = fs.watch(dir, (_eventType, filename) => {
      const name = filename?.toString();
      if (!name || name === base || name.startsWith(`${base}.`)) {
        scheduleReload();
      }
    });
    watcher.unref?.();
    return () => {
      if (timer) clearTimeout(timer);
      try {
        watcher.close();
      } catch {}
    };
  } catch {
    return () => {};
  }
}
