import type { KeyEvent } from "@opentui/core";
import type { KeybindingShortcut, KeybindingWhenNode } from "@t3tools/contracts";
import {
  US_SHIFTED_TO_UNSHIFTED_KEYS,
  parseKeybindingShortcut,
  parseKeybindingWhenExpression,
} from "@t3tools/shared/keybindings";
import type { MuxProviderName } from "../mux/types.ts";
import {
  getCommandMetadata,
  isValidTuiKeybindingCommand,
  type TuiKeybindingCommand,
} from "./keybindingCommands.ts";

export type TuiCommandId = TuiKeybindingCommand;

export const MAX_SEQUENCE_LENGTH = 4;
export const DEFAULT_LEADER_KEY = "space";

export interface RawUserKeybindingRule {
  readonly key: string;
  readonly command: TuiKeybindingCommand | null;
  readonly when?: string;
}

export interface KeybindingDiagnostic {
  readonly index?: number;
  readonly message: string;
  readonly rawKey?: string;
  readonly rawCommand?: unknown;
}

export interface CompiledKeybindingRule {
  readonly index: number;
  readonly origin: "default" | "user";
  readonly rawKey: string;
  readonly canonicalKey: string;
  readonly chordKeys: ReadonlyArray<string>;
  readonly usesLeader: boolean;
  readonly command: TuiKeybindingCommand | null;
  readonly when?: string;
  readonly whenAst?: KeybindingWhenNode;
}

export interface TuiKeyContextInput {
  readonly editableFocus?: boolean;
  readonly composerFocus?: boolean;
  readonly composerEmpty?: boolean;
  readonly composerMenuOpen?: boolean;
  readonly terminalFocus?: boolean;
  readonly terminalOpen?: boolean;
  readonly previewFocus?: boolean;
  readonly previewOpen?: boolean;
  readonly rightPanelOpen?: boolean;
  readonly turnRunning?: boolean;
  readonly draftThreadRoute?: boolean;
  readonly modelPickerOpen?: boolean;
  readonly usagePageOpen?: boolean;
  readonly isMac?: boolean;
  readonly normalMode?: boolean;
  readonly insertMode?: boolean;
  readonly overlayOpen?: boolean;
  readonly detailsFocus?: boolean;
  readonly threadFocus?: boolean;
  readonly sidebarFocus?: boolean;
  readonly diffFocus?: boolean;
  readonly filesFocus?: boolean;
  readonly settingsFocus?: boolean;
  readonly singlePane?: boolean;
  readonly mux?: MuxProviderName;
  readonly recordingKeybinding?: boolean;
}

export interface TuiKeyContext {
  readonly values: Readonly<Record<string, boolean>>;
  readonly recordingKeybinding: boolean;
}

const UNSHIFTED_TO_SHIFTED_KEYS: ReadonlyMap<string, string> = new Map(
  [...US_SHIFTED_TO_UNSHIFTED_KEYS.entries()].map(([shifted, unshifted]) => [unshifted, shifted]),
);

const KEY_NAME_ALIASES: Readonly<Record<string, string>> = {
  return: "enter",
  esc: "escape",
  " ": "space",
  arrowup: "up",
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
  del: "delete",
  bs: "backspace",
  pgup: "pageup",
  pgdn: "pagedown",
};

function normalizeTuiKeyName(key: string): string {
  const lower = key === " " ? "space" : key.toLowerCase();
  return KEY_NAME_ALIASES[lower] ?? lower;
}

function preprocessChordToken(token: string): string {
  // Bare "+" is a literal plus key (upstream parseKeybindingShortcut("+") accepts it directly).
  if (token === "+") return "+";
  // Upstream parseKeybindingShortcut does not recognize "super"; map whole modifier token to "meta".
  const parts = token.split("+");
  let trailingEmptyCount = 0;
  while (parts.length > 0 && parts[parts.length - 1] === "") {
    trailingEmptyCount += 1;
    parts.pop();
  }
  const mapped = parts.map((p) => (p.trim().toLowerCase() === "super" ? "meta" : p));
  return `${mapped.join("+")}${"+".repeat(trailingEmptyCount)}`;
}

export function parseTuiChord(token: string): KeybindingShortcut | null {
  const trimmed = token.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  // Require canonical "shift+<letter>" rather than ambiguous bare uppercase letters like "G"
  if (/^[A-Z]$/.test(trimmed)) return null;
  const parsed = parseKeybindingShortcut(preprocessChordToken(trimmed));
  if (!parsed) return null;

  let key = normalizeTuiKeyName(parsed.key);
  let shiftKey = parsed.shiftKey;

  // Fold pure shifted ASCII punctuation (e.g. `shift+/` -> `?`, `?` -> `?` with shiftKey=false)
  if (!parsed.ctrlKey && !parsed.altKey && !parsed.metaKey && !parsed.modKey) {
    if (shiftKey && UNSHIFTED_TO_SHIFTED_KEYS.has(key)) {
      key = UNSHIFTED_TO_SHIFTED_KEYS.get(key)!;
      shiftKey = false;
    } else if (US_SHIFTED_TO_UNSHIFTED_KEYS.has(key)) {
      shiftKey = false;
    }
  } else if (US_SHIFTED_TO_UNSHIFTED_KEYS.has(key)) {
    // e.g. ctrl+? -> ctrl+shift+/
    key = US_SHIFTED_TO_UNSHIFTED_KEYS.get(key)!;
    shiftKey = true;
  }

  return {
    key,
    metaKey: parsed.metaKey,
    ctrlKey: parsed.ctrlKey,
    shiftKey,
    altKey: parsed.altKey,
    modKey: parsed.modKey,
  };
}

export function chordToCanonicalString(
  shortcut: KeybindingShortcut,
  isMac = process.platform === "darwin",
): string {
  const effectiveSuper = shortcut.metaKey || (isMac && shortcut.modKey);
  const effectiveCtrl = shortcut.ctrlKey || (!isMac && shortcut.modKey);
  const parts: string[] = [];
  if (effectiveCtrl) parts.push("ctrl");
  if (effectiveSuper) parts.push("super");
  if (shortcut.altKey) parts.push("alt");
  if (shortcut.shiftKey) parts.push("shift");
  parts.push(normalizeTuiKeyName(shortcut.key));
  return parts.join("+");
}

export function validateLeaderKeyChord(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (trimmed.toLowerCase() === "<leader>") return null;
  const parsed = parseTuiChord(trimmed);
  if (!parsed) return null;
  if (
    parsed.key === "escape" &&
    !parsed.ctrlKey &&
    !parsed.altKey &&
    !parsed.metaKey &&
    !parsed.modKey &&
    !parsed.shiftKey
  ) {
    return null;
  }
  return chordToCanonicalString(parsed);
}

export function isModifiedLeaderKey(leaderKey: string): boolean {
  const parsed = parseTuiChord(leaderKey);
  if (!parsed) return false;
  return parsed.ctrlKey || parsed.altKey || parsed.metaKey || parsed.modKey;
}

export function formatLeaderDisplay(leaderKey: string): string {
  const canonical = validateLeaderKeyChord(leaderKey) ?? DEFAULT_LEADER_KEY;
  if (canonical === "space") return "SPC";
  if (canonical === "+") return "+";

  const formatPart = (part: string): string => {
    if (part === "ctrl") return "Ctrl";
    if (part === "alt") return "Alt";
    if (part === "super") return "Super";
    if (part === "shift") return "Shift";
    if (part === "space") return "Space";
    if (part.length === 0) return "";
    return part.length === 1 ? part.toUpperCase() : part[0]!.toUpperCase() + part.slice(1);
  };

  if (canonical.endsWith("++")) {
    const prefix = canonical.slice(0, -2);
    const modParts = prefix.split("+").filter(Boolean).map(formatPart);
    return [...modParts, "+"].join("+");
  }

  return canonical.split("+").filter(Boolean).map(formatPart).join("+");
}

export function formatPrefixHeader(
  chords: ReadonlyArray<string>,
  leaderKey = DEFAULT_LEADER_KEY,
): string {
  if (chords.length === 0) return "";
  const leaderCanonical = validateLeaderKeyChord(leaderKey) ?? DEFAULT_LEADER_KEY;
  const leaderLabel = formatLeaderDisplay(leaderCanonical);
  if (chords.length === 1) {
    if (chords[0] === leaderCanonical) return `${leaderLabel} · Leader`;
    if (chords[0] === "g") return "g · Go to";
    return `${chords[0]} · Prefix`;
  }
  const formatted = chords
    .map((ch) => (ch === leaderCanonical ? leaderLabel : ch))
    .join(" ");
  return `${formatted} · Prefix`;
}

export function parseTuiKeySequence(
  raw: string,
  leaderKey = DEFAULT_LEADER_KEY,
  isMac = process.platform === "darwin",
):
  | {
      readonly ok: true;
      readonly chords: ReadonlyArray<KeybindingShortcut>;
      readonly chordKeys: ReadonlyArray<string>;
      readonly canonicalKey: string;
      readonly usesLeader: boolean;
    }
  | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Empty key sequence" };
  }
  const tokens = trimmed.split(/\s+/);
  if (tokens.length > MAX_SEQUENCE_LENGTH) {
    return {
      ok: false,
      error: `Key sequence "${raw}" exceeds maximum length of ${MAX_SEQUENCE_LENGTH} chords`,
    };
  }

  const resolvedLeader = validateLeaderKeyChord(leaderKey) ?? DEFAULT_LEADER_KEY;
  const chords: KeybindingShortcut[] = [];
  const chordKeys: string[] = [];
  let usesLeader = false;

  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower === "<leader>") {
      usesLeader = true;
      const leaderChord = parseTuiChord(resolvedLeader);
      if (!leaderChord) {
        return { ok: false, error: `Invalid leaderKey "${leaderKey}"` };
      }
      chords.push(leaderChord);
      chordKeys.push(chordToCanonicalString(leaderChord, isMac));
      continue;
    }
    if (lower.includes("<leader>")) {
      return {
        ok: false,
        error: `Invalid composite leader token "${token}"; <leader> must be a whole chord`,
      };
    }
    const parsed = parseTuiChord(token);
    if (!parsed) {
      if (/^[A-Z]$/.test(token)) {
        return {
          ok: false,
          error: `Use canonical "shift+${token.toLowerCase()}" instead of bare uppercase "${token}" in "${raw}"`,
        };
      }
      return { ok: false, error: `Invalid chord "${token}" in "${raw}"` };
    }
    const canonicalChord = chordToCanonicalString(parsed, isMac);
    if (chordKeys.length > 0 && canonicalChord === "escape") {
      return {
        ok: false,
        error: `Cannot use bare "escape" as a continuation chord in "${raw}" because Escape cancels active prefixes`,
      };
    }
    chords.push(parsed);
    chordKeys.push(canonicalChord);
  }

  return {
    ok: true,
    chords,
    chordKeys,
    canonicalKey: chordKeys.join(" "),
    usesLeader,
  };
}

export function formatKeyEventChord(key: KeyEvent): string {
  const ctrl = Boolean(key.ctrl);
  const superKey = Boolean(key.super);
  const alt = Boolean(key.option || key.meta);
  const shift = Boolean(key.shift);

  const rawName = key.name === " " ? "space" : (key.name || "").toLowerCase();
  const normalizedName = normalizeTuiKeyName(rawName);
  const seqChar = key.sequence && key.sequence.length === 1 ? key.sequence : "";

  // Bare shifted ASCII punctuation (e.g. `{ name: "/", shift: true, sequence: "?" }` or `{ name: "?" }`)
  if (!ctrl && !superKey && !alt) {
    if (seqChar && US_SHIFTED_TO_UNSHIFTED_KEYS.has(seqChar)) {
      return seqChar;
    }
    if (shift && UNSHIFTED_TO_SHIFTED_KEYS.has(normalizedName)) {
      return UNSHIFTED_TO_SHIFTED_KEYS.get(normalizedName)!;
    }
    if (US_SHIFTED_TO_UNSHIFTED_KEYS.has(normalizedName)) {
      return normalizedName;
    }
  }

  let effectiveKey = normalizedName;
  let effectiveShift = shift;

  if ((ctrl || superKey || alt) && US_SHIFTED_TO_UNSHIFTED_KEYS.has(effectiveKey)) {
    effectiveKey = US_SHIFTED_TO_UNSHIFTED_KEYS.get(effectiveKey)!;
    effectiveShift = true;
  }

  const parts: string[] = [];
  if (ctrl) parts.push("ctrl");
  if (superKey) parts.push("super");
  if (alt) parts.push("alt");
  if (effectiveShift) parts.push("shift");
  parts.push(effectiveKey);
  return parts.join("+");
}

export function normalizeRecordedSequence(
  chords: ReadonlyArray<string>,
  leaderKey = DEFAULT_LEADER_KEY,
  isMac = process.platform === "darwin",
): string {
  if (chords.length <= 1) return chords[0] ?? "";
  const resolvedLeader = validateLeaderKeyChord(leaderKey) ?? DEFAULT_LEADER_KEY;
  const firstParsed = parseTuiChord(chords[0]!);
  const firstCanonical = firstParsed ? chordToCanonicalString(firstParsed, isMac) : chords[0]!;
  if (firstCanonical === resolvedLeader) {
    return ["<leader>", ...chords.slice(1)].join(" ");
  }
  return chords.join(" ");
}

export function createTuiKeyContext(
  input: TuiKeyContextInput,
  leaderKey = DEFAULT_LEADER_KEY,
): TuiKeyContext {
  const isMac = input.isMac ?? process.platform === "darwin";
  const terminalFocus = Boolean(input.terminalFocus);
  const editableFocus = Boolean(input.editableFocus) || terminalFocus;
  const overlayOpen = Boolean(input.overlayOpen);
  const modifiedLeader = isModifiedLeaderKey(leaderKey);
  const leaderReady = modifiedLeader
    ? !terminalFocus && !overlayOpen
    : !editableFocus && !overlayOpen;
  const mux = input.mux ?? "none";

  const values: Record<string, boolean> = {
    editableFocus,
    composerFocus: Boolean(input.composerFocus),
    composerEmpty: Boolean(input.composerEmpty),
    composerMenuOpen: Boolean(input.composerMenuOpen),
    terminalFocus,
    terminalOpen: Boolean(input.terminalOpen) || terminalFocus,
    previewFocus: Boolean(input.previewFocus),
    previewOpen: Boolean(input.previewOpen) || Boolean(input.previewFocus),
    rightPanelOpen: Boolean(input.rightPanelOpen),
    turnRunning: Boolean(input.turnRunning),
    draftThreadRoute: Boolean(input.draftThreadRoute),
    modelPickerOpen: Boolean(input.modelPickerOpen),
    usagePageOpen: Boolean(input.usagePageOpen),
    isMac,
    isDesktop: false,
    isTui: true,
    normalMode: Boolean(input.normalMode),
    insertMode: Boolean(input.insertMode),
    overlayOpen,
    detailsFocus: Boolean(input.detailsFocus),
    threadFocus: Boolean(input.threadFocus),
    sidebarFocus: Boolean(input.sidebarFocus),
    diffFocus: Boolean(input.diffFocus),
    filesFocus: Boolean(input.filesFocus),
    settingsFocus: Boolean(input.settingsFocus),
    singlePane: Boolean(input.singlePane),
    leaderReady,
    "mux.tmux": mux === "tmux",
    "mux.zellij": mux === "zellij",
    "mux.rex": mux === "rex",
    "mux.tern": mux === "tern",
    "mux.herdr": mux === "herdr",
    "mux.herdr-app": mux === "herdr-app",
    "mux.none": mux === "none",
  };

  return {
    values,
    recordingKeybinding: Boolean(input.recordingKeybinding),
  };
}

export function evaluateWhenAst(
  node: KeybindingWhenNode | undefined,
  ctx: TuiKeyContext,
): boolean {
  if (!node) return true;
  switch (node.type) {
    case "identifier":
      return Boolean(ctx.values[node.name]);
    case "not":
      return !evaluateWhenAst(node.node, ctx);
    case "and":
      return evaluateWhenAst(node.left, ctx) && evaluateWhenAst(node.right, ctx);
    case "or":
      return evaluateWhenAst(node.left, ctx) || evaluateWhenAst(node.right, ctx);
  }
}

/**
 * Default TUI Keybinding Rules.
 * Ordering matters under last-rule-wins:
 * 1. Single-chord defaults (with `!terminalFocus` on shell-colliding keys)
 * 2. Literal `g` go-to Chord Prefix sequences
 * 3. `<leader> ...` sequences LAST so setting `leaderKey` to an otherwise-bound
 *    combo (e.g. `ctrl+b`) automatically takes precedence as a Chord Prefix.
 */
export const DEFAULT_TUI_KEYBINDINGS: ReadonlyArray<RawUserKeybindingRule> = [
  // Session & pane escape (active even inside terminalFocus)
  { key: "f6", command: "workspace.focusNext" },
  { key: "shift+f6", command: "workspace.focusPrevious" },
  { key: "alt+w", command: "rightPanel.close" },
  { key: "alt+t", command: "terminal.toggle" },
  { key: "ctrl+j", command: "terminal.toggle" },
  { key: "ctrl+shift+q", command: "session.detach" },
  { key: "ctrl+q", command: "session.quit" },

  // Kitty Super Chords (active even inside terminalFocus)
  { key: "super+k", command: "commandPalette.toggle" },
  { key: "super+p", command: "filePicker.toggle", when: "!overlayOpen" },
  { key: "super+b", command: "sidebar.toggle" },

  // Global Ctrl / Alt chords (shell-colliding chords guarded by !terminalFocus)
  { key: "ctrl+k", command: "commandPalette.toggle", when: "!terminalFocus" },
  { key: "alt+o", command: "projectPicker.toggle", when: "!terminalFocus" },
  { key: "ctrl+p", command: "filePicker.toggle", when: "!terminalFocus && !overlayOpen && !composerMenuOpen" },
  { key: "alt+shift+f", command: "projectSearch.toggle", when: "!terminalFocus && !overlayOpen" },
  { key: "ctrl+b", command: "sidebar.toggle", when: "!terminalFocus" },
  { key: "alt+b", command: "sidebar.focus", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+[", command: "navigation.back", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+]", command: "navigation.forward", when: "!terminalFocus && !overlayOpen" },
  { key: "ctrl+n", command: "chat.new", when: "!terminalFocus && !overlayOpen && !composerMenuOpen" },
  { key: "alt+n", command: "chat.new", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+d", command: "diff.toggle", when: "!terminalFocus && !overlayOpen" },
  { key: "ctrl+d", command: "diff.toggle", when: "!editableFocus && !overlayOpen" },
  { key: "alt+f", command: "files.toggle", when: "!terminalFocus && !overlayOpen" },
  {
    key: "alt+i",
    command: "threadPanel.toggle",
    when: "!terminalFocus && (!overlayOpen || detailsFocus)",
  },
  { key: "alt+r", command: "rightPanel.toggle", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+shift+e", command: "rightPanel.toggleMaximized", when: "!terminalFocus && !overlayOpen" },
  { key: "ctrl+w", command: "rightPanel.close", when: "!editableFocus && !overlayOpen" },
  { key: "alt+shift+t", command: "view.reopenClosed", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+v", command: "preview.toggle", when: "!terminalFocus && !overlayOpen" },
  { key: "ctrl+f", command: "chat.find", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+m", command: "modelPicker.toggle", when: "!terminalFocus" },
  { key: "alt+e", command: "composer.effort", when: "!terminalFocus && !overlayOpen" },
  { key: "ctrl+shift+.", command: "composer.increaseEffort", when: "!terminalFocus && !overlayOpen" },
  { key: "ctrl+shift+,", command: "composer.decreaseEffort", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+a", command: "composer.mode", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+shift+m", command: "composer.togglePlanMode", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+shift+r", command: "thread.resumeQueue", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+shift+u", command: "thread.editQueuedMessage", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+x", command: "composer.workspace", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+g", command: "composer.branch", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+h", command: "composer.cycleHost", when: "!terminalFocus && !overlayOpen" },
  { key: "ctrl+s", command: "composer.stash", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+s", command: "thread.settle", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+p", command: "thread.pin", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+up", command: "thread.previous", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+down", command: "thread.next", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+z", command: "thread.undo", when: "!editableFocus && !overlayOpen" },
  { key: "ctrl+u", command: "usage.open", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+u", command: "usage.open", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+shift+p", command: "pullRequests.open", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+shift+i", command: "issues.open", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+shift+w", command: "workflows.open", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+,", command: "settings.open", when: "!terminalFocus && !overlayOpen" },
  { key: "ctrl+,", command: "settings.open", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+shift+c", command: "connections.open", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+shift+a", command: "appearance.cycle", when: "!terminalFocus && !overlayOpen" },

  // Thread NORMAL half-page scroll (overrides ctrl+d / ctrl+u when viewing thread in NORMAL mode)
  { key: "ctrl+d", command: "thread.scrollHalfPageDown", when: "threadFocus && normalMode && !overlayOpen" },
  { key: "ctrl+u", command: "thread.scrollHalfPageUp", when: "threadFocus && normalMode && !overlayOpen" },

  // Quick thread jump Alt+1..9
  { key: "alt+1", command: "thread.jump.1", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+2", command: "thread.jump.2", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+3", command: "thread.jump.3", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+4", command: "thread.jump.4", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+5", command: "thread.jump.5", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+6", command: "thread.jump.6", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+7", command: "thread.jump.7", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+8", command: "thread.jump.8", when: "!terminalFocus && !overlayOpen" },
  { key: "alt+9", command: "thread.jump.9", when: "!terminalFocus && !overlayOpen" },

  // Model Picker overlay jumps & provider stepping
  { key: "alt+[", command: "modelPicker.previousProvider", when: "modelPickerOpen" },
  { key: "alt+]", command: "modelPicker.nextProvider", when: "modelPickerOpen" },
  { key: "alt+1", command: "modelPicker.jump.1", when: "modelPickerOpen" },
  { key: "alt+2", command: "modelPicker.jump.2", when: "modelPickerOpen" },
  { key: "alt+3", command: "modelPicker.jump.3", when: "modelPickerOpen" },
  { key: "alt+4", command: "modelPicker.jump.4", when: "modelPickerOpen" },
  { key: "alt+5", command: "modelPicker.jump.5", when: "modelPickerOpen" },
  { key: "alt+6", command: "modelPicker.jump.6", when: "modelPickerOpen" },
  { key: "alt+7", command: "modelPicker.jump.7", when: "modelPickerOpen" },
  { key: "alt+8", command: "modelPicker.jump.8", when: "modelPickerOpen" },
  { key: "alt+9", command: "modelPicker.jump.9", when: "modelPickerOpen" },

  // Usage Surface tabs & windows
  { key: "c", command: "usage.cost", when: "usagePageOpen && !editableFocus && !overlayOpen" },
  { key: "1", command: "usage.cost", when: "usagePageOpen && !editableFocus && !overlayOpen" },
  { key: "t", command: "usage.tokens", when: "usagePageOpen && !editableFocus && !overlayOpen" },
  { key: "2", command: "usage.tokens", when: "usagePageOpen && !editableFocus && !overlayOpen" },
  { key: "l", command: "usage.limits", when: "usagePageOpen && !editableFocus && !overlayOpen" },
  { key: "3", command: "usage.limits", when: "usagePageOpen && !editableFocus && !overlayOpen" },
  { key: "d", command: "usage.period.day", when: "usagePageOpen && !editableFocus && !overlayOpen" },
  { key: "w", command: "usage.period.week", when: "usagePageOpen && !editableFocus && !overlayOpen" },
  { key: "m", command: "usage.period.month", when: "usagePageOpen && !editableFocus && !overlayOpen" },
  { key: "q", command: "usage.period.quarter", when: "usagePageOpen && !editableFocus && !overlayOpen" },

  // Help / Keymap cheatsheet
  { key: "?", command: "keymap.open", when: "!editableFocus && !overlayOpen" },

  // Literal `g` Go-to Chord Prefix
  { key: "g d", command: "diff.toggle", when: "!editableFocus && !overlayOpen" },
  { key: "g f", command: "thread.goToFile", when: "!editableFocus && !overlayOpen" },
  { key: "g p", command: "pullRequests.open", when: "!editableFocus && !overlayOpen" },
  { key: "g i", command: "issues.open", when: "!editableFocus && !overlayOpen" },
  { key: "g t", command: "terminal.toggle", when: "!editableFocus && !overlayOpen" },
  { key: "g u", command: "usage.open", when: "!editableFocus && !overlayOpen" },
  { key: "g w", command: "workflows.open", when: "!editableFocus && !overlayOpen" },
  { key: "g c", command: "connections.open", when: "!editableFocus && !overlayOpen" },
  { key: "g s", command: "settings.open", when: "!editableFocus && !overlayOpen" },
  { key: "g m", command: "preview.toggle", when: "!editableFocus && !overlayOpen" },
  { key: "g g", command: "thread.scrollTop", when: "!editableFocus && !overlayOpen" },

  // Configurable `<leader>` Chord Prefix (placed LAST so combo leaderKey wins over single-chord defaults)
  { key: "<leader> m", command: "modelPicker.toggle", when: "leaderReady" },
  { key: "<leader> e", command: "composer.effort", when: "leaderReady" },
  { key: "<leader> x", command: "composer.workspace", when: "leaderReady" },
  { key: "<leader> b", command: "composer.branch", when: "leaderReady" },
  { key: "<leader> p", command: "commandPalette.toggle", when: "leaderReady" },
  { key: "<leader> n", command: "chat.new", when: "leaderReady" },
  { key: "<leader> s", command: "sidebar.toggle", when: "leaderReady" },
  { key: "<leader> z", command: "zenMode.toggle", when: "leaderReady" },
  { key: "<leader> o", command: "projectPicker.toggle", when: "leaderReady" },
  { key: "<leader> t", command: "threadSwitcher.toggle", when: "leaderReady" },
  { key: "<leader> f", command: "filePicker.toggle", when: "leaderReady" },
  { key: "<leader> /", command: "projectSearch.toggle", when: "leaderReady" },
  { key: "<leader> r", command: "prPicker.toggle", when: "leaderReady" },
  { key: "<leader> ?", command: "keymap.open", when: "leaderReady" },
];

export function compileKeybindingTable(
  userRules: ReadonlyArray<RawUserKeybindingRule>,
  leaderKey = DEFAULT_LEADER_KEY,
  options?: { readonly isMac?: boolean },
): {
  readonly rules: ReadonlyArray<CompiledKeybindingRule>;
  readonly diagnostics: ReadonlyArray<KeybindingDiagnostic>;
} {
  const isMac = options?.isMac ?? process.platform === "darwin";
  const resolvedLeader = validateLeaderKeyChord(leaderKey) ?? DEFAULT_LEADER_KEY;
  const compiled: CompiledKeybindingRule[] = [];
  const diagnostics: KeybindingDiagnostic[] = [];
  let nextIndex = 0;

  const pushRule = (
    raw: RawUserKeybindingRule,
    origin: "default" | "user",
    userIdx?: number,
  ) => {
    if (typeof raw.key !== "string" || !raw.key.trim()) {
      diagnostics.push({
        index: userIdx,
        message: "Keybinding rule is missing a non-empty string 'key'",
        rawKey: typeof raw.key === "string" ? raw.key : undefined,
      });
      return;
    }

    if (raw.command !== null) {
      if (typeof raw.command !== "string" || !isValidTuiKeybindingCommand(raw.command)) {
        diagnostics.push({
          index: userIdx,
          message: `Unknown keybinding command "${String(raw.command)}"`,
          rawKey: raw.key,
          rawCommand: raw.command,
        });
        return;
      }
    }

    const parsedSeq = parseTuiKeySequence(raw.key, resolvedLeader, isMac);
    if (!parsedSeq.ok) {
      diagnostics.push({
        index: userIdx,
        message: parsedSeq.error,
        rawKey: raw.key,
        rawCommand: raw.command,
      });
      return;
    }

    let whenAst: KeybindingWhenNode | undefined;
    if (raw.when !== undefined) {
      if (typeof raw.when !== "string" || !raw.when.trim()) {
        diagnostics.push({
          index: userIdx,
          message: `Invalid 'when' expression on "${raw.key}"`,
          rawKey: raw.key,
          rawCommand: raw.command,
        });
        return;
      }
      const parsedWhen = parseKeybindingWhenExpression(raw.when.trim());
      if (!parsedWhen) {
        diagnostics.push({
          index: userIdx,
          message: `Syntax error in 'when' expression "${raw.when}"`,
          rawKey: raw.key,
          rawCommand: raw.command,
        });
        return;
      }
      whenAst = parsedWhen;
    }

    compiled.push({
      index: nextIndex++,
      origin,
      rawKey: raw.key.trim(),
      canonicalKey: parsedSeq.canonicalKey,
      chordKeys: parsedSeq.chordKeys,
      usesLeader: parsedSeq.usesLeader,
      command: raw.command,
      when: raw.when?.trim(),
      whenAst,
    });
  };

  for (const defRule of DEFAULT_TUI_KEYBINDINGS) {
    pushRule(defRule, "default");
  }
  for (let i = 0; i < userRules.length; i++) {
    const raw = userRules[i];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      diagnostics.push({ index: i, message: `Rule #${i + 1} must be an object` });
      continue;
    }
    pushRule(raw, "user", i);
  }

  return { rules: compiled, diagnostics };
}

function startsWithPrefix(
  chordKeys: ReadonlyArray<string>,
  prefix: ReadonlyArray<string>,
): boolean {
  if (chordKeys.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (chordKeys[i] !== prefix[i]) return false;
  }
  return true;
}

function computeSurvivingActiveRules(
  compiledRules: ReadonlyArray<CompiledKeybindingRule>,
  ctx: TuiKeyContext,
): ReadonlyMap<string, CompiledKeybindingRule> {
  const effective = new Map<string, CompiledKeybindingRule>();
  for (const rule of compiledRules) {
    if (!evaluateWhenAst(rule.whenAst, ctx)) continue;
    if (rule.command === null) {
      // Tombstone suppresses earlier rules matching this Key Sequence OR any longer extension
      for (const [existingKey, existingRule] of effective) {
        if (startsWithPrefix(existingRule.chordKeys, rule.chordKeys)) {
          effective.delete(existingKey);
        }
      }
    } else {
      effective.set(rule.canonicalKey, rule);
    }
  }
  return effective;
}

export type ContinuationEntry =
  | {
      readonly kind: "command";
      readonly chord: string;
      readonly label: string;
      readonly command: TuiKeybindingCommand;
    }
  | {
      readonly kind: "group";
      readonly chord: string;
      readonly groupLabel: string;
      readonly count: number;
    };

type SequenceResolution =
  | {
      readonly kind: "command";
      readonly rule: CompiledKeybindingRule;
      readonly command: TuiKeybindingCommand;
    }
  | {
      readonly kind: "prefix";
      readonly deeper: ReadonlyArray<CompiledKeybindingRule>;
    }
  | { readonly kind: "none" };

/**
 * Single source of truth for resolving a Key Sequence against surviving active rules:
 * - An exact rule fires iff its index strictly beats every deeper extension sharing the prefix.
 * - Otherwise, if any deeper extension exists, the sequence enters a Chord Prefix.
 */
function resolveSequenceAt(
  seq: ReadonlyArray<string>,
  effective: ReadonlyMap<string, CompiledKeybindingRule>,
): SequenceResolution {
  const exactRule = effective.get(seq.join(" "));
  const deeper: CompiledKeybindingRule[] = [];
  let maxContinuationIndex = -1;

  for (const rule of effective.values()) {
    if (rule.chordKeys.length > seq.length && startsWithPrefix(rule.chordKeys, seq)) {
      deeper.push(rule);
      if (rule.index > maxContinuationIndex) {
        maxContinuationIndex = rule.index;
      }
    }
  }

  if (exactRule && exactRule.command !== null && exactRule.index > maxContinuationIndex) {
    return { kind: "command", rule: exactRule, command: exactRule.command };
  }

  if (deeper.length > 0) {
    return { kind: "prefix", deeper };
  }

  return { kind: "none" };
}

function isRuleReachable(
  rule: CompiledKeybindingRule,
  effective: ReadonlyMap<string, CompiledKeybindingRule>,
): boolean {
  if (rule.command === null) return false;
  for (let len = 1; len < rule.chordKeys.length; len++) {
    if (resolveSequenceAt(rule.chordKeys.slice(0, len), effective).kind !== "prefix") {
      return false;
    }
  }
  const finalResolution = resolveSequenceAt(rule.chordKeys, effective);
  return finalResolution.kind === "command" && finalResolution.rule === rule;
}

function buildContinuationsFromEffective(
  prefixChords: ReadonlyArray<string>,
  effective: ReadonlyMap<string, CompiledKeybindingRule>,
): ReadonlyArray<ContinuationEntry> {
  const nextChords = new Set<string>();
  for (const rule of effective.values()) {
    if (rule.chordKeys.length <= prefixChords.length) continue;
    if (!startsWithPrefix(rule.chordKeys, prefixChords)) continue;
    nextChords.add(rule.chordKeys[prefixChords.length]!);
  }

  const out: ContinuationEntry[] = [];
  for (const chord of nextChords) {
    const resolution = resolveSequenceAt([...prefixChords, chord], effective);
    if (resolution.kind === "command") {
      out.push({
        kind: "command",
        chord,
        label: getCommandMetadata(resolution.command).shortLabel,
        command: resolution.command,
      });
    } else if (resolution.kind === "prefix") {
      const groups = new Set(
        resolution.deeper
          .map((r) => (r.command ? getCommandMetadata(r.command).group : null))
          .filter((g): g is NonNullable<typeof g> => g !== null),
      );
      const groupLabel = groups.size === 1 ? `+${[...groups][0]}` : "+prefix";
      out.push({
        kind: "group",
        chord,
        groupLabel,
        count: resolution.deeper.length,
      });
    }
  }
  return out;
}

export function getActiveContinuations(
  prefixChords: ReadonlyArray<string>,
  compiledRules: ReadonlyArray<CompiledKeybindingRule>,
  ctx: TuiKeyContext,
): ReadonlyArray<ContinuationEntry> {
  const effective = computeSurvivingActiveRules(compiledRules, ctx);
  return buildContinuationsFromEffective(prefixChords, effective);
}

export type KeySequenceStepResult =
  | { readonly kind: "command"; readonly command: TuiKeybindingCommand }
  | {
      readonly kind: "prefix";
      readonly pendingChords: ReadonlyArray<string>;
      readonly continuations: ReadonlyArray<ContinuationEntry>;
    }
  | { readonly kind: "cancel" }
  | { readonly kind: "none" };

export function stepKeySequence(
  pendingChords: ReadonlyArray<string>,
  key: KeyEvent,
  compiledRules: ReadonlyArray<CompiledKeybindingRule>,
  ctx: TuiKeyContext,
): KeySequenceStepResult {
  if (ctx.recordingKeybinding) return { kind: "none" };

  const chord = formatKeyEventChord(key);
  if (pendingChords.length > 0 && chord === "escape") {
    return { kind: "cancel" };
  }

  const effective = computeSurvivingActiveRules(compiledRules, ctx);
  const nextSeq = [...pendingChords, chord];
  const resolution = resolveSequenceAt(nextSeq, effective);

  if (resolution.kind === "command") {
    return { kind: "command", command: resolution.command };
  }

  if (resolution.kind === "prefix") {
    const continuations = buildContinuationsFromEffective(nextSeq, effective);
    if (continuations.length > 0) {
      return { kind: "prefix", pendingChords: nextSeq, continuations };
    }
  }

  return pendingChords.length > 0 ? { kind: "cancel" } : { kind: "none" };
}

export interface EffectiveKeybindingRow {
  readonly key: string;
  readonly canonicalKey: string;
  readonly chordKeys: ReadonlyArray<string>;
  readonly usesLeader: boolean;
  readonly command: TuiKeybindingCommand | null;
  readonly when?: string;
  readonly origin: "default" | "custom" | "unbound";
  readonly hasDefaultBinding?: boolean;
}

/**
 * Static (context-free) view of effective rules for Settings UI:
 * - Unconditional user rules (`when === undefined`) supersede earlier rules on the same sequence.
 * - `command: null` tombstones mark matching defaults `"unbound"` (preserving conditional tombstones
 *   as visible `"unbound"` rows when their `when` differs so users can inspect and reset them).
 */
export function getEffectiveKeybindingRows(
  compiledRules: ReadonlyArray<CompiledKeybindingRule>,
): ReadonlyArray<EffectiveKeybindingRow> {
  const bySlot = new Map<string, EffectiveKeybindingRow>();

  for (const rule of compiledRules) {
    const slotKey = JSON.stringify([rule.canonicalKey, rule.when ?? null]);
    if (rule.command === null) {
      let matchedAny = false;
      for (const [k, existing] of bySlot) {
        const prefixMatch = startsWithPrefix(existing.chordKeys, rule.chordKeys);
        const whenMatches = rule.when === undefined || existing.when === rule.when;
        if (prefixMatch && whenMatches) {
          matchedAny = true;
          if (existing.origin === "default" || existing.hasDefaultBinding) {
            bySlot.set(k, { ...existing, origin: "unbound", hasDefaultBinding: true });
          } else {
            bySlot.delete(k);
          }
        }
      }
      if (!matchedAny) {
        bySlot.set(slotKey, {
          key: rule.rawKey,
          canonicalKey: rule.canonicalKey,
          chordKeys: rule.chordKeys,
          usesLeader: rule.usesLeader,
          command: null,
          when: rule.when,
          origin: "unbound",
        });
      }
      continue;
    }

    let replacedDefault = false;
    if (rule.origin === "user" && rule.when === undefined) {
      for (const [k, existing] of bySlot) {
        if (existing.canonicalKey === rule.canonicalKey && k !== slotKey) {
          if (existing.origin === "default" || existing.hasDefaultBinding) {
            replacedDefault = true;
          }
          bySlot.delete(k);
        }
      }
    }

    const prev = bySlot.get(slotKey);
    bySlot.set(slotKey, {
      key: rule.rawKey,
      canonicalKey: rule.canonicalKey,
      chordKeys: rule.chordKeys,
      usesLeader: rule.usesLeader,
      command: rule.command,
      when: rule.when,
      origin: rule.origin === "user" ? "custom" : "default",
      hasDefaultBinding:
        rule.origin === "default" || prev?.hasDefaultBinding || replacedDefault,
    });
  }

  return [...bySlot.values()];
}

/**
 * Context-aware surviving bindings for the Keymap Cheatsheet: evaluates `when` expressions
 * (including `mux.*`, `isMac`, `singlePane`, `leaderReady`, etc.), applies tombstones, and keeps
 * only Key Sequences that are actually reachable through live Key Sequence stepping.
 */
export function getCheatsheetKeybindingRows(
  compiledRules: ReadonlyArray<CompiledKeybindingRule>,
  ctx: TuiKeyContext,
): ReadonlyArray<EffectiveKeybindingRow> {
  const effective = computeSurvivingActiveRules(compiledRules, ctx);

  return [...effective.values()]
    .filter((rule) => isRuleReachable(rule, effective))
    .map((rule) => ({
      key: rule.rawKey,
      canonicalKey: rule.canonicalKey,
      chordKeys: rule.chordKeys,
      usesLeader: rule.usesLeader,
      command: rule.command,
      when: rule.when,
      origin: rule.origin === "user" ? ("custom" as const) : ("default" as const),
    }));
}
