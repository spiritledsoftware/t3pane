import type { IssueInvolvement, IssueListState } from "@t3tools/contracts";
import {
  cycleFilterOption,
  resolveSurfaceFilterKeyAction,
  type SurfaceFilterKeyAction,
  type SurfaceFilterKeyEvent,
} from "./secondarySurfaces.ts";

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

export function cycleIssueStateFilter(current: IssueListState): IssueListState {
  return cycleFilterOption(ISSUE_STATE_FILTER_ORDER, current);
}

export function cycleIssueInvolvementFilter(current: IssueInvolvement): IssueInvolvement {
  return cycleFilterOption(ISSUE_INVOLVEMENT_FILTER_ORDER, current);
}

export function resolveIssueFilterKeyAction(key: SurfaceFilterKeyEvent): SurfaceFilterKeyAction {
  return resolveSurfaceFilterKeyAction(key);
}

function truncateSegment(text: string, maxWidth: number): string {
  if (text.length <= maxWidth) return text;
  if (maxWidth <= 1) return "…";
  return `${text.slice(0, maxWidth - 1).trimEnd()}…`;
}

function compactScopeForWidth(scope: string, maxWidth: number): string {
  if (scope.length <= maxWidth) return scope;
  if (maxWidth <= 1) return "…";
  const slashIdx = scope.lastIndexOf("/");
  if (slashIdx > 0 && slashIdx < scope.length - 1) {
    const repo = scope.slice(slashIdx + 1);
    const owner = scope.slice(0, slashIdx);
    // Always prioritize the repository segment when shortening `owner/repo` so
    // multi-repo lists under the same organization remain distinguishable.
    if (repo.length + 2 <= maxWidth) {
      const ownerPrefixLen = maxWidth - repo.length - 2; // 2 chars for "…/"
      return `${owner.slice(0, ownerPrefixLen)}…/${repo}`;
    }
    if (repo.length <= maxWidth) return repo;
    return truncateSegment(repo, maxWidth);
  }
  return truncateSegment(scope, maxWidth);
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
    const fullSuffix = ` · ${suffixParts.join(" · ")}`;
    const scopeBudget = budget - fullSuffix.length;
    if (scopeBudget >= 6) {
      return `${compactScopeForWidth(scope, scopeBudget)}${fullSuffix}`;
    }

    // Tight pane width: allocate a compact budget across scope, tracker, and state
    // so every multi-repo row retains its repo name alongside tracker and state.
    const sepLen = 3 * suffixParts.length; // " · " per suffix part
    const avail = budget - sepLen;
    if (suffixParts.length === 2 && avail >= 9) {
      let trackerLen = Math.min(tracker.length, Math.max(3, Math.floor(avail * 0.28)));
      let stateLen = Math.min(stateName.length, Math.max(3, Math.floor(avail * 0.28)));
      const scopeLen = avail - trackerLen - stateLen;
      const compactedScope = compactScopeForWidth(scope, scopeLen);
      let spare = scopeLen - compactedScope.length;
      if (spare > 0 && stateLen < stateName.length) {
        const add = Math.min(spare, stateName.length - stateLen);
        stateLen += add;
        spare -= add;
      }
      if (spare > 0 && trackerLen < tracker.length) {
        const add = Math.min(spare, tracker.length - trackerLen);
        trackerLen += add;
      }
      return `${compactedScope} · ${truncateSegment(tracker, trackerLen)} · ${truncateSegment(stateName, stateLen)}`;
    }
    if (suffixParts.length === 1 && avail >= 6) {
      const only = suffixParts[0]!;
      let suffixLen = Math.min(only.length, Math.max(3, Math.floor(avail * 0.4)));
      const scopeLen = avail - suffixLen;
      const compactedScope = compactScopeForWidth(scope, scopeLen);
      const spare = scopeLen - compactedScope.length;
      if (spare > 0 && suffixLen < only.length) {
        suffixLen += Math.min(spare, only.length - suffixLen);
      }
      return `${compactedScope} · ${truncateSegment(only, suffixLen)}`;
    }
  }

  return truncateSegment(full, budget);
}
