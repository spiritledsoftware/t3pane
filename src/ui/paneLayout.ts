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

const NARROW_SPLIT_AUTO_HIDE_SIDEBAR_MAX = 90;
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

  if (!input.sidebarRequested || w <= NARROW_SPLIT_AUTO_HIDE_SIDEBAR_MAX) {
    const mainWidth = Math.max(1, w - rightWidth);
    return {
      showSidebar: false,
      sidebarWidth: 0,
      showMain: true,
      mainWidth,
      showRight: true,
      rightWidth,
      rightInnerWidth,
    };
  }

  // Wide viewport (> 90 cols) with sidebar requested: shrink or hide sidebar if needed to protect mainWidth
  let sidebarWidth = 30;
  if (w - sidebarWidth - rightWidth < MIN_MAIN_WIDTH_WITH_SPLIT) {
    sidebarWidth = 24;
  }
  if (w - sidebarWidth - rightWidth < MIN_MAIN_WIDTH_WITH_SPLIT) {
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
  // Reserve 10 chars for ` · ` + 7-char SHA + 1-col gap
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
  readonly previewWidth: number;
  readonly listNameMaxChars: number;
  readonly headerSubtitleMaxChars: number;
  readonly showGrepAction: boolean;
}

export function computeFilesPaneLayout(paneWidth: number): FilesPaneLayout {
  const w = Math.max(1, Math.floor(paneWidth));
  const singleColumn = w < 68;
  const treeWidth = singleColumn ? w : w >= 90 ? 30 : 24;
  const previewWidth = singleColumn ? w : Math.max(1, w - treeWidth - 1);

  return {
    singleColumn,
    treeWidth,
    previewWidth,
    listNameMaxChars: Math.max(10, treeWidth - 6),
    headerSubtitleMaxChars: Math.max(10, w - 26),
    showGrepAction: w >= 40,
  };
}

export interface UsageBarWidthInput {
  readonly paneWidth: number;
  readonly labelWidth: number;
  readonly valueWidth: number;
  readonly maxBarWidth?: number;
  readonly minBarWidth?: number;
}

/**
 * Computes a horizontal bar width that fits `label + gap + bar + gap + value`
 * on a single line inside a `RailBlock` (`paneWidth - 6` inner cols).
 * Returns 0 when the pane is too narrow to show a meaningful bar without wrapping.
 */
export function computeUsageBarWidth(input: UsageBarWidthInput): number {
  const railInnerWidth = Math.max(20, Math.floor(input.paneWidth) - 6);
  const maxBar = input.maxBarWidth ?? 26;
  const minBar = input.minBarWidth ?? 3;
  const available = railInnerWidth - input.labelWidth - input.valueWidth - 2;
  if (available < minBar) return 0;
  return Math.min(maxBar, available);
}

export interface UsagePaneLayout {
  readonly railInnerWidth: number;
  readonly stackKpiStrip: boolean;
  readonly showKpiSparkline: boolean;
  readonly showHeaderSubtitle: boolean;
  readonly compactHeaderTabs: boolean;
  readonly compositionBarWidth: number;
  readonly activitySparklineWidth: number;
  readonly providerLabelWidth: number;
  readonly modelNameMaxChars: number;
  readonly limitsBarWidth: number;
}

export function computeUsagePaneLayout(paneWidth: number): UsagePaneLayout {
  const w = Math.max(1, Math.floor(paneWidth));
  const railInnerWidth = Math.max(20, w - 6);

  return {
    railInnerWidth,
    stackKpiStrip: w < 68,
    showKpiSparkline: w >= 96,
    showHeaderSubtitle: w >= 72,
    compactHeaderTabs: w < 68,
    compositionBarWidth: Math.max(12, Math.min(48, railInnerWidth)),
    activitySparklineWidth: Math.max(0, Math.min(48, railInnerWidth - 18)),
    providerLabelWidth: w < 56 ? 9 : 13,
    modelNameMaxChars: Math.max(12, Math.min(44, railInnerWidth - 24)),
    limitsBarWidth: Math.max(10, Math.min(32, railInnerWidth - 22)),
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
