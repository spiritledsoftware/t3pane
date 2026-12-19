import type { TuiCommandId } from "./keybindings.ts";

export type LeaderPrefix = "space" | "g";

export interface LeaderBinding {
  readonly prefix: LeaderPrefix;
  readonly key: string;
  readonly label: string;
  readonly command?: TuiCommandId;
  readonly overlay?:
    | "thread-switcher"
    | "file-picker"
    | "content-search"
    | "pr-picker"
    | "keymap-cheatsheet";
  readonly special?: "scroll-top";
}

export const LEADER_BINDINGS: ReadonlyArray<LeaderBinding> = [
  // `g` go-to surface chords
  { prefix: "g", key: "d", label: "Diff", command: "diff.toggle" },
  { prefix: "g", key: "f", label: "Files", command: "files.toggle" },
  { prefix: "g", key: "p", label: "Pull Requests", command: "pullRequests.open" },
  { prefix: "g", key: "i", label: "Issues", command: "issues.open" },
  { prefix: "g", key: "t", label: "Terminal", command: "terminal.toggle" },
  { prefix: "g", key: "u", label: "Usage", command: "usage.open" },
  { prefix: "g", key: "w", label: "Workflows", command: "workflows.open" },
  { prefix: "g", key: "c", label: "Connections", command: "connections.open" },
  { prefix: "g", key: "s", label: "Settings", command: "settings.open" },
  { prefix: "g", key: "m", label: "Preview/Media", command: "preview.toggle" },
  { prefix: "g", key: "g", label: "Top", special: "scroll-top" },

  // `Space` workspace & picker chords
  { prefix: "space", key: "m", label: "Model", command: "modelPicker.toggle" },
  { prefix: "space", key: "e", label: "Effort", command: "composer.effort" },
  { prefix: "space", key: "x", label: "Workspace", command: "composer.workspace" },
  { prefix: "space", key: "b", label: "Branch", command: "composer.branch" },
  { prefix: "space", key: "p", label: "Palette", command: "commandPalette.toggle" },
  { prefix: "space", key: "n", label: "New Thread", command: "chat.new" },
  { prefix: "space", key: "s", label: "Sidebar", command: "sidebar.toggle" },
  { prefix: "space", key: "z", label: "Zen Chrome", command: "zenMode.toggle" },
  { prefix: "space", key: "t", label: "Threads", overlay: "thread-switcher" },
  { prefix: "space", key: "f", label: "Find File", overlay: "file-picker" },
  { prefix: "space", key: "/", label: "Grep", overlay: "content-search" },
  { prefix: "space", key: "r", label: "PR Picker", overlay: "pr-picker" },
  { prefix: "space", key: "?", label: "Keymap", overlay: "keymap-cheatsheet" },
];

export function getLeaderBindings(prefix: LeaderPrefix): ReadonlyArray<LeaderBinding> {
  return LEADER_BINDINGS.filter((b) => b.prefix === prefix);
}

export function resolveLeaderChord(
  prefix: LeaderPrefix,
  keyName: string,
): LeaderBinding | null {
  const normalized = keyName === "space" ? " " : keyName.toLowerCase();
  return (
    LEADER_BINDINGS.find(
      (b) => b.prefix === prefix && b.key.toLowerCase() === normalized,
    ) ?? null
  );
}
