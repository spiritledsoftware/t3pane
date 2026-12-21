/**
 * Pure pane-width allocation and responsive layout helpers for `SinglePaneShell`
 * and secondary Surfaces so every Surface adapts to its own rendered pane width
 * rather than full terminal width.
 */

export interface SinglePaneLayoutInput {
  readonly terminalWidth: number;
  readonly sidebarRequested: boolean;
  readonly hasRightPanel: boolean;
  readonly rightMaximized: boolean;
}

export interface SinglePaneLayout {
  readonly showSidebar: boolean;
  readonly sidebarWidth: number;
  readonly showMain: boolean;
  readonly mainWidth: number;
  readonly showRight: boolean;
  readonly rightWidth: number;
  readonly rightInnerWidth: number;
}

export type SinglePaneFocusRegion = "sidebar" | "main" | "right";

const MIN_MAIN_WIDTH_WITH_SPLIT = 28;
const MIN_MAIN_WIDTH_NO_SPLIT = 24;

export function computeSinglePaneLayout(input: SinglePaneLayoutInput): SinglePaneLayout {
  const w = Math.max(1, Math.floor(input.terminalWidth));

  if (input.hasRightPanel && input.rightMaximized) {
    return {
      showSidebar: false,
      sidebarWidth: 0,
      showMain: false,
      mainWidth: 0,
      showRight: true,
      rightWidth: w,
      rightInnerWidth: w,
    };
  }

  if (!input.hasRightPanel) {
    if (!input.sidebarRequested) {
      return {
        showSidebar: false,
        sidebarWidth: 0,
        showMain: true,
        mainWidth: w,
        showRight: false,
        rightWidth: 0,
        rightInnerWidth: 0,
      };
    }

    const desiredSidebar = w < 90 ? 24 : 30;
    const maxSidebar = Math.max(0, w - MIN_MAIN_WIDTH_NO_SPLIT);
    const sidebarWidth = Math.min(desiredSidebar, maxSidebar);
    const showSidebar = sidebarWidth >= 16;
    const effectiveSidebar = showSidebar ? sidebarWidth : 0;

    return {
      showSidebar,
      sidebarWidth: effectiveSidebar,
      showMain: true,
      mainWidth: Math.max(1, w - effectiveSidebar),
      showRight: false,
      rightWidth: 0,
      rightInnerWidth: 0,
    };
  }

  // Right split panel is open and not maximized
  const rightWidth = Math.min(Math.max(42, Math.floor(w * 0.42)), Math.floor(w * 0.5));
  const rightInnerWidth = Math.max(1, rightWidth - 1); // 1-col left border

  // Shrink or auto-hide the Sidebar whenever needed to protect a readable center Surface
  let sidebarWidth = input.sidebarRequested ? 30 : 0;
  if (sidebarWidth > 0 && w - sidebarWidth - rightWidth < MIN_MAIN_WIDTH_WITH_SPLIT) {
    sidebarWidth = 24;
  }
  if (sidebarWidth > 0 && w - sidebarWidth - rightWidth < MIN_MAIN_WIDTH_WITH_SPLIT) {
    sidebarWidth = 0;
  }

  const showSidebar = sidebarWidth > 0;
  const mainWidth = Math.max(1, w - sidebarWidth - rightWidth);

  return {
    showSidebar,
    sidebarWidth,
    showMain: true,
    mainWidth,
    showRight: true,
    rightWidth,
    rightInnerWidth,
  };
}

/**
 * Returns the mounted focusable regions in `SinglePaneShell` for `F6` / `Shift+F6` cycling,
 * automatically excluding the Sidebar when narrow-viewport allocation hides it.
 */
export function computeSinglePaneFocusRegions(
  input: SinglePaneLayoutInput,
): ReadonlyArray<SinglePaneFocusRegion> {
  const layout = computeSinglePaneLayout(input);
  const regions: SinglePaneFocusRegion[] = [];
  if (layout.showSidebar) regions.push("sidebar");
  if (layout.showMain) regions.push("main");
  if (layout.showRight) regions.push("right");
  return regions;
}

export interface TwoColumnLayout {
  readonly mode: "split" | "stacked";
  readonly listWidth: number;
  readonly detailWidth: number;
  readonly stackedListHeight: number;
}

export function computeTwoColumnLayout(paneWidth: number, paneHeight: number): TwoColumnLayout {
  const w = Math.max(1, Math.floor(paneWidth));
  const h = Math.max(1, Math.floor(paneHeight));

  if (w < 68) {
    const stackedListHeight = h >= 30 ? 8 : h >= 20 ? 6 : 4;
    return {
      mode: "stacked",
      listWidth: w,
      detailWidth: w,
      stackedListHeight,
    };
  }

  const listWidth = w >= 96 ? 34 : Math.max(24, Math.min(30, Math.floor(w * 0.36)));
  return {
    mode: "split",
    listWidth,
    detailWidth: Math.max(1, w - listWidth - 1),
    stackedListHeight: 0,
  };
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

export interface DiffPaneLayout {
  readonly treeMode: "split" | "stacked";
  readonly treeWidth: number;
  readonly stackedTreeMaxHeight: number;
  readonly diffAreaWidth: number;
  readonly allowSplitDiff: boolean;
  readonly showLayoutToggleInHeader: boolean;
  readonly showHeaderSubtitle: boolean;
  readonly compactHeaderTabs: boolean;
  readonly toolbarGap: number;
  readonly showBranchLabel: boolean;
  readonly branchMaxChars: number;
  readonly worktreesLabel: string;
  readonly showStage: boolean;
  readonly showUnstage: boolean;
  readonly showCommit: boolean;
  readonly showPush: boolean;
  readonly refreshLabel: string;
  readonly showDiffHeaderPips: boolean;
}

export function computeDiffPaneLayout(paneWidth: number, paneHeight: number): DiffPaneLayout {
  const w = Math.max(1, Math.floor(paneWidth));
  const h = Math.max(1, Math.floor(paneHeight));

  const treeMode = w < 68 ? "stacked" : "split";
  const treeWidth = treeMode === "stacked" ? w : w >= 96 ? 32 : 24;
  const stackedTreeMaxHeight = h < 20 ? 3 : 5;
  const diffAreaWidth = treeMode === "stacked" ? w : Math.max(1, w - treeWidth - 1);

  return {
    treeMode,
    treeWidth,
    stackedTreeMaxHeight,
    diffAreaWidth,
    allowSplitDiff: w >= 96,
    showLayoutToggleInHeader: w >= 66,
    showHeaderSubtitle: w >= 56,
    compactHeaderTabs: w < 64,
    toolbarGap: w < 72 ? 1 : 2,
    showBranchLabel: w >= 46,
    branchMaxChars: w < 64 ? 10 : 14,
    worktreesLabel: w >= 62 ? "Worktrees" : "WT",
    showStage: w >= 36,
    showUnstage: w >= 78,
    showCommit: w >= 44,
    showPush: w >= 68,
    refreshLabel: w >= 56 ? "Refresh" : "Ref",
    showDiffHeaderPips: diffAreaWidth >= 50,
  };
}

export interface WorktreeDrawerLayout {
  readonly stackHeaderActions: boolean;
  readonly compactActionLabels: boolean;
  readonly twoLineRows: boolean;
  readonly branchMaxChars: number;
  readonly pathMaxChars: number;
}

export function computeWorktreeDrawerLayout(paneWidth: number): WorktreeDrawerLayout {
  const w = Math.max(1, Math.floor(paneWidth));
  const inner = Math.max(16, w - 2);
  const stackHeaderActions = w < 68;
  const compactActionLabels = w < 46;
  const twoLineRows = inner < 54;

  if (twoLineRows) {
    return {
      stackHeaderActions,
      compactActionLabels,
      twoLineRows: true,
      branchMaxChars: Math.max(10, inner - 12),
      pathMaxChars: Math.max(12, inner - 4),
    };
  }

  const branchMaxChars = Math.max(14, Math.min(28, Math.floor(inner * 0.42)));
  // Reserve 12 chars for ` · ` + 7-char SHA + 2-col gap/padding
  const pathMaxChars = Math.max(12, Math.min(42, inner - branchMaxChars - 12));

  return {
    stackHeaderActions,
    compactActionLabels,
    twoLineRows: false,
    branchMaxChars,
    pathMaxChars,
  };
}

export interface FilesPaneLayout {
  readonly singleColumn: boolean;
  readonly treeWidth: number;
  readonly listNameMaxChars: number;
  readonly headerSubtitleMaxChars: number;
  readonly showGrepAction: boolean;
}

export function computeFilesPaneLayout(paneWidth: number): FilesPaneLayout {
  const w = Math.max(1, Math.floor(paneWidth));
  const singleColumn = w < 68;
  const treeWidth = singleColumn ? w : w >= 90 ? 30 : 24;
  const showGrepAction = w >= 40;
  // Reserve fixed header chrome ("Files " + optional "Tab Preview" + optional "SPC / grep" + close + gaps/padding)
  const fixedHeaderChrome = singleColumn ? (showGrepAction ? 34 : 23) : 22;
  const rawSubtitleBudget = w - fixedHeaderChrome;

  return {
    singleColumn,
    treeWidth,
    listNameMaxChars: Math.max(10, treeWidth - 6),
    headerSubtitleMaxChars: rawSubtitleBudget >= 8 ? rawSubtitleBudget : 0,
    showGrepAction,
  };
}

export interface UsageBarWidthInput {
  readonly railInnerWidth: number;
  readonly labelWidth: number;
  readonly valueWidth: number;
  readonly maxBarWidth?: number;
}

export function computeUsageRailInnerWidth(paneWidth: number): number {
  return Math.max(8, Math.floor(paneWidth) - 6);
}

/**
 * Computes a horizontal bar width that fits `label + gap + bar + gap + value`
 * on a single line inside a `RailBlock`.
 * Returns 0 when the pane is too narrow to show a meaningful bar without wrapping.
 */
export function computeUsageBarWidth(input: UsageBarWidthInput): number {
  const railInnerWidth = Math.max(8, Math.floor(input.railInnerWidth));
  const maxBar = input.maxBarWidth ?? 26;
  const available = railInnerWidth - input.labelWidth - input.valueWidth - 2;
  if (available < 3) return 0;
  return Math.min(maxBar, available);
}

export interface UsagePaneLayout {
  readonly railInnerWidth: number;
  readonly stackKpiStrip: boolean;
  readonly showKpiSparkline: boolean;
  readonly showHeaderSubtitle: boolean;
  readonly compactHeaderTabs: boolean;
  readonly shortHeaderTabs: boolean;
  readonly compactModelsRow: boolean;
  readonly compositionBarWidth: number;
  readonly activitySparklineWidth: number;
  readonly providerLabelWidth: number;
  readonly modelNameMaxChars: number;
  readonly limitLabelMaxChars: number;
  readonly limitsBarWidth: number;
}

export function computeUsagePaneLayout(paneWidth: number): UsagePaneLayout {
  const w = Math.max(1, Math.floor(paneWidth));
  const railInnerWidth = computeUsageRailInnerWidth(w);
  const compactModelsRow = railInnerWidth < 36;

  return {
    railInnerWidth,
    stackKpiStrip: w < 68,
    showKpiSparkline: w >= 96,
    showHeaderSubtitle: w >= 72,
    compactHeaderTabs: w < 68,
    shortHeaderTabs: w < 44,
    compactModelsRow,
    compositionBarWidth: Math.max(8, Math.min(48, railInnerWidth)),
    activitySparklineWidth: Math.max(0, Math.min(48, railInnerWidth - 18)),
    providerLabelWidth: w < 56 ? 9 : 13,
    modelNameMaxChars: Math.max(8, Math.min(44, railInnerWidth - (compactModelsRow ? 16 : 24))),
    limitLabelMaxChars: Math.max(8, Math.min(44, railInnerWidth - 20)),
    limitsBarWidth: Math.max(6, Math.min(32, railInnerWidth - 22)),
  };
}

export interface KeyHintItem {
  readonly key: string;
  readonly label: string;
}

/**
 * Selects the longest prefix of key hints that fits within `availableWidth`
 * without clipping any hint label mid-word.
 */
export function fitKeyHints(
  hints: ReadonlyArray<KeyHintItem>,
  availableWidth: number,
  gap = 2,
): ReadonlyArray<KeyHintItem> {
  const budget = Math.max(0, Math.floor(availableWidth));
  if (hints.length === 0 || budget === 0) return [];

  const out: KeyHintItem[] = [];
  let used = 0;
  for (const hint of hints) {
    const itemWidth = hint.key.length + 1 + hint.label.length;
    const needed = out.length === 0 ? itemWidth : gap + itemWidth;
    if (used + needed > budget) break;
    out.push(hint);
    used += needed;
  }
  return out;
}
