// ---------------------------------------------------------------------------
// Diffs surface helpers
// ---------------------------------------------------------------------------

export function resolveFullThreadDiffTurnCount(
  diffScope: "branch" | "unstaged" | "latest",
  checkpoints: ReadonlyArray<{ readonly checkpointTurnCount: number }>,
): number | null {
  if (diffScope !== "latest") return null;
  const latestTurn = checkpoints.at(-1)?.checkpointTurnCount ?? null;
  if (latestTurn === null || latestTurn <= 0) return null;
  return latestTurn;
}

// ---------------------------------------------------------------------------
// Files surface helpers
// ---------------------------------------------------------------------------

export type FileRowHighlightKind = "active-and-cursor" | "active" | "cursor" | "none";

export interface FileRowVisualState {
  readonly kind: FileRowHighlightKind;
  readonly showActiveRail: boolean;
  readonly showCursorGlyph: boolean;
  readonly backgroundRole: "sidebarRowActive" | "sidebarRowHover" | null;
  readonly labelFgRole: "accent" | "text" | "sidebarForeground";
  readonly bold: boolean;
}

export function deriveFileRowVisualState(
  isCursor: boolean,
  isActiveFile: boolean,
  isDirectory = false,
): FileRowVisualState {
  if (isCursor && isActiveFile) {
    return {
      kind: "active-and-cursor",
      showActiveRail: true,
      showCursorGlyph: true,
      backgroundRole: "sidebarRowActive",
      labelFgRole: isDirectory ? "accent" : "text",
      bold: true,
    };
  }
  if (isActiveFile) {
    return {
      kind: "active",
      showActiveRail: true,
      showCursorGlyph: false,
      backgroundRole: "sidebarRowActive",
      labelFgRole: "accent",
      bold: true,
    };
  }
  if (isCursor) {
    return {
      kind: "cursor",
      showActiveRail: false,
      showCursorGlyph: true,
      backgroundRole: "sidebarRowHover",
      labelFgRole: isDirectory ? "accent" : "text",
      bold: false,
    };
  }
  return {
    kind: "none",
    showActiveRail: false,
    showCursorGlyph: false,
    backgroundRole: null,
    labelFgRole: isDirectory ? "accent" : "sidebarForeground",
    bold: false,
  };
}

export function resolveSelectedFilePathForCwd(
  selectedPath: string | null,
  selectedCwd: string | null,
  currentCwd: string | null,
): string | null {
  if (!selectedPath || !currentCwd) return null;
  if (selectedCwd !== null && selectedCwd !== currentCwd) return null;
  return selectedPath;
}

export function isSelectedFileStaleForCwd(
  selectedPath: string | null,
  selectedCwd: string | null,
  nextCwd: string | null,
  prevCwd: string | null | undefined,
): boolean {
  if (selectedPath === null) return false;
  return (
    nextCwd === null ||
    (selectedCwd !== null && selectedCwd !== nextCwd) ||
    (selectedCwd === null && prevCwd !== null && prevCwd !== undefined)
  );
}

// ---------------------------------------------------------------------------
// Issues surface helpers
// ---------------------------------------------------------------------------

export function resolveIssueIdentity(
  issue: {
    readonly projectId: string;
    readonly tracker: string;
    readonly scope: string;
    readonly key: string;
  } | null,
): string | null {
  if (!issue) return null;
  return `${issue.projectId}:${issue.tracker}:${issue.scope}:${issue.key}`;
}

// ---------------------------------------------------------------------------
// Single-pane sidebar focus / toggle routing
// ---------------------------------------------------------------------------

export interface SinglePaneSidebarState {
  readonly sidebarVisible: boolean;
  readonly focusedRegion: "sidebar" | "main" | "right";
  readonly rightPanelMaximized: boolean;
}

/**
 * Pure routing helper for toggling or focusing the Sidebar in single-pane mode:
 * - Opening a hidden (or maximized-right-obscured) Sidebar immediately focuses it.
 * - Toggling a visible Sidebar hides it and returns focus to `main` if Sidebar was focused.
 * - Focusing the Sidebar guarantees it is visible and focused.
 */
export function resolveSinglePaneSidebarAction(
  state: SinglePaneSidebarState,
  action: "toggle" | "focus",
): SinglePaneSidebarState {
  if (action === "focus" || !state.sidebarVisible || state.rightPanelMaximized) {
    return {
      sidebarVisible: true,
      focusedRegion: "sidebar",
      rightPanelMaximized: false,
    };
  }
  return {
    sidebarVisible: false,
    focusedRegion: state.focusedRegion === "sidebar" ? "main" : state.focusedRegion,
    rightPanelMaximized: false,
  };
}
