import fs from "node:fs";
import type { KeyEvent } from "@opentui/core";
import { getUserKeybindingsPath, writeFileAtomicSecure } from "../runtime/paths.ts";

export type TuiCommandId =
  | "commandPalette.toggle"
  | "filePicker.toggle"
  | "projectSearch.toggle"
  | "sidebar.toggle"
  | "workspace.focusNext"
  | "workspace.focusPrevious"
  | "navigation.back"
  | "navigation.forward"
  | "chat.new"
  | "diff.toggle"
  | "files.toggle"
  | "terminal.toggle"
  | "threadPanel.toggle"
  | "rightPanel.toggle"
  | "rightPanel.close"
  | "view.reopenClosed"
  | "preview.toggle"
  | "chat.find"
  | "modelPicker.toggle"
  | "composer.effort"
  | "composer.mode"
  | "composer.workspace"
  | "composer.branch"
  | "composer.stash"
  | "thread.settle"
  | "thread.pin"
  | "thread.previous"
  | "thread.next"
  | "thread.stop"
  | "thread.undo"
  | "usage.open"
  | "pullRequests.open"
  | "issues.open"
  | "workflows.open"
  | "settings.open"
  | "connections.open"
  | "scheduledTasks.open"
  | "theme.select"
  | "appearance.cycle"
  | "nerdFonts.toggle"
  | "transparentBg.toggle"
  | "compactChrome.cycle"
  | "ansiColors.toggle"
  | "zenMode.toggle"
  | "keymap.open"
  | "session.detach"
  | "session.quit";

export interface KeyBindingRule {
  readonly key: string; // normalized lowercase e.g. "ctrl+k", "alt+m", "f6", "alt+shift+p"
  readonly command: TuiCommandId;
  readonly description: string;
  readonly allowInEditor?: boolean;
}

export const DEFAULT_TUI_KEYBINDINGS: ReadonlyArray<KeyBindingRule> = [
  { key: "ctrl+k", command: "commandPalette.toggle", description: "Open Command Palette", allowInEditor: true },
  { key: "super+k", command: "commandPalette.toggle", description: "Open Command Palette (Kitty)", allowInEditor: true },
  { key: "ctrl+p", command: "filePicker.toggle", description: "Go to File", allowInEditor: true },
  { key: "super+p", command: "filePicker.toggle", description: "Go to File (Kitty)", allowInEditor: true },
  { key: "alt+shift+f", command: "projectSearch.toggle", description: "Search Project Contents", allowInEditor: true },
  { key: "ctrl+b", command: "sidebar.toggle", description: "Toggle Sidebar", allowInEditor: true },
  { key: "super+b", command: "sidebar.toggle", description: "Toggle Sidebar (Kitty)", allowInEditor: true },
  { key: "f6", command: "workspace.focusNext", description: "Focus Next Pane", allowInEditor: true },
  { key: "shift+f6", command: "workspace.focusPrevious", description: "Focus Previous Pane", allowInEditor: true },
  { key: "alt+[", command: "navigation.back", description: "Navigate Back", allowInEditor: true },
  { key: "alt+]", command: "navigation.forward", description: "Navigate Forward", allowInEditor: true },
  { key: "ctrl+n", command: "chat.new", description: "New Thread", allowInEditor: true },
  { key: "alt+n", command: "chat.new", description: "New Thread", allowInEditor: true },
  { key: "alt+d", command: "diff.toggle", description: "Toggle Diffs Pane", allowInEditor: true },
  { key: "ctrl+d", command: "diff.toggle", description: "Toggle Diffs Pane", allowInEditor: false },
  { key: "alt+f", command: "files.toggle", description: "Toggle Files Pane", allowInEditor: true },
  { key: "ctrl+j", command: "terminal.toggle", description: "Toggle Terminal", allowInEditor: true },
  { key: "alt+t", command: "terminal.toggle", description: "Toggle Terminal", allowInEditor: true },
  { key: "alt+i", command: "threadPanel.toggle", description: "Toggle Thread Details", allowInEditor: true },
  { key: "alt+r", command: "rightPanel.toggle", description: "Toggle Right Panel", allowInEditor: true },
  { key: "ctrl+w", command: "rightPanel.close", description: "Close Active Secondary Pane", allowInEditor: false },
  { key: "alt+w", command: "rightPanel.close", description: "Close Active Secondary Pane", allowInEditor: true },
  { key: "alt+shift+t", command: "view.reopenClosed", description: "Reopen Closed View", allowInEditor: true },
  { key: "alt+v", command: "preview.toggle", description: "Toggle Preview & Media", allowInEditor: true },
  { key: "ctrl+f", command: "chat.find", description: "Find in Thread", allowInEditor: true },
  { key: "alt+m", command: "modelPicker.toggle", description: "Switch Model", allowInEditor: true },
  { key: "alt+e", command: "composer.effort", description: "Switch Effort / Thinking", allowInEditor: true },
  { key: "alt+a", command: "composer.mode", description: "Cycle Permission Mode", allowInEditor: true },
  { key: "alt+x", command: "composer.workspace", description: "Toggle Local / Worktree", allowInEditor: true },
  { key: "alt+g", command: "composer.branch", description: "Pick Base Branch", allowInEditor: true },
  { key: "ctrl+s", command: "composer.stash", description: "Stash / Restore Prompt", allowInEditor: true },
  { key: "alt+s", command: "thread.settle", description: "Settle / Un-settle Thread", allowInEditor: true },
  { key: "alt+p", command: "thread.pin", description: "Pin / Unpin Thread", allowInEditor: true },
  { key: "alt+up", command: "thread.previous", description: "Previous Thread", allowInEditor: true },
  { key: "alt+down", command: "thread.next", description: "Next Thread", allowInEditor: true },
  { key: "alt+z", command: "thread.undo", description: "Undo / Revert Checkpoint", allowInEditor: false },
  { key: "ctrl+u", command: "usage.open", description: "Open Usage & Quotas", allowInEditor: true },
  { key: "alt+u", command: "usage.open", description: "Open Usage & Quotas", allowInEditor: true },
  { key: "alt+shift+p", command: "pullRequests.open", description: "Open Pull Requests", allowInEditor: true },
  { key: "alt+shift+i", command: "issues.open", description: "Open Issues", allowInEditor: true },
  { key: "alt+shift+w", command: "workflows.open", description: "Open Workflows", allowInEditor: true },
  { key: "alt+,", command: "settings.open", description: "Open Settings", allowInEditor: true },
  { key: "ctrl+,", command: "settings.open", description: "Open Settings", allowInEditor: true },
  { key: "alt+shift+c", command: "connections.open", description: "Open Connections & Peer Links", allowInEditor: true },
  { key: "alt+shift+a", command: "appearance.cycle", description: "Cycle Light / Dark Appearance", allowInEditor: true },
  { key: "ctrl+shift+q", command: "session.detach", description: "Detach Session (Keep Daemon Warm)", allowInEditor: true },
  { key: "ctrl+q", command: "session.quit", description: "Quit t3pane Session", allowInEditor: true },
];

export function formatKeyEventChord(key: KeyEvent): string {
  const parts: string[] = [];
  if (key.ctrl) parts.push("ctrl");
  if (key.super) parts.push("super");
  if (key.option || key.meta) parts.push("alt");
  if (key.shift && key.name.length > 1) parts.push("shift");
  else if (key.shift && (key.ctrl || key.option || key.meta || key.super)) parts.push("shift");
  parts.push(key.name.toLowerCase());
  return parts.join("+");
}

export function loadUserKeybindingOverrides(): ReadonlyArray<{ key: string; command: TuiCommandId }> {
  const filePath = getUserKeybindingsPath();
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (item): item is { key: string; command: TuiCommandId } =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as { key?: unknown }).key === "string" &&
        typeof (item as { command?: unknown }).command === "string",
    );
  } catch {
    return [];
  }
}

export function saveUserKeybindingOverride(
  command: TuiCommandId,
  newKey: string,
): ReadonlyArray<KeyBindingRule> {
  const normalized = newKey.toLowerCase().trim();
  const existing = loadUserKeybindingOverrides().filter(
    (ov) => ov.command !== command && ov.key.toLowerCase() !== normalized,
  );
  const next = [...existing, { key: normalized, command }];
  writeFileAtomicSecure(getUserKeybindingsPath(), `${JSON.stringify(next, null, 2)}\n`, 0o600);
  return buildKeybindingTable();
}

export function resetUserKeybindingOverrides(): ReadonlyArray<KeyBindingRule> {
  const filePath = getUserKeybindingsPath();
  if (fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
    } catch {}
  }
  return DEFAULT_TUI_KEYBINDINGS;
}

export function buildKeybindingTable(): ReadonlyArray<KeyBindingRule> {
  const overrides = loadUserKeybindingOverrides();
  if (overrides.length === 0) return DEFAULT_TUI_KEYBINDINGS;
  const overriddenCommands = new Set(overrides.map((o) => o.command));
  const byKey = new Map<string, KeyBindingRule>();
  for (const rule of DEFAULT_TUI_KEYBINDINGS) {
    if (overriddenCommands.has(rule.command)) continue;
    byKey.set(rule.key.toLowerCase(), rule);
  }
  for (const ov of overrides) {
    const k = ov.key.toLowerCase();
    const existing = DEFAULT_TUI_KEYBINDINGS.find((r) => r.command === ov.command);
    byKey.set(k, {
      key: k,
      command: ov.command,
      description: existing?.description ?? ov.command,
      allowInEditor: existing?.allowInEditor ?? true,
    });
  }
  return [...byKey.values()];
}

export function matchKeybinding(
  key: KeyEvent,
  rules: ReadonlyArray<KeyBindingRule>,
  options: { readonly inEditor: boolean },
): TuiCommandId | null {
  const chord = formatKeyEventChord(key);
  for (const rule of rules) {
    if (rule.key === chord) {
      if (options.inEditor && rule.allowInEditor === false) continue;
      return rule.command;
    }
  }
  return null;
}
