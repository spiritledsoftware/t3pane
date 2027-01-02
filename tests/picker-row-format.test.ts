import { describe, expect, test } from "bun:test";
import {
  computeKeymapGridLayout,
  formatKeymapGridCell,
} from "../src/ui/overlays/keymapGrid.ts";
import {
  computePickerDetailMaxCols,
  computePickerGroupMaxCols,
  computeProjectDetailMaxCols,
  formatPickerGroupLabel,
  formatProjectPickerDetail,
  shouldShowGroupInLeftList,
} from "../src/ui/overlays/pickerRowFormat.ts";
import {
  truncatePathKeepLeaf,
  truncatePathKeepLeafWithHighlights,
} from "../src/ui/overlays/telescopePreview.ts";

describe("Telescope left-list disambiguator visibility", () => {
  test("middle-truncates file paths and repository names so basenames and repo names stay readable", () => {
    const grepPath = formatPickerGroupLabel(
      "content-search",
      "src/ui/surfaces/OverlaySurface.tsx",
      true,
      60,
    );
    expect(grepPath.endsWith("OverlaySurface.tsx")).toBe(true);
    expect(grepPath.length).toBeLessThanOrEqual(20);

    const repoLabel = formatPickerGroupLabel("pr-picker", "spiritledsoftware/t3pane", true, 60);
    expect(repoLabel.endsWith("/t3pane")).toBe(true);
    expect(repoLabel.length).toBeLessThanOrEqual(16);

    const providerLabel = formatPickerGroupLabel("model-picker", "Antigravity", true, 60);
    expect(providerLabel).toBe("Antigravity");
  });
});

describe("Go to File path middle-truncation and empty states", () => {
  test("preserves basename and remaps fuzzy highlight indices when truncating long paths", () => {
    const raw = "src/ui/surfaces/nested/OverlaySurface.tsx";
    const matchIndices = [0, 1, 23, 24, 30]; // "sr" + "Ov" + "S" in OverlaySurface.tsx
    const result = truncatePathKeepLeafWithHighlights(raw, 24, matchIndices);
    expect(result.text.length).toBeLessThanOrEqual(24);
    expect(result.text.endsWith("/OverlaySurface.tsx")).toBe(true);
    expect(result.text).toBe(truncatePathKeepLeaf(raw, 24));
    expect(result.indices).toBeDefined();
    for (const idx of result.indices!) {
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThan(result.text.length);
    }
    const highlightedChars = result.indices!.map((i) => result.text[i]).join("");
    expect(highlightedChars).toContain("OvS");
  });
});

describe("Switch Project thread count formatting and pluralization", () => {
  test("preserves thread counts alongside long environment labels without clipping the count", () => {
    const detail = formatProjectPickerDetail({
      environmentLabel: "Ian's MacBook Pro",
      multiEnv: true,
      totalCount: 1,
      activeCount: 1,
      workingCount: 0,
      runningGlyph: "●",
      maxCols: 22,
    });
    expect(detail.endsWith("· 1 thread")).toBe(true);
    expect(detail.length).toBeLessThanOrEqual(22);

    const singleEnv = formatProjectPickerDetail({
      environmentLabel: "Ian's MacBook Pro",
      multiEnv: false,
      totalCount: 1,
      activeCount: 0,
      workingCount: 0,
      runningGlyph: "●",
      maxCols: 22,
    });
    expect(singleEnv).toBe("1 thread");

    const workingDetail = formatProjectPickerDetail({
      environmentLabel: "Ian's MacBook",
      multiEnv: true,
      totalCount: 5,
      activeCount: 3,
      workingCount: 2,
      runningGlyph: "●",
      maxCols: 24,
    });
    expect(workingDetail).toContain("2● 5 threads");
    expect(workingDetail.length).toBeLessThanOrEqual(24);
  });
});

describe("Narrow-width row budgets across 40–120 cols", () => {
  test("bounds project-picker detail budget to rowInnerCols and preserves thread counts", () => {
    for (const rowCols of [40, 60, 70, 80, 120]) {
      const showGroup = shouldShowGroupInLeftList("project-picker", false, rowCols);
      const groupCols = showGroup ? 8 : 0;
      const detailMax = computeProjectDetailMaxCols(rowCols, false, showGroup);
      expect(detailMax).toBeGreaterThanOrEqual(10);
      // Cursor (2) + group + min 10-col project title + detail must never overflow rowCols
      expect(2 + groupCols + 10 + detailMax).toBeLessThanOrEqual(rowCols);

      const formatted = formatProjectPickerDetail({
        environmentLabel: "Ian's MacBook Pro",
        multiEnv: true,
        totalCount: 1,
        activeCount: 1,
        workingCount: 0,
        runningGlyph: "●",
        maxCols: detailMax,
      });
      expect(formatted).toContain("1 thread");
      expect(formatted.length).toBeLessThanOrEqual(detailMax);
    }
  });

  test("does not force an unbounded detail floor that starves labels on narrow overlays", () => {
    // On a 40-col row, "✓ Extra High (xhigh)" (20) + "Effort" (6) leaves only 8 cols for detail
    const narrowEffort = computePickerDetailMaxCols({
      modeKind: "effort-picker",
      rowInnerCols: 40,
      splitPreview: false,
      labelLength: 20,
      groupLength: 6,
      keyHintLength: 0,
    });
    expect(narrowEffort).toBeLessThanOrEqual(10);
    expect(2 + 7 + 20 + 3 + narrowEffort).toBeLessThanOrEqual(40);

    // On 1-column model-picker, pr-picker, and content-search at 40/60/70 cols, group + detail stay bounded
    for (const rowCols of [40, 60, 70, 80, 120]) {
      for (const modeKind of ["model-picker", "pr-picker", "content-search"] as const) {
        const groupCols = computePickerGroupMaxCols(modeKind, false, rowCols);
        const labelLen = 16;
        const detailCols = computePickerDetailMaxCols({
          modeKind,
          rowInnerCols: rowCols,
          splitPreview: false,
          labelLength: labelLen,
          groupLength: groupCols,
          keyHintLength: modeKind === "model-picker" ? 5 : 0,
        });
        expect(groupCols).toBeLessThanOrEqual(Math.floor(rowCols * 0.42));
        expect(detailCols).toBeGreaterThanOrEqual(0);
        if (detailCols > 0) {
          const keyCols = modeKind === "model-picker" ? 6 : 0;
          expect(2 + groupCols + 1 + labelLen + keyCols + 3 + detailCols).toBeLessThanOrEqual(
            rowCols,
          );
        }
      }
    }
  });
});

describe("Keymap Cheat-Sheet fixed-width column alignment", () => {
  test("formats every global Chord cell to the exact uniform column width", () => {
    const layout = computeKeymapGridLayout(100);
    expect(layout.columns).toBe(3);

    const shortCell = formatKeymapGridCell(
      { key: "Ctrl+K", label: "Palette", custom: false },
      layout,
    );
    const longCell = formatKeymapGridCell(
      { key: "Alt+Shift+A", label: "Appearance", custom: true },
      layout,
    );
    expect(shortCell.length).toBe(layout.cellWidth);
    expect(longCell.length).toBe(layout.cellWidth);
    expect(longCell.startsWith("* ")).toBe(true);
    expect(shortCell.startsWith("  ")).toBe(true);
  });
});
