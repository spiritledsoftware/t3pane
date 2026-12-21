import { describe, expect, test } from "bun:test";
import {
  computeConnectionsHeaderLayout,
  computeDiffPaneLayout,
  computeFilesPaneLayout,
  computeJumpToLatestBottomOffset,
  computeKeybindingRowLayout,
  computeSettingRowLayout,
  computeSettingsLayout,
  computeSinglePaneFocusRegions,
  computeSinglePaneLayout,
  computeThemeSwatchLabelWidth,
  computeThreadHeaderLayout,
  computeThreadStatuslineLayout,
  computeToastMaxCardWidth,
  computeTwoColumnLayout,
  computeUsageBarWidth,
  computeUsagePaneLayout,
  computeUsageRailInnerWidth,
  computeWhichKeyAnchor,
  computeWorktreeDrawerLayout,
  displayWidth,
  fitKeyHints,
  formatFixedWidthLabel,
  formatKeySequenceLabel,
  formatToastMessage,
  truncateToDisplayWidth,
} from "../src/ui/paneLayout.ts";

describe("computeSinglePaneLayout and computeSinglePaneFocusRegions", () => {
  test("never overflows or crushes main surface when right panel opens across 42, 56, 80, and 130 cols", () => {
    for (const width of [42, 56, 80, 90, 94, 110, 130]) {
      const layout = computeSinglePaneLayout({
        terminalWidth: width,
        sidebarRequested: true,
        hasRightPanel: true,
        rightMaximized: false,
      });
      expect(layout.sidebarWidth + layout.mainWidth + layout.rightWidth).toBe(width);
      expect(layout.showMain).toBe(true);
      expect(layout.showRight).toBe(true);
      expect(layout.rightInnerWidth).toBe(Math.max(1, layout.rightWidth - 1));
    }

    // 42 cols: auto-hides sidebar, splits 21/21 without overflow
    const w42 = computeSinglePaneLayout({
      terminalWidth: 42,
      sidebarRequested: true,
      hasRightPanel: true,
      rightMaximized: false,
    });
    expect(w42.showSidebar).toBe(false);
    expect(w42.sidebarWidth).toBe(0);
    expect(w42.mainWidth).toBe(21);
    expect(w42.rightWidth).toBe(21);

    // 56 cols: auto-hides sidebar, keeps main >= 28 cols and right = 28 cols
    const w56 = computeSinglePaneLayout({
      terminalWidth: 56,
      sidebarRequested: true,
      hasRightPanel: true,
      rightMaximized: false,
    });
    expect(w56.showSidebar).toBe(false);
    expect(w56.mainWidth).toBeGreaterThanOrEqual(28);
    expect(w56.rightWidth).toBe(28);

    // 80 cols: auto-hides sidebar, allocates 40/40
    const w80 = computeSinglePaneLayout({
      terminalWidth: 80,
      sidebarRequested: true,
      hasRightPanel: true,
      rightMaximized: false,
    });
    expect(w80.showSidebar).toBe(false);
    expect(w80.mainWidth).toBeGreaterThanOrEqual(36);
    expect(w80.rightWidth).toBe(40);
    expect(w80.rightInnerWidth).toBe(39);

    // 90 cols: auto-hides sidebar, allocates 48/42
    const w90 = computeSinglePaneLayout({
      terminalWidth: 90,
      sidebarRequested: true,
      hasRightPanel: true,
      rightMaximized: false,
    });
    expect(w90.showSidebar).toBe(false);
    expect(w90.mainWidth).toBe(48);
    expect(w90.rightWidth).toBe(42);

    // 130 cols: keeps 30-col sidebar, 54-col right split (53 inner), 46-col main
    const w130 = computeSinglePaneLayout({
      terminalWidth: 130,
      sidebarRequested: true,
      hasRightPanel: true,
      rightMaximized: false,
    });
    expect(w130.showSidebar).toBe(true);
    expect(w130.sidebarWidth).toBe(30);
    expect(w130.rightWidth).toBe(54);
    expect(w130.rightInnerWidth).toBe(53);
    expect(w130.mainWidth).toBe(46);
  });

  test("excludes auto-hidden Sidebar from focus regions on narrow viewports", () => {
    expect(
      computeSinglePaneFocusRegions({
        terminalWidth: 80,
        sidebarRequested: true,
        hasRightPanel: true,
        rightMaximized: false,
      }),
    ).toEqual(["main", "right"]);

    expect(
      computeSinglePaneFocusRegions({
        terminalWidth: 130,
        sidebarRequested: true,
        hasRightPanel: true,
        rightMaximized: false,
      }),
    ).toEqual(["sidebar", "main", "right"]);

    expect(
      computeSinglePaneFocusRegions({
        terminalWidth: 130,
        sidebarRequested: true,
        hasRightPanel: true,
        rightMaximized: true,
      }),
    ).toEqual(["right"]);
  });

  test("handles sidebar-only and maximized-right modes cleanly", () => {
    const noRight80 = computeSinglePaneLayout({
      terminalWidth: 80,
      sidebarRequested: true,
      hasRightPanel: false,
      rightMaximized: false,
    });
    expect(noRight80.showSidebar).toBe(true);
    expect(noRight80.sidebarWidth).toBe(24);
    expect(noRight80.mainWidth).toBe(56);
    expect(noRight80.rightWidth).toBe(0);

    const noRight42 = computeSinglePaneLayout({
      terminalWidth: 42,
      sidebarRequested: true,
      hasRightPanel: false,
      rightMaximized: false,
    });
    expect(noRight42.sidebarWidth + noRight42.mainWidth).toBe(42);
    expect(noRight42.mainWidth).toBeGreaterThanOrEqual(24);

    const max80 = computeSinglePaneLayout({
      terminalWidth: 80,
      sidebarRequested: true,
      hasRightPanel: true,
      rightMaximized: true,
    });
    expect(max80.showSidebar).toBe(false);
    expect(max80.showMain).toBe(false);
    expect(max80.showRight).toBe(true);
    expect(max80.rightWidth).toBe(80);
    expect(max80.rightInnerWidth).toBe(80);
  });
});

describe("computeTwoColumnLayout", () => {
  test("collapses to stacked below 68 cols and keeps legible split at >= 68 cols", () => {
    for (const width of [42, 46, 56]) {
      const layout = computeTwoColumnLayout(width, 24);
      expect(layout.mode).toBe("stacked");
      expect(layout.listWidth).toBe(width);
      expect(layout.detailWidth).toBe(width);
      expect(layout.stackedListHeight).toBeGreaterThanOrEqual(4);
      expect(layout.stackedListHeight).toBeLessThanOrEqual(8);
    }

    const w80 = computeTwoColumnLayout(80, 24);
    expect(w80.mode).toBe("split");
    expect(w80.listWidth).toBeGreaterThanOrEqual(24);
    expect(w80.listWidth).toBeLessThanOrEqual(30);
    expect(w80.detailWidth).toBeGreaterThanOrEqual(48);

    const w130 = computeTwoColumnLayout(130, 38);
    expect(w130.mode).toBe("split");
    expect(w130.listWidth).toBe(34);
    expect(w130.detailWidth).toBe(95);
  });
});

describe("computeDiffPaneLayout and computeWorktreeDrawerLayout", () => {
  test("keeps diff toolbar actions within actual pane width at 42, 53, 56, 80, and 130 cols", () => {
    const w42 = computeDiffPaneLayout(42, 24);
    expect(w42.treeMode).toBe("stacked");
    expect(w42.showLayoutToggleInHeader).toBe(false);
    expect(w42.showUnstage).toBe(false);
    expect(w42.showPush).toBe(false);
    expect(w42.allowSplitDiff).toBe(false);

    // 53 inner cols (54-col right split in 130-col terminal)
    const w53 = computeDiffPaneLayout(53, 38);
    expect(w53.treeMode).toBe("stacked");
    expect(w53.showLayoutToggleInHeader).toBe(false);
    expect(w53.showUnstage).toBe(false);
    expect(w53.showPush).toBe(false);
    expect(w53.worktreesLabel).toBe("WT");
    expect(w53.allowSplitDiff).toBe(false);

    // 56 cols
    const w56 = computeDiffPaneLayout(56, 16);
    expect(w56.treeMode).toBe("stacked");
    expect(w56.stackedTreeMaxHeight).toBe(3);
    expect(w56.showHeaderSubtitle).toBe(true);
    expect(w56.refreshLabel).toBe("Refresh");
    expect(w56.worktreesLabel).toBe("WT");
    expect(w56.showUnstage).toBe(false);
    expect(w56.showPush).toBe(false);

    const w80 = computeDiffPaneLayout(80, 24);
    expect(w80.treeMode).toBe("split");
    expect(w80.treeWidth).toBe(24);
    expect(w80.showUnstage).toBe(true);
    expect(w80.showPush).toBe(true);
    expect(w80.worktreesLabel).toBe("Worktrees");
    expect(w80.allowSplitDiff).toBe(false);

    const w130 = computeDiffPaneLayout(130, 38);
    expect(w130.treeMode).toBe("split");
    expect(w130.treeWidth).toBe(32);
    expect(w130.showLayoutToggleInHeader).toBe(true);
    expect(w130.allowSplitDiff).toBe(true);
  });

  test("keeps Git Worktrees drawer header and row budgets within pane width at 42, 53, 56, 80, and 130 cols", () => {
    const w42 = computeWorktreeDrawerLayout(42);
    expect(w42.stackHeaderActions).toBe(true);
    expect(w42.twoLineRows).toBe(true);

    const w53 = computeWorktreeDrawerLayout(53);
    expect(w53.stackHeaderActions).toBe(true);
    expect(w53.twoLineRows).toBe(true);
    expect(w53.branchMaxChars).toBeLessThanOrEqual(41);
    expect(w53.pathMaxChars).toBeLessThanOrEqual(47);

    const w56 = computeWorktreeDrawerLayout(56);
    expect(w56.stackHeaderActions).toBe(true);
    expect(w56.twoLineRows).toBe(false);
    expect(w56.branchMaxChars + w56.pathMaxChars + 12).toBeLessThanOrEqual(54);

    const w80 = computeWorktreeDrawerLayout(80);
    expect(w80.stackHeaderActions).toBe(false);
    expect(w80.twoLineRows).toBe(false);
    expect(w80.branchMaxChars + w80.pathMaxChars + 12).toBeLessThanOrEqual(78);

    const w130 = computeWorktreeDrawerLayout(130);
    expect(w130.stackHeaderActions).toBe(false);
    expect(w130.twoLineRows).toBe(false);
  });
});

describe("computeFilesPaneLayout", () => {
  test("degrades to single-column list/preview toggle below 68 cols and splits at >= 68 cols", () => {
    const w42 = computeFilesPaneLayout(42);
    expect(w42.singleColumn).toBe(true);
    expect(w42.listNameMaxChars).toBeGreaterThanOrEqual(20);
    expect(w42.headerSubtitleMaxChars).toBe(8);

    const w53 = computeFilesPaneLayout(53);
    expect(w53.singleColumn).toBe(true);
    expect(w53.listNameMaxChars).toBeGreaterThanOrEqual(36);
    expect(w53.headerSubtitleMaxChars).toBe(19);

    const w56 = computeFilesPaneLayout(56);
    expect(w56.singleColumn).toBe(true);
    expect(w56.listNameMaxChars).toBe(50);
    expect(w56.headerSubtitleMaxChars).toBe(22);

    const w80 = computeFilesPaneLayout(80);
    expect(w80.singleColumn).toBe(false);
    expect(w80.treeWidth).toBe(24);

    const w130 = computeFilesPaneLayout(130);
    expect(w130.singleColumn).toBe(false);
    expect(w130.treeWidth).toBe(30);
  });
});

describe("computeUsageBarWidth and computeUsagePaneLayout", () => {
  test("dynamically sizes daily bar charts so date + bar + amount fit on one line including narrow < 26 cols", () => {
    for (const paneWidth of [22, 28, 42, 46, 56, 80, 130]) {
      const labelWidth = 10; // YYYY-MM-DD
      const valueWidth = 7; // $12.345
      const railInnerWidth = computeUsageRailInnerWidth(paneWidth);
      const barWidth = computeUsageBarWidth({
        railInnerWidth,
        labelWidth,
        valueWidth,
        maxBarWidth: 26,
      });
      // label + 1 gap + bar + 1 gap + value <= railInnerWidth
      if (barWidth > 0) {
        expect(labelWidth + 1 + barWidth + 1 + valueWidth).toBeLessThanOrEqual(railInnerWidth);
      }
      expect(barWidth).toBeLessThanOrEqual(26);
    }

    // Below 26 cols (e.g. 22 cols -> railInnerWidth = 16), bar drops to 0 instead of overestimating
    expect(
      computeUsageBarWidth({
        railInnerWidth: computeUsageRailInnerWidth(22),
        labelWidth: 10,
        valueWidth: 7,
        maxBarWidth: 26,
      }),
    ).toBe(0);

    // At 130 cols, bar reaches full max width (26)
    expect(
      computeUsageBarWidth({
        railInnerWidth: computeUsageRailInnerWidth(130),
        labelWidth: 10,
        valueWidth: 7,
        maxBarWidth: 26,
      }),
    ).toBe(26);

    // At 46 cols (railInnerWidth = 40), 40 - 10 - 7 - 2 = 21 -> shrinks cleanly from 26 to 21
    expect(
      computeUsageBarWidth({
        railInnerWidth: computeUsageRailInnerWidth(46),
        labelWidth: 10,
        valueWidth: 7,
        maxBarWidth: 26,
      }),
    ).toBe(21);
  });

  test("adapts Usage KPI strip, header tabs, models row, and composition bar width to actual pane width", () => {
    const w28 = computeUsagePaneLayout(28);
    expect(w28.railInnerWidth).toBe(22);
    expect(w28.shortHeaderTabs).toBe(true);
    expect(w28.compactModelsRow).toBe(true);

    const w42 = computeUsagePaneLayout(42);
    expect(w42.stackKpiStrip).toBe(true);
    expect(w42.shortHeaderTabs).toBe(true);
    expect(w42.compositionBarWidth).toBeLessThanOrEqual(36);
    expect(w42.showKpiSparkline).toBe(false);

    const w56 = computeUsagePaneLayout(56);
    expect(w56.stackKpiStrip).toBe(true);
    expect(w56.compositionBarWidth).toBeLessThanOrEqual(48);

    const w80 = computeUsagePaneLayout(80);
    expect(w80.stackKpiStrip).toBe(false);
    expect(w80.showKpiSparkline).toBe(false);

    const w130 = computeUsagePaneLayout(130);
    expect(w130.stackKpiStrip).toBe(false);
    expect(w130.showKpiSparkline).toBe(true);
    expect(w130.compositionBarWidth).toBe(48);
  });
});

describe("fitKeyHints", () => {
  test("drops trailing hints at item boundaries so labels are never sliced mid-word", () => {
    const hints = [
      { key: "j/k", label: "File" },
      { key: "[/]", label: "Hunk" },
      { key: "a/x", label: "Stage/Unstage file" },
      { key: "e", label: "$EDITOR" },
      { key: "v", label: "Uni/Split" },
      { key: "c", label: "Comment" },
    ];

    // 53-col pane -> 51 inner cols: first 3 hints take 8 + 2 + 8 + 2 + 22 = 42 cols; adding "e $EDITOR" (+2+9 = 53 > 51) is dropped cleanly
    const fitted53 = fitKeyHints(hints, 51);
    expect(fitted53.map((h) => h.key)).toEqual(["j/k", "[/]", "a/x"]);

    // 80-col pane -> 78 inner cols: all 6 hints fit (42 + 11 + 13 + 11 = 77 <= 78)
    const fitted80 = fitKeyHints(hints, 78);
    expect(fitted80).toHaveLength(6);

    // Very narrow 24-col pane: still returns at least the first hint if it fits
    const fitted24 = fitKeyHints(hints, 24);
    expect(fitted24.map((h) => h.key)).toEqual(["j/k", "[/]"]);
  });
});

describe("computeThreadHeaderLayout", () => {
  const longTitle =
    "Implement comprehensive streaming markdown diff viewer with virtualized worktree branch switching and keyboard navigation";

  test("preserves >= 1-cell gap before right actions and keeps Info visible at 80-col Native Pane widths", () => {
    for (const width of [56, 80, 100, 130]) {
      const layout = computeThreadHeaderLayout({
        paneWidth: width,
        projectTitle: "spiritledsoftware/t3pane",
        threadTitle: longTitle,
        statusIcon: "●",
        diffLabel: "± Diff",
        filesLabel: "▤ Files",
        termLabel: "$ Term",
        infoLabel: "ℹ Info",
      });

      expect(layout.totalUsedWidth).toBeLessThanOrEqual(width);
      expect(displayWidth(layout.titleText)).toBeLessThanOrEqual(layout.titleMaxWidth);
      expect(layout.titleText.endsWith("…")).toBe(true);

      if (layout.showActions) {
        // outer padding (2) + leftWidth + >= 1-cell gap + rightWidth <= paneWidth
        expect(2 + layout.leftWidth + 1 + layout.rightWidth).toBeLessThanOrEqual(width);
      }
    }

    // 56 cols (80-col single-pane with 24-col sidebar): hides project & actions, maximizes title space
    const w56 = computeThreadHeaderLayout({
      paneWidth: 56,
      projectTitle: "t3pane",
      threadTitle: longTitle,
      statusIcon: "●",
      diffLabel: "± Diff",
      filesLabel: "▤ Files",
      termLabel: "$ Term",
      infoLabel: "ℹ Info",
    });
    expect(w56.showProject).toBe(false);
    expect(w56.showActions).toBe(false);
    expect(w56.titleMaxWidth).toBe(52);

    // 80 cols (standard Native Pane): shows Diff, Files, Term, AND Info with compact gap=1
    const w80 = computeThreadHeaderLayout({
      paneWidth: 80,
      projectTitle: "spiritledsoftware",
      threadTitle: longTitle,
      statusIcon: "●",
      diffLabel: "± Diff",
      filesLabel: "▤ Files",
      termLabel: "$ Term",
      infoLabel: "ℹ Info",
    });
    expect(w80.showProject).toBe(true);
    expect(w80.showActions).toBe(true);
    expect(w80.infoLabel).toBe("ℹ Info");
    expect(w80.actionsGap).toBe(1);
    expect(w80.titleMaxWidth).toBeGreaterThanOrEqual(30);
    expect(2 + w80.leftWidth + 1 + w80.rightWidth).toBeLessThanOrEqual(80);

    // 100 cols (130-col single-pane with 30-col sidebar) & 130 cols: full gap=2 and Info visible
    for (const width of [100, 130]) {
      const layout = computeThreadHeaderLayout({
        paneWidth: width,
        projectTitle: "spiritledsoftware",
        threadTitle: longTitle,
        statusIcon: "●",
        diffLabel: "± Diff",
        filesLabel: "▤ Files",
        termLabel: "$ Term",
        infoLabel: "ℹ Info",
      });
      expect(layout.showActions).toBe(true);
      expect(layout.actionsGap).toBe(2);
      expect(2 + layout.leftWidth + 1 + layout.rightWidth).toBeLessThanOrEqual(width);
    }
  });
});

describe("computeThreadStatuslineLayout", () => {
  const fullNormalInput = (paneWidth: number) => ({
    paneWidth,
    modeLabel: " NORMAL ",
    branchPrefix: "⎇ ",
    branchName: "85-thread-header-statusline-overlays",
    envIcon: "◉",
    envLabel: "remote-prod-cluster",
    modelIcon: "◈",
    modelLabel: "claude-sonnet-4-5-20250929",
    effortText: "⚡ medium",
    permissionText: "full-access",
    diffDeltaText: "+128 -42",
    contextMeterFullText: "▓▓▓░░ 62%",
    contextMeterCompactText: "62%",
    blockPositionText: "[22/22]",
    stashText: "☰1",
    queueText: "◷1",
    checkpointText: "↺4",
    stopIndicatorText: null,
    fullHelpHintText: "Space leader · ?",
    compactHelpHintText: "? help",
  });

  test("never overflows or collides left/right segments at 56, 80, 100, and 130 cols in INSERT and NORMAL modes", () => {
    for (const width of [56, 80, 100, 130]) {
      for (const mode of [" INSERT ", " NORMAL "] as const) {
        const input = {
          ...fullNormalInput(width),
          modeLabel: mode,
          blockPositionText: mode === " NORMAL " ? "[22/22]" : null,
        };
        const layout = computeThreadStatuslineLayout(input);

        expect(layout.totalUsedWidth).toBeLessThanOrEqual(width);
        // Guaranteed >= 1-cell center gap + 1-cell right outer padding whenever right side is non-empty
        if (layout.rightWidth > 0) {
          expect(layout.leftWidth + 1 + layout.rightWidth + 1).toBeLessThanOrEqual(width);
        }
        // Model stays visible across all standard widths
        expect(layout.showModel).toBe(true);
        // NORMAL-mode block position stays visible from 56 cols upward without collision
        if (mode === " NORMAL ") {
          expect(layout.showBlockPosition).toBe(true);
        }
      }
    }

    // At 100 cols (130x38 with 30-col sidebar) in standard NORMAL mode: full-access fits completely intact
    const w100Standard = computeThreadStatuslineLayout({
      ...fullNormalInput(100),
      stashText: null,
      queueText: null,
    });
    expect(w100Standard.totalUsedWidth).toBeLessThanOrEqual(100);
    expect(w100Standard.showBlockPosition).toBe(true);
    expect(w100Standard.showPermission).toBe(true);
    expect(w100Standard.contextMeterMode).not.toBe("hidden");

    // At 100 cols when stash + queue are ALSO active: cleanly drops lower-priority badges instead of clipping
    const w100Loaded = computeThreadStatuslineLayout(fullNormalInput(100));
    expect(w100Loaded.totalUsedWidth).toBeLessThanOrEqual(100);
    expect(w100Loaded.showBlockPosition).toBe(true);
    expect(w100Loaded.showStash).toBe(true);
    expect(w100Loaded.showQueue).toBe(true);

    // At 130 cols (full Native Pane): full leader hint and all rich badges fit
    const w130 = computeThreadStatuslineLayout(fullNormalInput(130));
    expect(w130.totalUsedWidth).toBeLessThanOrEqual(130);
    expect(w130.showPermission).toBe(true);
    expect(w130.showCheckpoints).toBe(true);
    expect(w130.helpHintMode).toBe("full");
    expect(w130.helpHintText).toBe("Space leader · ?");
  });

  test("preserves gap between NORMAL pill and ? help even on ultra-narrow panes and budgets stopIndicatorText", () => {
    const narrow = computeThreadStatuslineLayout({
      ...fullNormalInput(18),
      stashText: null,
      queueText: null,
    });
    expect(narrow.totalUsedWidth).toBeLessThanOrEqual(18);
    expect(narrow.leftWidth + 1 + narrow.rightWidth + 1).toBeLessThanOrEqual(18);
    expect(narrow.helpHintMode).toBe("compact");
    expect(narrow.helpHintText).toBe("? help");

    // Ultra-narrow pane with long stop indicator falls back to compact icon or hides without overflowing
    const narrowStop = computeThreadStatuslineLayout({
      ...fullNormalInput(16),
      stopIndicatorText: "✕ Unresponsive",
      stopIndicatorCompactText: "✕",
      stashText: null,
      queueText: null,
    });
    expect(narrowStop.totalUsedWidth).toBeLessThanOrEqual(16);
    expect(narrowStop.showStopIndicator).toBe(true);
    expect(narrowStop.stopIndicatorCompact).toBe(true);
    expect(narrowStop.stopIndicatorText).toBe("✕");

    const tinyStop = computeThreadStatuslineLayout({
      ...fullNormalInput(9),
      stopIndicatorText: "✕ Unresponsive",
      stopIndicatorCompactText: "✕",
      stashText: null,
      queueText: null,
    });
    expect(tinyStop.totalUsedWidth).toBeLessThanOrEqual(9);
    expect(tinyStop.rightWidth).toBe(0);
    expect(tinyStop.showStopIndicator).toBe(false);
  });
});

describe("formatToastMessage and computeToastMaxCardWidth", () => {
  test("normalizes multi-line toasts to single line and bounds card width to right split panel", () => {
    const multiline = "Error line 1\nError line 2\r\nError line 3 with extra details";
    const formatted = formatToastMessage(multiline, 32);
    expect(formatted).not.toContain("\n");
    expect(formatted).not.toContain("\r");
    expect(displayWidth(formatted)).toBeLessThanOrEqual(25);

    // 80-col 2-pane split (rightWidth = 40): toast stays strictly inside right split
    expect(computeToastMaxCardWidth(80, 40)).toBe(37);
    // 130-col 3-pane split (rightWidth = 54): toast stays strictly inside right split
    expect(computeToastMaxCardWidth(130, 54)).toBe(51);
    // No right split: uses full container minus margins
    expect(computeToastMaxCardWidth(80, null)).toBe(78);
  });
});

describe("computeJumpToLatestBottomOffset", () => {
  test("keeps base bottom=1 when no toasts overlap, lifts cleanly above active toasts, and respects measured transcript height + extra docks", () => {
    expect(
      computeJumpToLatestBottomOffset({
        toastCount: 0,
        composerLines: 1,
        isLinkedReadOnly: false,
        viewportHeight: 24,
      }),
    ).toBe(1);

    // Right split open in SinglePaneShell: ToastStack is bounded to the right split, not ThreadSurface
    expect(
      computeJumpToLatestBottomOffset({
        toastCount: 2,
        composerLines: 1,
        isLinkedReadOnly: false,
        viewportHeight: 38,
        toastOverlapsThread: false,
      }),
    ).toBe(1);

    // 1 toast (viewport rows 2..4), 1-line composer (dock height 3): lifts to bottom=3 -> viewport rows 6..8 (1-row gap at row 5)
    const oneToast = computeJumpToLatestBottomOffset({
      toastCount: 1,
      composerLines: 1,
      isLinkedReadOnly: false,
      viewportHeight: 24,
    });
    expect(oneToast).toBe(3);

    // 2 toasts (viewport rows 2..7), 1-line composer (dock height 3): lifts to bottom=6 -> viewport rows 9..11 (1-row gap at row 8)
    const twoToasts = computeJumpToLatestBottomOffset({
      toastCount: 2,
      composerLines: 1,
      isLinkedReadOnly: false,
      viewportHeight: 24,
    });
    expect(twoToasts).toBe(6);

    // Tall 6-line composer (dock height 8) already places transcript above a single toast (rows 2..4)
    expect(
      computeJumpToLatestBottomOffset({
        toastCount: 1,
        composerLines: 6,
        isLinkedReadOnly: false,
        viewportHeight: 38,
      }),
    ).toBe(1);

    // Approval dock + Find bar measured via transcriptViewportHeight:
    // viewport=24, topChromeRows=2 (header + Find bar), transcriptViewportHeight=14 -> dock=8
    // 2 toasts need viewport bottom 9 -> 9 - 8 = 1 (never over-lifts into Find bar!)
    expect(
      computeJumpToLatestBottomOffset({
        toastCount: 2,
        composerLines: 1,
        isLinkedReadOnly: false,
        viewportHeight: 24,
        transcriptViewportHeight: 14,
        topChromeRows: 2,
      }),
    ).toBe(1);

    // Short viewport with Find bar + 3 toasts clamps strictly inside transcriptViewportHeight - 3
    expect(
      computeJumpToLatestBottomOffset({
        toastCount: 3,
        composerLines: 1,
        isLinkedReadOnly: false,
        viewportHeight: 16,
        transcriptViewportHeight: 8,
        topChromeRows: 2,
      }),
    ).toBeLessThanOrEqual(5);
  });
});

describe("computeWhichKeyAnchor", () => {
  test("never collides with Sidebar dividers, Thread scrollbar, or right-panel divider across every width 40..130", () => {
    for (let width = 40; width <= 130; width++) {
      for (const sidebarRequested of [false, true]) {
        for (const hasRightPanel of [false, true]) {
          for (const focusedRegion of ["sidebar", "main", "right"] as const) {
            const layout = computeSinglePaneLayout({
              terminalWidth: width,
              sidebarRequested,
              hasRightPanel,
              rightMaximized: false,
            });
            const anchor = computeWhichKeyAnchor({
              containerWidth: width,
              layout,
              focusedRegion,
            });
            const leftEdge = anchor.left;
            const rightEdge = width - 1 - anchor.right;

            expect(anchor.width).toBe(rightEdge - leftEdge + 1);
            expect(leftEdge).toBeGreaterThanOrEqual(1);
            expect(rightEdge).toBeLessThan(width - 1);

            // Never cross Sidebar right border (at col sidebarWidth - 1)
            if (layout.showSidebar) {
              expect(leftEdge).toBeGreaterThanOrEqual(layout.sidebarWidth + 1);
            }

            // Never cross right-panel left border (at col sidebarWidth + mainWidth)
            // or Thread scrollbar (at col sidebarWidth + mainWidth - 1)
            if (layout.showRight && layout.showMain) {
              const splitCol = layout.sidebarWidth + layout.mainWidth;
              const strictlyInMain = rightEdge <= splitCol - 2;
              const strictlyInRight = leftEdge >= splitCol + 2 && rightEdge <= width - 3;
              expect(strictlyInMain || strictlyInRight).toBe(true);
            }
          }
        }
      }
    }

    // Specific regression widths from review: 3-pane split at w=94..96, 100..103 and w=60..63 focus=right
    for (const width of [94, 95, 96, 100, 101, 102, 103]) {
      const layout = computeSinglePaneLayout({
        terminalWidth: width,
        sidebarRequested: true,
        hasRightPanel: true,
        rightMaximized: false,
      });
      const anchor = computeWhichKeyAnchor({
        containerWidth: width,
        layout,
        focusedRegion: "main",
      });
      expect(anchor.left).toBe(layout.sidebarWidth + 1);
      expect(anchor.right).toBe(layout.rightWidth + 2);
      expect(anchor.width).toBe(layout.mainWidth - 3);
    }

    for (const width of [60, 61, 62, 63]) {
      const layout = computeSinglePaneLayout({
        terminalWidth: width,
        sidebarRequested: true,
        hasRightPanel: true,
        rightMaximized: false,
      });
      const anchor = computeWhichKeyAnchor({
        containerWidth: width,
        layout,
        focusedRegion: "right",
      });
      expect(anchor.left).toBe(layout.sidebarWidth + layout.mainWidth + 2);
      expect(anchor.right).toBe(2);
    }
  });
});

describe("Connections and Settings layout helpers", () => {
  test("computeConnectionsHeaderLayout compacts title, subtitle, tabs, and subheaders on narrow panes", () => {
    const narrow = computeConnectionsHeaderLayout(56);
    expect(narrow.title).toBe("Connections");
    expect(narrow.showSubtitle).toBe(false);
    expect(narrow.compactTabs).toBe(true);
    expect(narrow.shortTabLabels).toBe(true);
    expect(narrow.stackSubheaderActions).toBe(true);

    const medium = computeConnectionsHeaderLayout(80);
    expect(medium.title).toBe("Connections & Peer Links");
    expect(medium.showSubtitle).toBe(false);
    expect(medium.compactTabs).toBe(false);
    expect(medium.shortTabLabels).toBe(false);
    expect(medium.stackSubheaderActions).toBe(false);

    const wide = computeConnectionsHeaderLayout(104);
    expect(wide.title).toBe("Connections & Peer Links");
    expect(wide.showSubtitle).toBe(true);
    expect(wide.compactTabs).toBe(false);
    expect(wide.shortTabLabels).toBe(false);
    expect(wide.stackSubheaderActions).toBe(false);
  });

  test("truncateToDisplayWidth accounts for 2-cell Unicode glyphs like ☰ and ⚡", () => {
    const archived = "  ☰ Archived Threads";
    const truncated = truncateToDisplayWidth(archived, 14);
    expect(Bun.stringWidth(truncated)).toBeLessThanOrEqual(14);
    expect(truncated).toEndWith("…");

    const diag = "  ⚡ Diagnostics";
    expect(truncateToDisplayWidth(diag, 24)).toBe(diag);
  });

  test("computeSettingsLayout reserves scrollbar column and protects narrow SettingRows", () => {
    // Longest section: "▸ ⇄ Connections & Access" = 24 cells
    const w80 = computeSettingsLayout(80);
    expect(w80.navWidth).toBe(28);
    expect(w80.navInnerWidth).toBe(24);
    expect(w80.contentWidth).toBe(52);
    expect(w80.rowInnerWidth).toBe(46);

    const w110 = computeSettingsLayout(110);
    expect(w110.navWidth).toBe(28);
    expect(w110.navInnerWidth).toBe(24);
    expect(w110.showThemeId).toBe(true);
    expect(w110.showKeybindingsSubtitle).toBe(true);
    expect(w110.showKeybindingsLeaderInline).toBe(true);

    const w72 = computeSettingsLayout(72);
    expect(w72.navWidth).toBe(28);
    expect(w72.showKeybindingsSubtitle).toBe(false);
    expect(w72.stackKeybindingsHeaderActions).toBe(false);

    const w56 = computeSettingsLayout(56);
    expect(w56.navWidth).toBe(18);
    expect(w56.navInnerWidth).toBe(14);
    expect(w56.contentWidth).toBe(38);
    expect(w56.rowInnerWidth).toBe(32);
    expect(w56.showThemeId).toBe(false);
    expect(w56.stackKeybindingsHeaderActions).toBe(true);

    const w48 = computeSettingsLayout(48);
    expect(w48.navWidth).toBe(16);
    expect(w48.navInnerWidth).toBe(12);
  });

  test("computeSettingRowLayout hides secondary badge before crushing primary setting labels", () => {
    const narrow = computeSettingRowLayout({
      rowInnerWidth: 32,
      label: "ANSI-16 Terminal Palette",
      valueText: "● on",
      badge: "tui-settings.json",
    });
    expect(narrow.showBadge).toBe(false);
    expect(narrow.labelMaxChars).toBeGreaterThanOrEqual("ANSI-16 Terminal Palette".length);

    const wide = computeSettingRowLayout({
      rowInnerWidth: 66,
      label: "ANSI-16 Terminal Palette",
      valueText: "● on",
      badge: "tui-settings.json",
    });
    expect(wide.showBadge).toBe(true);
  });

  test("computeThemeSwatchLabelWidth and formatFixedWidthLabel align swatches to a single column", () => {
    const labels = ["T3 Code", "Nord", "Catppuccin Mocha", "Tokyo Night"];
    const width = computeThemeSwatchLabelWidth(labels, 70, true);
    expect(width).toBe("Catppuccin Mocha".length);

    const formatted = labels.map((l) => formatFixedWidthLabel(l, width));
    for (const f of formatted) {
      expect(Bun.stringWidth(f)).toBe(width);
    }

    // Narrow pane (w=48 -> rowInnerWidth=26) fits 4 + label + 1 + 8 <= 26 with zero clipping
    const narrowWidth = computeThemeSwatchLabelWidth(labels, 26, false);
    expect(4 + narrowWidth + 1 + 8).toBeLessThanOrEqual(26);
    const narrowFormatted = labels.map((l) => formatFixedWidthLabel(l, narrowWidth));
    for (const f of narrowFormatted) {
      expect(Bun.stringWidth(f)).toBe(narrowWidth);
    }
    expect(narrowFormatted[2]).toEndWith("…");
  });

  test("formatKeySequenceLabel strips bracket chrome and computeKeybindingRowLayout fits labels cleanly", () => {
    expect(formatKeySequenceLabel("<leader> /")).toBe("<leader> /");
    expect(formatKeySequenceLabel("  ctrl+k  ")).toBe("ctrl+k");
    expect(formatKeySequenceLabel(null)).toBe("unbound");
    expect(formatKeySequenceLabel("")).toBe("unbound");

    // At 72 cols (rowInnerWidth = 38), "Search Project Contents" (23ch) fits completely alongside "<leader> /" (10ch)
    const w72Row = computeKeybindingRowLayout({
      rowInnerWidth: 38,
      keyText: "<leader> /",
      originBadge: null,
    });
    expect(w72Row.labelMaxChars).toBeGreaterThanOrEqual("Search Project Contents".length);
    expect(w72Row.showOriginBadge).toBe(false);

    const customWide = computeKeybindingRowLayout({
      rowInnerWidth: 70,
      keyText: "<leader> /",
      originBadge: "✓ custom",
    });
    expect(customWide.showOriginBadge).toBe(true);

    const narrowRow = computeKeybindingRowLayout({
      rowInnerWidth: 26,
      keyText: "<leader> /",
      originBadge: "✓ custom",
    });
    expect(narrowRow.labelMaxChars).toBeGreaterThanOrEqual(8);
    expect(narrowRow.labelMaxChars).toBeLessThan(26);
  });
});
