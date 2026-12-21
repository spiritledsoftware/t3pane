import { describe, expect, test } from "bun:test";
import {
  chunkKeymapGridRows,
  computeKeymapGridLayout,
  computePickerDetailMaxCols,
  formatBranchPickerRowMeta,
  formatEffortRowLabel,
  formatKeymapGridCell,
  formatPickerGroupLabel,
  formatProjectCount,
  formatProjectPickerDetail,
  formatThreadCount,
  resolvePickerEmptyMessage,
  shouldShowGroupInLeftList,
  truncatePathKeepLeafWithHighlights,
} from "../src/ui/overlays/pickerRowFormat.ts";

describe("Telescope left-list disambiguator visibility", () => {
  test("keeps group visible in 2-column mode for content-search, model-picker, and pr-picker", () => {
    expect(shouldShowGroupInLeftList("content-search", true)).toBe(true);
    expect(shouldShowGroupInLeftList("model-picker", true)).toBe(true);
    expect(shouldShowGroupInLeftList("pr-picker", true)).toBe(true);
  });

  test("hides redundant group in 2-column mode for pickers whose preview or icon carries it", () => {
    expect(shouldShowGroupInLeftList("file-picker", true)).toBe(false);
    expect(shouldShowGroupInLeftList("project-picker", true)).toBe(false);
    expect(shouldShowGroupInLeftList("thread-switcher", true)).toBe(false);
  });

  test("shows group in 1-column mode for all pickers", () => {
    expect(shouldShowGroupInLeftList("file-picker", false)).toBe(true);
    expect(shouldShowGroupInLeftList("content-search", false)).toBe(true);
    expect(shouldShowGroupInLeftList("model-picker", false)).toBe(true);
    expect(shouldShowGroupInLeftList("pr-picker", false)).toBe(true);
  });

  test("middle-truncates file paths and repository names so basenames and repo names stay readable", () => {
    const grepPath = formatPickerGroupLabel(
      "content-search",
      "src/ui/surfaces/OverlaySurface.tsx",
      true,
    );
    expect(grepPath.endsWith("OverlaySurface.tsx")).toBe(true);
    expect(grepPath.length).toBeLessThanOrEqual(20);

    const repoLabel = formatPickerGroupLabel("pr-picker", "spiritledsoftware/t3pane", true);
    expect(repoLabel.endsWith("/t3pane")).toBe(true);
    expect(repoLabel.length).toBeLessThanOrEqual(16);

    const providerLabel = formatPickerGroupLabel("model-picker", "Antigravity", true);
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
    expect(result.indices).toBeDefined();
    for (const idx of result.indices!) {
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThan(result.text.length);
    }
    const highlightedChars = result.indices!.map((i) => result.text[i]).join("");
    expect(highlightedChars).toContain("OvS");
  });

  test("returns path and indices unchanged when within column budget", () => {
    const result = truncatePathKeepLeafWithHighlights("src/cli.ts", 30, [4, 5, 6]);
    expect(result.text).toBe("src/cli.ts");
    expect(result.indices).toEqual([4, 5, 6]);
  });

  test("returns explicit loading and search prompts instead of 'No matching items.' for Go to File", () => {
    expect(
      resolvePickerEmptyMessage({
        modeKind: "file-picker",
        query: "",
        hasWorkspace: true,
        resultTag: "Initial",
      }),
    ).toBe("Loading workspace files…");

    expect(
      resolvePickerEmptyMessage({
        modeKind: "file-picker",
        query: "",
        hasWorkspace: true,
        resultTag: "Success",
      }),
    ).toBe("Type to search workspace files…");

    expect(
      resolvePickerEmptyMessage({
        modeKind: "file-picker",
        query: "nonexistent",
        hasWorkspace: true,
        resultTag: "Success",
      }),
    ).toBe("No matching files.");

    expect(
      resolvePickerEmptyMessage({
        modeKind: "file-picker",
        query: "",
        hasWorkspace: false,
        resultTag: "Initial",
      }),
    ).toBe("No active workspace — select a project or thread first.");
  });
});

describe("Switch Project thread count formatting and pluralization", () => {
  test("formats singular and plural thread and project counts", () => {
    expect(formatThreadCount(0)).toBe("0 threads");
    expect(formatThreadCount(1)).toBe("1 thread");
    expect(formatThreadCount(7)).toBe("7 threads");
    expect(formatProjectCount(1)).toBe("1 project");
    expect(formatProjectCount(3)).toBe("3 projects");
  });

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

describe("Select Reasoning Effort active indicator and description budget", () => {
  test("prefixes active effort level with done glyph and tracks prefix length", () => {
    expect(formatEffortRowLabel("Medium", true, "✓")).toEqual({
      text: "✓ Medium",
      prefixLen: 2,
    });
    expect(formatEffortRowLabel("High", false, "✓")).toEqual({
      text: "High",
      prefixLen: 0,
    });
  });

  test("gives effort picker enough detail budget for full descriptions on wide overlays", () => {
    const cols = computePickerDetailMaxCols({
      modeKind: "effort-picker",
      rowInnerCols: 96,
      splitPreview: false,
      labelLength: 18,
      groupLength: 6,
      shortcutLength: 0,
    });
    expect(cols).toBeGreaterThanOrEqual(50);
  });
});

describe("Select Branch badge deduplication", () => {
  test("does not repeat 'local' in detail for non-default local branches", () => {
    expect(
      formatBranchPickerRowMeta({ isRemote: false, isDefault: false, current: false }),
    ).toEqual({
      group: "local",
      detail: undefined,
    });

    expect(
      formatBranchPickerRowMeta({ isRemote: false, isDefault: true, current: false }),
    ).toEqual({
      group: "local",
      detail: "default",
    });

    expect(
      formatBranchPickerRowMeta({ isRemote: false, isDefault: false, current: true }),
    ).toEqual({
      group: "local",
      detail: "current",
    });

    expect(
      formatBranchPickerRowMeta({ isRemote: true, remoteName: "origin" }),
    ).toEqual({
      group: "remote",
      detail: "origin",
    });

    expect(
      formatBranchPickerRowMeta({ isRemote: true, remoteName: "remote" }),
    ).toEqual({
      group: "remote",
      detail: undefined,
    });
  });
});

describe("Keymap Cheat-Sheet fixed-width column alignment", () => {
  test("formats every global Chord cell to the exact uniform column width", () => {
    const layout = computeKeymapGridLayout(100);
    expect(layout.columns).toBe(3);

    const shortCell = formatKeymapGridCell({ key: "Ctrl+K", label: "Palette", custom: false }, layout);
    const longCell = formatKeymapGridCell(
      { key: "Alt+Shift+A", label: "Appearance", custom: true },
      layout,
    );
    expect(shortCell.length).toBe(layout.cellWidth);
    expect(longCell.length).toBe(layout.cellWidth);
    expect(longCell.startsWith("* ")).toBe(true);
    expect(shortCell.startsWith("  ")).toBe(true);
  });

  test("chunks rows evenly by column count", () => {
    expect(chunkKeymapGridRows([1, 2, 3, 4, 5], 3)).toEqual([
      [1, 2, 3],
      [4, 5],
    ]);
  });
});
