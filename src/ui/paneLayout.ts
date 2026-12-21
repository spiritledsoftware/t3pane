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

/**
 * Measures terminal cell width of a string (accounting for 2-cell Unicode glyphs
 * such as `⚡` or `☰`), falling back to UTF-16 length if `Bun.stringWidth` is unavailable.
 */
export function displayWidth(text: string): number {
  if (typeof Bun !== "undefined" && typeof Bun.stringWidth === "function") {
    return Bun.stringWidth(text);
  }
  return text.length;
}

/**
 * Truncates `text` so its rendered terminal cell width is at most `maxCells`,
 * appending a single-cell ellipsis (`…`) when truncated.
 */
export function truncateToDisplayWidth(text: string, maxCells: number): string {
  const limit = Math.max(0, Math.floor(maxCells));
  if (limit === 0) return "";
  if (displayWidth(text) <= limit) return text;
  if (limit === 1) return "…";

  const target = limit - 1;
  let out = "";
  let used = 0;
  for (const ch of text) {
    const chWidth = displayWidth(ch);
    if (used + chWidth > target) break;
    out += ch;
    used += chWidth;
  }
  return `${out}…`;
}

export interface ThreadHeaderLayoutInput {
  readonly paneWidth: number;
  readonly projectTitle: string;
  readonly threadTitle: string;
  readonly statusIcon?: string | null;
  readonly diffLabel: string;
  readonly filesLabel: string;
  readonly termLabel: string;
  readonly infoLabel: string;
}

export interface ThreadHeaderLayout {
  readonly showProject: boolean;
  readonly projectText: string;
  readonly showActions: boolean;
  readonly showInfoAction: boolean;
  readonly actionsGap: number;
  readonly titleMaxWidth: number;
  readonly titleText: string;
  readonly leftWidth: number;
  readonly rightWidth: number;
  readonly totalUsedWidth: number;
}

/**
 * Computes exact cell-width budgets for the Thread Surface header so long truncated
 * thread titles always keep at least a 1-cell gap before right-side actions, and
 * `Info` remains visible and reachable at standard 80-column Native Pane widths.
 */
export function computeThreadHeaderLayout(input: ThreadHeaderLayoutInput): ThreadHeaderLayout {
  const w = Math.max(1, Math.floor(input.paneWidth));
  const outerPadding = 2; // paddingLeft={1} + paddingRight={1}
  const innerWidth = Math.max(1, w - outerPadding);

  const showActions = w >= 76;
  const showInfoAction = w >= 76;
  const actionsGap = w >= 96 ? 2 : 1;

  const rightWidth = showActions
    ? displayWidth(input.diffLabel) +
      actionsGap +
      displayWidth(input.filesLabel) +
      actionsGap +
      displayWidth(input.termLabel) +
      (showInfoAction ? actionsGap + displayWidth(input.infoLabel) : 0)
    : 0;

  const minCenterGap = showActions ? 1 : 0;

  const showProject = w >= 68 && input.projectTitle.length > 0;
  const projectCap = w >= 96 ? 14 : 12;
  const projectText = showProject ? truncateToDisplayWidth(input.projectTitle, projectCap) : "";

  let leftPrefixWidth = 0;
  if (showProject) {
    // projectText + gap(1) + "/" + gap(1)
    leftPrefixWidth += displayWidth(projectText) + 3;
  }
  if (input.statusIcon) {
    // statusIcon + gap(1)
    leftPrefixWidth += displayWidth(input.statusIcon) + 1;
  }

  const titleMaxWidth = Math.max(1, innerWidth - rightWidth - minCenterGap - leftPrefixWidth);
  const titleText = truncateToDisplayWidth(input.threadTitle, titleMaxWidth);
  const leftWidth = leftPrefixWidth + displayWidth(titleText);
  const totalUsedWidth = outerPadding + leftWidth + minCenterGap + rightWidth;

  return {
    showProject,
    projectText,
    showActions,
    showInfoAction,
    actionsGap,
    titleMaxWidth,
    titleText,
    leftWidth,
    rightWidth,
    totalUsedWidth,
  };
}

export interface ThreadStatuslineLayoutInput {
  readonly paneWidth: number;
  readonly modeLabel: string;
  readonly branchPrefix?: string | null;
  readonly branchName?: string | null;
  readonly branchFallback?: string | null;
  readonly envIcon?: string | null;
  readonly envLabel?: string | null;
  readonly modelIcon: string;
  readonly modelLabel: string;
  readonly effortText?: string | null;
  readonly permissionText?: string | null;
  readonly diffDeltaText?: string | null;
  readonly contextMeterFullText?: string | null;
  readonly contextMeterCompactText?: string | null;
  readonly blockPositionText?: string | null;
  readonly stashText?: string | null;
  readonly queueText?: string | null;
  readonly checkpointText?: string | null;
  readonly stopIndicatorText?: string | null;
  readonly fullHelpHintText: string;
  readonly compactHelpHintText?: string;
}

export interface ThreadStatuslineLayout {
  readonly showBranch: boolean;
  readonly branchText: string;
  readonly showEnv: boolean;
  readonly envText: string;
  readonly showModel: boolean;
  readonly modelText: string;
  readonly showEffort: boolean;
  readonly showPermission: boolean;
  readonly showDiffDelta: boolean;
  readonly contextMeterMode: "full" | "compact" | "hidden";
  readonly showBlockPosition: boolean;
  readonly showStash: boolean;
  readonly showQueue: boolean;
  readonly showCheckpoints: boolean;
  readonly helpHintMode: "full" | "compact" | "minimal" | "hidden";
  readonly helpHintText: string;
  readonly leftWidth: number;
  readonly rightWidth: number;
  readonly totalUsedWidth: number;
}

/**
 * Greedily budgets left and right segments of the Thread Surface powerline statusline
 * against the actual rendered pane width so segments never clip mid-word or collide.
 */
export function computeThreadStatuslineLayout(
  input: ThreadStatuslineLayoutInput,
): ThreadStatuslineLayout {
  const w = Math.max(1, Math.floor(input.paneWidth));
  const rightOuterPadding = 1; // paddingRight={1} on right segment group
  const innerBudget = Math.max(1, w - rightOuterPadding);

  let leftWidth = displayWidth(input.modeLabel);
  let rightWidth = 0;

  const canFitLeft = (segWidth: number): boolean => {
    const centerGap = rightWidth > 0 ? 1 : 0;
    return leftWidth + 1 + segWidth + centerGap + rightWidth <= innerBudget;
  };

  const canFitRight = (segWidth: number): boolean => {
    const rightGap = rightWidth > 0 ? 1 : 0;
    return leftWidth + 1 + rightWidth + rightGap + segWidth <= innerBudget;
  };

  const addRight = (segWidth: number): boolean => {
    if (!canFitRight(segWidth)) return false;
    rightWidth += (rightWidth > 0 ? 1 : 0) + segWidth;
    return true;
  };

  const addLeft = (segWidth: number): boolean => {
    if (!canFitLeft(segWidth)) return false;
    leftWidth += 1 + segWidth;
    return true;
  };

  // 1. Reserve rightmost indicator: active stop indicator OR compact idle help hint
  let helpHintMode: ThreadStatuslineLayout["helpHintMode"] = "hidden";
  let helpHintText = "";
  const compactHelp = input.compactHelpHintText ?? "? help";

  if (input.stopIndicatorText) {
    rightWidth = displayWidth(input.stopIndicatorText);
  } else if (canFitRight(displayWidth(compactHelp))) {
    addRight(displayWidth(compactHelp));
    helpHintMode = "compact";
    helpHintText = compactHelp;
  } else if (canFitRight(1)) {
    addRight(1);
    helpHintMode = "minimal";
    helpHintText = "?";
  }

  // 2. High-signal operational micro-badges (Queue, Stash)
  const showQueue = Boolean(input.queueText && addRight(displayWidth(input.queueText)));
  const showStash = Boolean(input.stashText && addRight(displayWidth(input.stashText)));

  // 3. NORMAL-mode block position ([22/22])
  const showBlockPosition = Boolean(
    w >= 56 && input.blockPositionText && addRight(displayWidth(input.blockPositionText)),
  );

  // 4. Model label (Left, dynamically truncated to available space)
  let showModel = false;
  let modelText = "";
  if (input.modelLabel.length > 0) {
    const modelPrefix = `${input.modelIcon} `;
    const prefixW = displayWidth(modelPrefix);
    const preferredMax = w < 70 ? 14 : 22;
    const centerGap = rightWidth > 0 ? 1 : 0;
    const availForModel = innerBudget - leftWidth - centerGap - rightWidth - 1;
    const minModelW = prefixW + 6;
    if (availForModel >= minModelW) {
      const labelBudget = Math.min(preferredMax, availForModel - prefixW);
      modelText = `${modelPrefix}${truncateToDisplayWidth(input.modelLabel, labelBudget)}`;
      leftWidth += 1 + displayWidth(modelText);
      showModel = true;
    }
  }

  // 5. Branch / Worktree badge (Left, >= 58 cols)
  let showBranch = false;
  let branchText = "";
  if (w >= 58) {
    const centerGap = rightWidth > 0 ? 1 : 0;
    const availForBranch = innerBudget - leftWidth - centerGap - rightWidth - 1;
    if (input.branchName && input.branchPrefix) {
      const prefixW = displayWidth(input.branchPrefix);
      const preferredMax = input.branchPrefix.includes(":") ? 12 : 16;
      const minBranchW = prefixW + 5;
      if (availForBranch >= minBranchW) {
        const nameBudget = Math.min(preferredMax, availForBranch - prefixW);
        branchText = `${input.branchPrefix}${truncateToDisplayWidth(input.branchName, nameBudget)}`;
        leftWidth += 1 + displayWidth(branchText);
        showBranch = true;
      }
    } else if (input.branchFallback) {
      const fbW = displayWidth(input.branchFallback);
      if (availForBranch >= fbW) {
        branchText = input.branchFallback;
        leftWidth += 1 + fbW;
        showBranch = true;
      }
    }
  }

  // 6. Context meter (Right, >= 68 cols; falls back to compact percentage before hiding)
  let contextMeterMode: ThreadStatuslineLayout["contextMeterMode"] = "hidden";
  if (w >= 68) {
    if (input.contextMeterFullText && addRight(displayWidth(input.contextMeterFullText))) {
      contextMeterMode = "full";
    } else if (
      input.contextMeterCompactText &&
      addRight(displayWidth(input.contextMeterCompactText))
    ) {
      contextMeterMode = "compact";
    }
  }

  // 7. Reasoning effort badge (Left, >= 66 cols)
  const showEffort = Boolean(
    w >= 66 && input.effortText && addLeft(displayWidth(input.effortText)),
  );

  // 8. Permission / interaction mode badge (Left, >= 84 cols; never clipped mid-word)
  const showPermission = Boolean(
    w >= 84 && input.permissionText && addLeft(displayWidth(input.permissionText)),
  );

  // 9. Working-tree diff delta (Right, >= 78 cols)
  const showDiffDelta = Boolean(
    w >= 78 && input.diffDeltaText && addRight(displayWidth(input.diffDeltaText)),
  );

  // 10. Checkpoint count (Right, >= 96 cols)
  const showCheckpoints = Boolean(
    w >= 96 && input.checkpointText && addRight(displayWidth(input.checkpointText)),
  );

  // 11. Multi-environment badge (Left, >= 96 cols)
  let showEnv = false;
  let envText = "";
  if (w >= 96 && input.envIcon && input.envLabel) {
    const candidate = `${input.envIcon} ${truncateToDisplayWidth(input.envLabel, 12)}`;
    if (addLeft(displayWidth(candidate))) {
      showEnv = true;
      envText = candidate;
    }
  }

  // 12. Upgrade compact help hint to full leader hint when remaining space allows (>= 84 cols)
  if (!input.stopIndicatorText && helpHintMode === "compact" && w >= 84) {
    const fullW = displayWidth(input.fullHelpHintText);
    const extraCost = fullW - displayWidth(helpHintText);
    if (extraCost <= 0 || leftWidth + 1 + rightWidth + extraCost <= innerBudget) {
      rightWidth += Math.max(0, extraCost);
      helpHintMode = "full";
      helpHintText = input.fullHelpHintText;
    }
  }

  const centerGap = rightWidth > 0 ? 1 : 0;
  const totalUsedWidth = leftWidth + centerGap + rightWidth + rightOuterPadding;

  return {
    showBranch,
    branchText,
    showEnv,
    envText,
    showModel,
    modelText,
    showEffort,
    showPermission,
    showDiffDelta,
    contextMeterMode,
    showBlockPosition,
    showStash,
    showQueue,
    showCheckpoints,
    helpHintMode,
    helpHintText,
    leftWidth,
    rightWidth,
    totalUsedWidth,
  };
}

export interface JumpToLatestOffsetInput {
  readonly toastCount: number;
  readonly composerLines: number;
  readonly isLinkedReadOnly: boolean;
  readonly viewportHeight: number;
  readonly toastBottom?: number;
  readonly toastCardHeight?: number;
  readonly toastOverlapsThread?: boolean;
}

/**
 * Computes the `bottom` offset (in rows inside the transcript container) for the
 * floating `↓ Latest` pill so it clears active bottom-right toasts without overlap.
 */
export function computeJumpToLatestBottomOffset(input: JumpToLatestOffsetInput): number {
  const baseBottom = 1;
  if (input.toastCount <= 0 || input.toastOverlapsThread === false) {
    return baseBottom;
  }

  const toastBottom = input.toastBottom ?? 2;
  const toastCardHeight = input.toastCardHeight ?? 3;
  // Minimum rows below the transcript scroll container:
  // 1-row statusline + composer dock (1 top hairline + composerLines, or 2 rows for read-only banner)
  const dockRowsBelowTranscript =
    1 + (input.isLinkedReadOnly ? 2 : 1 + Math.max(1, Math.floor(input.composerLines)));
  // Leave a 1-row visual gap above the top border of the highest toast card
  const requiredViewportBottom = toastBottom + input.toastCount * toastCardHeight + 1;
  const neededInTranscript = requiredViewportBottom - dockRowsBelowTranscript;
  // Clamp so the 3-row pill never gets pushed past the top of a short viewport
  const estimatedTranscriptHeight = Math.max(
    4,
    Math.floor(input.viewportHeight) - dockRowsBelowTranscript - 1,
  );
  const maxSafeBottom = Math.max(baseBottom, estimatedTranscriptHeight - 3);
  return Math.min(maxSafeBottom, Math.max(baseBottom, neededInTranscript));
}

export interface WhichKeyAnchorInput {
  readonly containerWidth: number;
  readonly layout?: SinglePaneLayout | null;
  readonly focusedRegion?: SinglePaneFocusRegion | null;
}

export interface WhichKeyAnchor {
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
}

/**
 * Anchors `WhichKeyBar` cleanly inside the active pane region so its rounded frame
 * never collides with the Sidebar horizontal/vertical dividers or Thread scrollbar.
 */
export function computeWhichKeyAnchor(input: WhichKeyAnchorInput): WhichKeyAnchor {
  const w = Math.max(1, Math.floor(input.containerWidth));
  const bottom = 1;

  let left = 1;
  let right = 2; // 1-cell margin clear of the rightmost vertical scrollbar

  const layout = input.layout;
  if (layout) {
    if (layout.showRight && !layout.showMain) {
      // Maximized right panel
      left = 1;
      right = 2;
    } else if (layout.showRight && layout.showMain) {
      if (input.focusedRegion === "right") {
        // Inside right split panel, clear of its left hairline and right scrollbar
        left = layout.sidebarWidth + layout.mainWidth + 2;
        right = 2;
      } else {
        // Inside center main pane, clear of Sidebar divider and Thread scrollbar / right border
        left = layout.showSidebar ? layout.sidebarWidth + 1 : 1;
        right = layout.rightWidth + 2;
      }
    } else {
      // Standard single-pane (Sidebar + Main, or Main only)
      left = layout.showSidebar ? layout.sidebarWidth + 1 : 1;
      right = 2;
    }
  }

  let width = w - left - right;
  if (width < 28) {
    left = 1;
    right = w >= 31 ? 2 : 1;
    width = Math.max(1, w - left - right);
  }

  return { left, right, bottom, width };
}
