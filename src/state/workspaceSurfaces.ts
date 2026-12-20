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
  readonly bold: boolean;
}

export function deriveFileRowVisualState(
  isCursor: boolean,
  isActiveFile: boolean,
): FileRowVisualState {
  if (isCursor && isActiveFile) {
    return {
      kind: "active-and-cursor",
      showActiveRail: true,
      showCursorGlyph: true,
      backgroundRole: "sidebarRowActive",
      bold: true,
    };
  }
  if (isActiveFile) {
    return {
      kind: "active",
      showActiveRail: true,
      showCursorGlyph: false,
      backgroundRole: "sidebarRowActive",
      bold: true,
    };
  }
  if (isCursor) {
    return {
      kind: "cursor",
      showActiveRail: false,
      showCursorGlyph: true,
      backgroundRole: "sidebarRowHover",
      bold: false,
    };
  }
  return {
    kind: "none",
    showActiveRail: false,
    showCursorGlyph: false,
    backgroundRole: null,
    bold: false,
  };
}

export function shouldResetSelectedFilePath(
  prevCwd: string | null | undefined,
  nextCwd: string | null,
): boolean {
  return prevCwd !== undefined && prevCwd !== nextCwd;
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
