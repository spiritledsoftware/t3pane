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
import {
  DEFAULT_TUI_KEYBINDINGS,
  chordToCanonicalString,
  parseTuiChord,
  type RawUserKeybindingRule,
} from "../state/keybindings.ts";
import {
  ensureDir,
  getLegacyUserKeybindingsPath,
  getTuiKeybindingsPath,
  writeFileAtomicSecure,
} from "./paths.ts";

export interface KeybindingSlot {
  readonly key: string;
  readonly when?: string;
  readonly isDefault?: boolean;
}

export interface LoadKeybindingsResult {
  readonly ok: boolean;
  readonly rules: ReadonlyArray<RawUserKeybindingRule>;
  readonly error?: string;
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

function isRuleObject(value: unknown): value is RawUserKeybindingRule {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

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
  readonly allowLegacyMigration?: boolean;
}): LoadKeybindingsResult {
  const filePath = options?.filePath ?? getTuiKeybindingsPath();
  const legacyPath = options?.legacyPath ?? getLegacyUserKeybindingsPath();
  const allowLegacyMigration = options?.allowLegacyMigration ?? true;

  if (!fs.existsSync(filePath)) {
    if (allowLegacyMigration && legacyPath && fs.existsSync(legacyPath)) {
      try {
        const legacyText = fs.readFileSync(legacyPath, "utf8");
        const parsedLegacy = parseKeybindingsJsoncText(legacyText);
        if (parsedLegacy.ok && parsedLegacy.rules.length > 0) {
          writeFileAtomicSecure(
            filePath,
            legacyText.endsWith("\n") ? legacyText : `${legacyText}\n`,
            0o600,
          );
          return {
            ok: true,
            rules: parsedLegacy.rules,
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
    return parseKeybindingsJsoncText(text);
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

function canonicalizeSlotKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (!trimmed) return "";
  const tokens = trimmed.split(/\s+/);
  const canonicalTokens: string[] = [];
  for (const token of tokens) {
    if (token.toLowerCase() === "<leader>") {
      canonicalTokens.push("<leader>");
      continue;
    }
    const parsed = parseTuiChord(token);
    if (parsed) {
      canonicalTokens.push(chordToCanonicalString(parsed));
    } else {
      const normalizedRaw = /^[A-Z]$/.test(token) ? token : token.toLowerCase();
      canonicalTokens.push(`raw:${normalizedRaw}`);
    }
  }
  return canonicalTokens.join(" ");
}

function normalizeSlotWhen(when: unknown): string {
  if (typeof when !== "string") return "";
  return when.trim().replace(/\s+/g, " ");
}

function sameRuleSlot(a: unknown, b: { readonly key: string; readonly when?: string }): boolean {
  if (!isRuleObject(a) || typeof a.key !== "string") return false;
  return (
    canonicalizeSlotKey(a.key) === canonicalizeSlotKey(b.key) &&
    normalizeSlotWhen(a.when) === normalizeSlotWhen(b.when)
  );
}

function mutateKeybindingsFile(
  filePath: string,
  mutator: (ctx: {
    readonly getRules: () => ReadonlyArray<RawUserKeybindingRule>;
    readonly applyEdit: (jsonPath: Array<string | number>, value: unknown) => void;
  }) => void,
): KeybindingMutationResult {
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

  mutator({
    getRules: () => currentRules,
    applyEdit,
  });

  const finalText = text.endsWith("\n") ? text : `${text}\n`;
  writeFileAtomicSecure(filePath, finalText, 0o600);
  return { ok: true, rules: currentRules };
}

/**
 * Adds or updates a Keybinding Rule in `tui-keybindings.json` while preserving JSONC comments and
 * formatting. Moves an existing matching slot to the end so last-rule-wins evaluation takes effect
 * immediately, and optionally tombstones a replaced default slot in the same write.
 */
export function upsertUserKeybindingRule(
  rule: RawUserKeybindingRule,
  options?: {
    readonly filePath?: string;
    readonly replaceSlot?: KeybindingSlot;
  },
): KeybindingMutationResult {
  const filePath = options?.filePath ?? getTuiKeybindingsPath();
  return mutateKeybindingsFile(filePath, ({ getRules, applyEdit }) => {
    if (options?.replaceSlot && !sameRuleSlot(rule, options.replaceSlot)) {
      const slot = options.replaceSlot;
      const rules = getRules();
      for (let i = rules.length - 1; i >= 0; i--) {
        if (sameRuleSlot(rules[i], slot)) {
          applyEdit([i], undefined);
        }
      }
      if (slot.isDefault) {
        const tombstone = formatRuleObject({ key: slot.key, command: null, when: slot.when });
        applyEdit([getRules().length], tombstone);
      }
    }

    const rulesAfterReplace = getRules();
    const matchingIndices: number[] = [];
    for (let i = 0; i < rulesAfterReplace.length; i++) {
      if (sameRuleSlot(rulesAfterReplace[i], rule)) {
        matchingIndices.push(i);
      }
    }

    const formatted = formatRuleObject(rule);
    if (matchingIndices.length === 1 && matchingIndices[0] === rulesAfterReplace.length - 1) {
      applyEdit([matchingIndices[0]!], formatted);
      return;
    }

    for (let i = matchingIndices.length - 1; i >= 0; i--) {
      applyEdit([matchingIndices[i]!], undefined);
    }
    applyEdit([getRules().length], formatted);
  });
}

export function unbindKeybindingRule(
  target: KeybindingSlot,
  options?: { readonly filePath?: string },
): KeybindingMutationResult {
  const filePath = options?.filePath ?? getTuiKeybindingsPath();
  return mutateKeybindingsFile(filePath, ({ getRules, applyEdit }) => {
    const rules = getRules();
    for (let i = rules.length - 1; i >= 0; i--) {
      if (sameRuleSlot(rules[i], target)) {
        applyEdit([i], undefined);
      }
    }
    if (target.isDefault !== false) {
      const tombstone = formatRuleObject({ key: target.key, command: null, when: target.when });
      applyEdit([getRules().length], tombstone);
    }
  });
}

export function resetCommandKeybindingOverrides(
  command: TuiKeybindingCommand | null,
  options?: { readonly filePath?: string; readonly alsoRemoveSlot?: KeybindingSlot },
): KeybindingMutationResult {
  const filePath = options?.filePath ?? getTuiKeybindingsPath();
  if (!fs.existsSync(filePath)) return { ok: true, rules: [] };

  const defaultSlotsForCommand =
    command === null
      ? []
      : DEFAULT_TUI_KEYBINDINGS.filter((r) => r.command === command).map((r) => ({
          key: r.key,
          when: r.when,
        }));

  return mutateKeybindingsFile(filePath, ({ getRules, applyEdit }) => {
    const rules = getRules();
    for (let i = rules.length - 1; i >= 0; i--) {
      const r = rules[i];
      if (!isRuleObject(r)) continue;
      const matchesCmd = command !== null && r.command === command;
      const matchesSlot = options?.alsoRemoveSlot ? sameRuleSlot(r, options.alsoRemoveSlot) : false;
      const matchesDefaultTombstone =
        r.command === null && defaultSlotsForCommand.some((slot) => sameRuleSlot(r, slot));
      if (matchesCmd || matchesSlot || matchesDefaultTombstone) {
        applyEdit([i], undefined);
      }
    }
  });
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
  const initial = loadTuiKeybindingsFile({
    filePath,
    legacyPath,
    allowLegacyMigration: false,
  });
  lastSnapshot = JSON.stringify(initial);

  const scheduleReload = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      // Never re-run one-time legacy migration on reload (allows external delete to reset cleanly)
      const next = loadTuiKeybindingsFile({
        filePath,
        legacyPath,
        allowLegacyMigration: false,
      });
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
