import {
  STATIC_KEYBINDING_COMMANDS,
  type KeybindingCommand,
} from "@t3tools/contracts";

export const TUI_ONLY_KEYBINDING_COMMANDS = [
  "files.toggle",
  "pullRequests.open",
  "issues.open",
  "workflows.open",
  "settings.open",
  "connections.open",
  "scheduledTasks.open",
  "nerdFonts.toggle",
  "transparentBg.toggle",
  "compactChrome.cycle",
  "ansiColors.toggle",
  "zenMode.toggle",
  "keymap.open",
  "session.detach",
  "session.quit",
  "projectPicker.toggle",
  "threadSwitcher.toggle",
  "prPicker.toggle",
  "thread.scrollTop",
  "thread.goToFile",
  "thread.scrollHalfPageDown",
  "thread.scrollHalfPageUp",
  "composer.togglePlanMode",
  "thread.resumeQueue",
  "sidebar.focus",
] as const;

export type TuiOnlyKeybindingCommand = (typeof TUI_ONLY_KEYBINDING_COMMANDS)[number];
export type TuiKeybindingCommand = KeybindingCommand | TuiOnlyKeybindingCommand;
export type StaticTuiKeybindingCommand =
  | (typeof STATIC_KEYBINDING_COMMANDS)[number]
  | TuiOnlyKeybindingCommand;

export const ALL_STATIC_TUI_COMMANDS: ReadonlyArray<StaticTuiKeybindingCommand> = [
  ...STATIC_KEYBINDING_COMMANDS,
  ...TUI_ONLY_KEYBINDING_COMMANDS,
];

const STATIC_COMMAND_SET: ReadonlySet<string> = new Set(ALL_STATIC_TUI_COMMANDS);
const SCRIPT_COMMAND_RE = /^script\.([a-z0-9][a-z0-9-]{0,23})\.run$/;

export function isValidTuiKeybindingCommand(value: string): value is TuiKeybindingCommand {
  return STATIC_COMMAND_SET.has(value) || SCRIPT_COMMAND_RE.test(value);
}

export function extractScriptCommandId(command: string): string | null {
  const match = SCRIPT_COMMAND_RE.exec(command);
  return match?.[1] ?? null;
}

export interface CommandMetadata {
  readonly label: string;
  readonly shortLabel: string;
  readonly group:
    | "Navigation"
    | "Workspace"
    | "Thread"
    | "Composer"
    | "Terminal"
    | "Preview"
    | "Usage"
    | "Model Picker"
    | "Appearance"
    | "Session";
  readonly desktopOnlyReason?: string;
}

export const COMMAND_METADATA: Readonly<Record<StaticTuiKeybindingCommand, CommandMetadata>> = {
  // Navigation & Workspace
  "workspace.focusNext": { label: "Focus Next Pane", shortLabel: "Next Pane", group: "Navigation" },
  "workspace.focusPrevious": { label: "Focus Previous Pane", shortLabel: "Prev Pane", group: "Navigation" },
  "sidebar.toggle": { label: "Toggle Sidebar", shortLabel: "Sidebar", group: "Workspace" },
  "sidebar.focus": { label: "Focus Sidebar", shortLabel: "Focus Sidebar", group: "Workspace" },
  "navigation.back": { label: "Navigate Back", shortLabel: "Back", group: "Navigation" },
  "navigation.forward": { label: "Navigate Forward", shortLabel: "Forward", group: "Navigation" },
  "rightPanel.toggle": { label: "Toggle Right Panel", shortLabel: "Right Panel", group: "Workspace" },
  "rightPanel.new": { label: "Cycle Right Panel Surface", shortLabel: "Next Right", group: "Workspace" },
  "threadPanel.toggle": { label: "Toggle Thread Details", shortLabel: "Details", group: "Workspace" },
  "rightPanel.toggleMaximized": { label: "Maximize / Restore Right Panel", shortLabel: "Max Right", group: "Workspace" },
  "rightPanel.close": { label: "Close Active Secondary Pane", shortLabel: "Close Pane", group: "Workspace" },
  "view.reopenClosed": { label: "Reopen Closed View", shortLabel: "Reopen", group: "Workspace" },
  "diff.toggle": { label: "Toggle Diffs Pane", shortLabel: "Diff", group: "Workspace" },
  "files.toggle": { label: "Toggle Files Pane", shortLabel: "Files", group: "Workspace" },
  "commandPalette.toggle": { label: "Open Command Palette", shortLabel: "Palette", group: "Navigation" },
  "filePicker.toggle": { label: "Go to File", shortLabel: "Find File", group: "Navigation" },
  "projectSearch.toggle": { label: "Search Project Contents", shortLabel: "Grep", group: "Navigation" },
  "projectPicker.toggle": { label: "Switch Project", shortLabel: "Projects", group: "Navigation" },
  "threadSwitcher.toggle": { label: "Open Thread Switcher", shortLabel: "Threads", group: "Navigation" },
  "prPicker.toggle": { label: "Open PR Picker", shortLabel: "PR Picker", group: "Navigation" },
  "pullRequests.open": { label: "Open Pull Requests", shortLabel: "Pull Requests", group: "Workspace" },
  "pullRequest.copyNumber": { label: "Copy Pull Request Number", shortLabel: "Copy PR #", group: "Workspace" },
  "issues.open": { label: "Open Issues", shortLabel: "Issues", group: "Workspace" },
  "workflows.open": { label: "Open Workflows", shortLabel: "Workflows", group: "Workspace" },
  "settings.open": { label: "Open Settings", shortLabel: "Settings", group: "Workspace" },
  "connections.open": { label: "Open Connections & Peer Links", shortLabel: "Connections", group: "Workspace" },
  "scheduledTasks.open": { label: "Open Scheduled Tasks", shortLabel: "Schedules", group: "Workspace" },
  "editor.openFavorite": { label: "Open in $EDITOR", shortLabel: "Open Editor", group: "Workspace" },
  "keymap.open": { label: "Open Keymap & Key Sequences", shortLabel: "Keymap", group: "Navigation" },

  // Terminal
  "terminal.toggle": { label: "Toggle Terminal", shortLabel: "Terminal", group: "Terminal" },
  "terminal.split": { label: "Split Terminal Right", shortLabel: "Split Term", group: "Terminal" },
  "terminal.splitVertical": { label: "Split Terminal Down", shortLabel: "VSplit Term", group: "Terminal" },
  "terminal.new": { label: "New Terminal Tab", shortLabel: "New Term", group: "Terminal" },
  "terminal.close": { label: "Close Terminal Tab", shortLabel: "Close Term", group: "Terminal" },
  "terminal.previous": { label: "Previous Terminal Tab", shortLabel: "Prev Term", group: "Terminal" },
  "terminal.next": { label: "Next Terminal Tab", shortLabel: "Next Term", group: "Terminal" },

  // Preview
  "preview.toggle": { label: "Toggle Preview & Media", shortLabel: "Preview", group: "Preview" },
  "preview.refresh": { label: "Refresh Preview Sessions", shortLabel: "Refresh", group: "Preview" },
  "preview.focusUrl": { label: "Focus / Open Preview URL", shortLabel: "Focus URL", group: "Preview" },
  "preview.find": { label: "Filter Preview Sessions", shortLabel: "Find Preview", group: "Preview" },
  "preview.zoomIn": {
    label: "Zoom In Preview",
    shortLabel: "Zoom In",
    group: "Preview",
    desktopOnlyReason: "Preview zoom is only available in the desktop/web app",
  },
  "preview.zoomOut": {
    label: "Zoom Out Preview",
    shortLabel: "Zoom Out",
    group: "Preview",
    desktopOnlyReason: "Preview zoom is only available in the desktop/web app",
  },
  "preview.resetZoom": {
    label: "Reset Preview Zoom",
    shortLabel: "Reset Zoom",
    group: "Preview",
    desktopOnlyReason: "Preview zoom is only available in the desktop/web app",
  },

  // Usage
  "usage.open": { label: "Open Usage & Quotas", shortLabel: "Usage", group: "Usage" },
  "usage.cost": { label: "Usage: Cost Tab", shortLabel: "Cost", group: "Usage" },
  "usage.tokens": { label: "Usage: Tokens Tab", shortLabel: "Tokens", group: "Usage" },
  "usage.limits": { label: "Usage: Quotas & Limits Tab", shortLabel: "Limits", group: "Usage" },
  "usage.period.day": { label: "Usage Window: 24 Hours", shortLabel: "24h", group: "Usage" },
  "usage.period.week": { label: "Usage Window: 7 Days", shortLabel: "7d", group: "Usage" },
  "usage.period.month": { label: "Usage Window: 30 Days", shortLabel: "30d", group: "Usage" },
  "usage.period.quarter": { label: "Usage Window: 90 Days", shortLabel: "90d", group: "Usage" },

  // Appearance
  "theme.select": { label: "Select Theme", shortLabel: "Theme", group: "Appearance" },
  "appearance.cycle": { label: "Cycle Light / Dark Appearance", shortLabel: "Appearance", group: "Appearance" },
  "themeEditor.toggle": { label: "Open Appearance & Theme Settings", shortLabel: "Theme Editor", group: "Appearance" },
  "nerdFonts.toggle": { label: "Toggle Nerd Font Icons", shortLabel: "Nerd Fonts", group: "Appearance" },
  "transparentBg.toggle": { label: "Toggle Transparent Background", shortLabel: "Transparent", group: "Appearance" },
  "compactChrome.cycle": { label: "Cycle Compact Chrome Mode", shortLabel: "Compact", group: "Appearance" },
  "ansiColors.toggle": { label: "Toggle ANSI-16 Terminal Palette", shortLabel: "ANSI Colors", group: "Appearance" },
  "zenMode.toggle": { label: "Toggle Zen Chrome", shortLabel: "Zen Chrome", group: "Appearance" },

  // Composer & Chat
  "composer.stash": { label: "Stash / Restore Prompt", shortLabel: "Stash", group: "Composer" },
  "composer.sendAlternate": { label: "Send Prompt (Alternate Follow-up Mode)", shortLabel: "Send Alt", group: "Composer" },
  "composer.sendBackground": { label: "Send Prompt in Background", shortLabel: "Send Bg", group: "Composer" },
  "composer.sendAndNewThread": { label: "Send Prompt & Start New Thread", shortLabel: "Send + New", group: "Composer" },
  "composer.sendAndNextThread": { label: "Send Prompt & Jump to Next Thread", shortLabel: "Send + Next", group: "Composer" },
  "composer.dictation": {
    label: "Toggle Voice Dictation",
    shortLabel: "Dictation",
    group: "Composer",
    desktopOnlyReason: "Voice dictation is only available in the desktop app",
  },
  "composer.host": { label: "Pick Target Environment / Host", shortLabel: "Host Picker", group: "Composer" },
  "composer.cycleHost": { label: "Cycle Target Environment / Host", shortLabel: "Cycle Host", group: "Composer" },
  "composer.effort": { label: "Switch Effort / Thinking", shortLabel: "Effort", group: "Composer" },
  "composer.increaseEffort": { label: "Increase Effort / Thinking", shortLabel: "Effort +", group: "Composer" },
  "composer.decreaseEffort": { label: "Decrease Effort / Thinking", shortLabel: "Effort -", group: "Composer" },
  "composer.mode": { label: "Cycle Permission Mode", shortLabel: "Mode", group: "Composer" },
  "composer.togglePlanMode": { label: "Toggle Plan Mode", shortLabel: "Plan Mode", group: "Composer" },
  "composer.workspace": { label: "Toggle Local / Worktree", shortLabel: "Workspace", group: "Composer" },
  "composer.previousWorktree": { label: "Use Previous Project Worktree", shortLabel: "Prev Worktree", group: "Composer" },
  "composer.branch": { label: "Pick Base Branch", shortLabel: "Branch", group: "Composer" },
  "chat.new": { label: "New Thread", shortLabel: "New Thread", group: "Composer" },
  "chat.newLocal": { label: "New Local Thread", shortLabel: "New Local", group: "Composer" },
  "chat.newWithoutProject": { label: "New Scratch Thread (No Project)", shortLabel: "New Scratch", group: "Composer" },
  "chat.find": { label: "Find in Thread", shortLabel: "Find", group: "Thread" },
  "chat.citeSelection": { label: "Cite Focused Block / Selection", shortLabel: "Cite", group: "Composer" },

  // Model Picker
  "modelPicker.toggle": { label: "Switch Model", shortLabel: "Model", group: "Model Picker" },
  "modelPicker.previousProvider": { label: "Previous Model Provider", shortLabel: "Prev Provider", group: "Model Picker" },
  "modelPicker.nextProvider": { label: "Next Model Provider", shortLabel: "Next Provider", group: "Model Picker" },
  "modelPicker.jump.1": { label: "Select Model #1", shortLabel: "Model 1", group: "Model Picker" },
  "modelPicker.jump.2": { label: "Select Model #2", shortLabel: "Model 2", group: "Model Picker" },
  "modelPicker.jump.3": { label: "Select Model #3", shortLabel: "Model 3", group: "Model Picker" },
  "modelPicker.jump.4": { label: "Select Model #4", shortLabel: "Model 4", group: "Model Picker" },
  "modelPicker.jump.5": { label: "Select Model #5", shortLabel: "Model 5", group: "Model Picker" },
  "modelPicker.jump.6": { label: "Select Model #6", shortLabel: "Model 6", group: "Model Picker" },
  "modelPicker.jump.7": { label: "Select Model #7", shortLabel: "Model 7", group: "Model Picker" },
  "modelPicker.jump.8": { label: "Select Model #8", shortLabel: "Model 8", group: "Model Picker" },
  "modelPicker.jump.9": { label: "Select Model #9", shortLabel: "Model 9", group: "Model Picker" },

  // Thread
  "thread.stop": { label: "Stop Active Turn", shortLabel: "Stop", group: "Thread" },
  "thread.steerQueuedMessage": { label: "Steer Queued Follow-up Now", shortLabel: "Steer Queued", group: "Thread" },
  "thread.editQueuedMessage": { label: "Edit Queued Follow-up in Composer", shortLabel: "Edit Queued", group: "Thread" },
  "thread.resumeQueue": { label: "Resume Held Queue", shortLabel: "Resume Queue", group: "Thread" },
  "thread.previous": { label: "Previous Thread", shortLabel: "Prev Thread", group: "Thread" },
  "thread.next": { label: "Next Thread", shortLabel: "Next Thread", group: "Thread" },
  "thread.previousTurn": { label: "Previous Turn in Transcript", shortLabel: "Prev Turn", group: "Thread" },
  "thread.nextTurn": { label: "Next Turn in Transcript", shortLabel: "Next Turn", group: "Thread" },
  "thread.recent.next": { label: "Next Recent Thread", shortLabel: "Recent Next", group: "Thread" },
  "thread.recent.previous": { label: "Previous Recent Thread", shortLabel: "Recent Prev", group: "Thread" },
  "thread.copyReference": { label: "Copy Active Reference / URL", shortLabel: "Copy Ref", group: "Thread" },
  "thread.toggleRead": { label: "Toggle Thread Read / Unread", shortLabel: "Toggle Read", group: "Thread" },
  "thread.settle": { label: "Settle / Un-settle Thread", shortLabel: "Settle", group: "Thread" },
  "thread.pin": { label: "Pin / Unpin Thread", shortLabel: "Pin", group: "Thread" },
  "thread.popout": { label: "Pop Out Thread Pane", shortLabel: "Pop Out", group: "Thread" },
  "thread.regenerateTitle": { label: "Regenerate Thread Title", shortLabel: "Regen Title", group: "Thread" },
  "thread.undo": { label: "Undo / Revert Checkpoint", shortLabel: "Undo", group: "Thread" },
  "thread.scrollTop": { label: "Scroll to Top", shortLabel: "Top", group: "Thread" },
  "thread.goToFile": { label: "Go to Referenced File / Files Pane", shortLabel: "Go File", group: "Thread" },
  "thread.scrollHalfPageDown": { label: "Scroll Half-Page Down", shortLabel: "Half Down", group: "Thread" },
  "thread.scrollHalfPageUp": { label: "Scroll Half-Page Up", shortLabel: "Half Up", group: "Thread" },
  "thread.jump.1": { label: "Jump to Thread #1", shortLabel: "Thread 1", group: "Thread" },
  "thread.jump.2": { label: "Jump to Thread #2", shortLabel: "Thread 2", group: "Thread" },
  "thread.jump.3": { label: "Jump to Thread #3", shortLabel: "Thread 3", group: "Thread" },
  "thread.jump.4": { label: "Jump to Thread #4", shortLabel: "Thread 4", group: "Thread" },
  "thread.jump.5": { label: "Jump to Thread #5", shortLabel: "Thread 5", group: "Thread" },
  "thread.jump.6": { label: "Jump to Thread #6", shortLabel: "Thread 6", group: "Thread" },
  "thread.jump.7": { label: "Jump to Thread #7", shortLabel: "Thread 7", group: "Thread" },
  "thread.jump.8": { label: "Jump to Thread #8", shortLabel: "Thread 8", group: "Thread" },
  "thread.jump.9": { label: "Jump to Thread #9", shortLabel: "Thread 9", group: "Thread" },

  // Session
  "session.detach": { label: "Detach Session (Keep Daemon Warm)", shortLabel: "Detach", group: "Session" },
  "session.quit": { label: "Quit t3pane Session", shortLabel: "Quit", group: "Session" },
};

export function getCommandMetadata(command: TuiKeybindingCommand): CommandMetadata {
  if (command in COMMAND_METADATA) {
    return COMMAND_METADATA[command as StaticTuiKeybindingCommand];
  }
  const scriptId = extractScriptCommandId(command);
  if (scriptId) {
    return {
      label: `Run Project Script "${scriptId}"`,
      shortLabel: `Script: ${scriptId}`,
      group: "Workspace",
    };
  }
  return {
    label: command,
    shortLabel: command,
    group: "Workspace",
  };
}
