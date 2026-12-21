import type { IssueInvolvement, IssueListState } from "@t3tools/contracts";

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

export const ISSUE_STATE_FILTER_ORDER: ReadonlyArray<IssueListState> = ["open", "closed", "all"];

export const ISSUE_INVOLVEMENT_FILTER_ORDER: ReadonlyArray<IssueInvolvement> = [
  "all",
  "assigned",
  "authored",
];

function cycleFilterOption<T>(options: ReadonlyArray<T>, current: T, delta: 1 | -1): T {
  const idx = options.indexOf(current);
  const base = idx >= 0 ? idx : 0;
  return options[(base + delta + options.length) % options.length]!;
}

export function cycleIssueStateFilter(
  current: IssueListState,
  delta: 1 | -1 = 1,
): IssueListState {
  return cycleFilterOption(ISSUE_STATE_FILTER_ORDER, current, delta);
}

export function cycleIssueInvolvementFilter(
  current: IssueInvolvement,
  delta: 1 | -1 = 1,
): IssueInvolvement {
  return cycleFilterOption(ISSUE_INVOLVEMENT_FILTER_ORDER, current, delta);
}

export function resolveIssueFilterKeyAction(key: {
  readonly name: string;
  readonly ctrl?: boolean;
  readonly option?: boolean;
  readonly meta?: boolean;
  readonly super?: boolean;
  readonly shift?: boolean;
}): "cycle-state" | "cycle-involvement" | null {
  if (key.ctrl || key.option || key.meta || key.super || key.shift) return null;
  if (key.name === "f") return "cycle-state";
  if (key.name === "w") return "cycle-involvement";
  return null;
}

function compactScopeForWidth(scope: string, maxWidth: number): string {
  if (scope.length <= maxWidth) return scope;
  if (maxWidth <= 1) return "…";
  const slashIdx = scope.lastIndexOf("/");
  if (slashIdx > 0 && slashIdx < scope.length - 1) {
    const repo = scope.slice(slashIdx + 1);
    const owner = scope.slice(0, slashIdx);
    // Preserve the repository segment when shortening `owner/repo` so multi-repo
    // lists under the same organization remain distinguishable.
    if (repo.length + 2 <= maxWidth) {
      const ownerPrefixLen = maxWidth - repo.length - 2; // 2 chars for "…/"
      return `${owner.slice(0, ownerPrefixLen)}…/${repo}`;
    }
    if (repo.length <= maxWidth) return repo;
  }
  return `${scope.slice(0, maxWidth - 1)}…`;
}

export function formatIssueRowMeta(
  issue: {
    readonly scope: string;
    readonly tracker: string;
    readonly state: { readonly name: string };
  },
  maxWidth?: number,
): string {
  const scope = issue.scope.trim();
  const tracker = issue.tracker.trim();
  const stateName = issue.state.name.trim();
  const suffixParts = [tracker, stateName].filter((part) => part.length > 0);
  const full = [scope, ...suffixParts].filter((part) => part.length > 0).join(" · ");

  if (maxWidth === undefined || full.length <= maxWidth) {
    return full;
  }

  const budget = Math.max(1, Math.floor(maxWidth));
  if (scope.length > 0 && suffixParts.length > 0) {
    const suffix = ` · ${suffixParts.join(" · ")}`;
    const scopeBudget = budget - suffix.length;
    if (scopeBudget >= 6) {
      return `${compactScopeForWidth(scope, scopeBudget)}${suffix}`;
    }
  }

  return budget <= 1 ? "…" : `${full.slice(0, budget - 1)}…`;
}

export interface IssueDetailHeaderLayout {
  readonly stacked: boolean;
  readonly actionsGap: 1 | 2;
  readonly titleMaxChars: number;
}

/**
 * Computes the Issues detail header layout so `t Thread`, `c Comment`, and `o open`
 * stay visible without clipping at standard and narrow pane widths.
 */
export function computeIssueDetailHeaderLayout(detailWidth: number): IssueDetailHeaderLayout {
  const w = Math.max(1, Math.floor(detailWidth));
  if (w < 46) {
    return {
      stacked: true,
      actionsGap: 1,
      titleMaxChars: Math.max(12, w - 2),
    };
  }
  // Action widths: "t Thread" (8) + "c Comment" (9) + "o open" (6) = 23 chars
  // Plus 2 gaps between 3 actions, 2 chars horizontal padding, and 1 char gap between title & actions.
  const actionsGap: 1 | 2 = w < 54 ? 1 : 2;
  const reservedForActions = 23 + actionsGap * 2 + 3;
  return {
    stacked: false,
    actionsGap,
    titleMaxChars: Math.max(12, w - reservedForActions),
  };
}
