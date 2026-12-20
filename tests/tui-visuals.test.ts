import { describe, expect, test } from "bun:test";
import { deriveLatestContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import * as DateTime from "effect/DateTime";
import { fuzzyFilterRank, fuzzyMatch, splitHighlightSegments } from "../src/ui/fuzzy.ts";
import {
  buildContextMeter,
  clampHighlightIndices,
  computeDiffStatPips,
  computeShimmerCenter,
  formatCompactTokenCount,
  formatSplitPath,
  inferDiffFileStatus,
  renderFractionalBar,
  renderSparkline,
  sampleSparklineSeries,
  sliceInlineDiff,
  splitDirAndBase,
} from "../src/ui/visuals.ts";

describe("fuzzy matching & match-span highlighting (fzf / television style)", () => {
  test("matches ordered subsequences and ranks prefix/word-boundary matches higher", () => {
    const exact = fuzzyMatch("thread", "ThreadSurface.tsx");
    const subseq = fuzzyMatch("tsfx", "ThreadSurface.tsx");
    expect(exact).not.toBeNull();
    expect(subseq).not.toBeNull();
    expect(exact!.score).toBeGreaterThan(subseq!.score);
    expect(fuzzyMatch("zzz", "ThreadSurface.tsx")).toBeNull();
  });

  test("supports smart-case (case-insensitive for lowercase, sensitive when uppercase present)", () => {
    expect(fuzzyMatch("ts", "ThreadSurface")).not.toBeNull();
    expect(fuzzyMatch("TS", "ThreadSurface")).not.toBeNull();
    expect(fuzzyMatch("TS", "threadsurface")).toBeNull();
  });

  test("splits text into contiguous matched/unmatched highlight segments", () => {
    const res = fuzzyMatch("ts", "ThreadSurface");
    expect(res).not.toBeNull();
    const segs = splitHighlightSegments("ThreadSurface", res!.indices);
    expect(segs.map((s) => s.text).join("")).toBe("ThreadSurface");
    expect(segs.filter((s) => s.matched).map((s) => s.text)).toEqual(["T", "S"]);
  });

  test("ranks primary field matches above secondary matches", () => {
    const items = [
      { label: "Open Settings", detail: "diff theme" },
      { label: "Toggle Diffs", detail: "vcs" },
      { label: "Diffs", detail: "pane" },
    ];
    const ranked = fuzzyFilterRank(items, "diff", (x) => x.label, (x) => x.detail);
    expect(ranked.map((r) => r.item.label)).toEqual(["Diffs", "Toggle Diffs", "Open Settings"]);
    expect(ranked[0]!.indices).toEqual([0, 1, 2, 3]);
    expect(ranked[2]!.indices).toEqual([]);
  });
});

describe("btop / diffnav / Claude Code / Crush TUI visual helpers", () => {
  test("renders 8-level Unicode sparklines cleanly", () => {
    expect(renderSparkline([])).toBe("");
    expect(renderSparkline([0, 0, 0])).toBe("▁▁▁");
    const spark = renderSparkline([0, 1, 4, 8]);
    expect(spark).toHaveLength(4);
    expect(spark[0]).toBe(" ");
    expect(spark[3]).toBe("█");
    expect(renderSparkline([1, 2, 3, 4, 5, 6], 3)).toHaveLength(3);
    // Guards NaN/Infinity values cleanly
    expect(renderSparkline([Number.NaN, Number.POSITIVE_INFINITY, 2, 4])).toBe("  ▅█");
  });

  test("sampleSparklineSeries preserves full series under maxWidth and bins full window above maxWidth", () => {
    const series = Array.from({ length: 30 }, (_, i) => i + 1);
    expect(sampleSparklineSeries(series, 30)).toEqual(series);
    expect(sampleSparklineSeries(series, 40)).toEqual(series);

    const binned = sampleSparklineSeries(series, 10);
    expect(binned).toHaveLength(10);
    // First bin sums [1, 2, 3] = 6, last bin sums [28, 29, 30] = 87
    expect(binned[0]).toBe(6);
    expect(binned[9]).toBe(87);
  });

  test("renders fractional eighth-block horizontal bars", () => {
    expect(renderFractionalBar(0, 5)).toBe("░░░░░");
    expect(renderFractionalBar(1, 5)).toBe("█████");
    const half = renderFractionalBar(0.5, 5);
    expect(half).toHaveLength(5);
    expect(half.startsWith("██")).toBe(true);
    expect(half[2]).toBe("▌");
  });

  test("computes proportional diff-stat pips", () => {
    expect(computeDiffStatPips(0, 0, 5)).toEqual({ plus: "", minus: "", total: 0 });
    expect(computeDiffStatPips(10, 0, 5)).toEqual({ plus: "+++++", minus: "", total: 10 });
    expect(computeDiffStatPips(0, 3, 5)).toEqual({ plus: "", minus: "---", total: 3 });
    const mixed = computeDiffStatPips(99, 1, 5);
    expect(mixed.plus).toBe("++++");
    expect(mixed.minus).toBe("-");
  });

  test("builds context window meter with healthy / warning / error thresholds", () => {
    expect(buildContextMeter(-1, 200_000, null)).toBeNull();
    expect(buildContextMeter(Number.NaN, 200_000, null)).toBeNull();

    const zeroWithMax = buildContextMeter(0, 200_000, 0, 5);
    expect(zeroWithMax).toEqual({
      bar: "░░░░░",
      label: "0%",
      percent: 0,
      tone: "success",
    });

    const zeroUnknownMax = buildContextMeter(0, null, null, 5);
    expect(zeroUnknownMax).toEqual({
      bar: "",
      label: "0 tok",
      percent: 0,
      tone: "success",
    });

    const ok = buildContextMeter(40_000, 200_000, null, 5);
    expect(ok?.percent).toBe(20);
    expect(ok?.tone).toBe("success");
    expect(ok?.bar).toHaveLength(5);

    const warn = buildContextMeter(150_000, 200_000, null, 5);
    expect(warn?.percent).toBe(75);
    expect(warn?.tone).toBe("warning");

    const danger = buildContextMeter(180_000, 200_000, null, 5);
    expect(danger?.percent).toBe(90);
    expect(danger?.tone).toBe("error");

    const unknownMax = buildContextMeter(42_500, null, null, 5);
    expect(unknownMax?.label).toBe("43K tok");
    expect(formatCompactTokenCount(1_250_000)).toBe("1.3M");

    // Post-compaction 0-token snapshot from deriveLatestContextWindowSnapshot renders 0%
    const t0 = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
    const t1 = DateTime.makeUnsafe("2026-01-01T00:01:00.000Z");
    const compactedSnap = deriveLatestContextWindowSnapshot(
      [
        {
          item: {
            id: "cmp-1",
            type: "compaction",
            status: "completed",
            beforeTokenCount: 180_000,
            afterTokenCount: 0,
            completedAt: t1,
            updatedAt: t1,
          } as unknown as Parameters<typeof deriveLatestContextWindowSnapshot>[0][number]["item"],
        },
      ],
      {
        usedTokens: 180_000,
        maxTokens: 200_000,
        updatedAt: DateTime.formatIso(t0),
      },
      null,
    );
    expect(compactedSnap?.usedTokens).toBe(0);
    expect(
      buildContextMeter(
        compactedSnap!.usedTokens,
        compactedSnap!.maxTokens ?? null,
        compactedSnap!.usedPercentage ?? null,
        5,
      ),
    ).toEqual({
      bar: "░░░░░",
      label: "0%",
      percent: 0,
      tone: "success",
    });
  });

  test("splits directory and basename, slices inline diffs, and infers file status", () => {
    expect(splitDirAndBase("src/ui/surfaces/ThreadSurface.tsx")).toEqual({
      dir: "src/ui/surfaces/",
      base: "ThreadSurface.tsx",
    });
    expect(splitDirAndBase("README.md")).toEqual({ dir: "", base: "README.md" });

    const diff = [
      "diff --git a/a.ts b/a.ts",
      "index 111..222 100644",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -1,3 +1,4 @@",
      " const x = 1;",
      "-const y = 2;",
      "+const y = 3;",
      "+const z = 4;",
    ].join("\n");
    const sliced = sliceInlineDiff(diff, 3);
    expect(sliced.lines.map((l) => l.kind)).toEqual(["hunk", "context", "deleted"]);
    expect(sliced.truncatedCount).toBe(2);

    expect(inferDiffFileStatus("a.ts", "a.ts", ["new file mode 100644"])).toBe("A");
    expect(inferDiffFileStatus("a.ts", "a.ts", ["--- /dev/null"])).toBe("A");
    expect(inferDiffFileStatus("a.ts", "a.ts", ["deleted file mode 100644"])).toBe("D");
    expect(inferDiffFileStatus("a.ts", "a.ts", ["+++ /dev/null"])).toBe("D");
    expect(inferDiffFileStatus("a.ts", "b.ts", [])).toBe("R");
    expect(inferDiffFileStatus("a.ts", "a.ts", [])).toBe("M");
    expect(computeShimmerCenter(0, 10)).toBe(-3);
    expect(computeShimmerCenter(5, 10)).toBe(2);

    // Preserves legitimate deleted `-- ` / added `++ ` lines inside hunks and skips git metadata
    const sqlDiff = [
      "diff --git a/q.sql b/q.sql",
      "new file mode 100644",
      "index 000..111 100644",
      "--- /dev/null",
      "+++ b/q.sql",
      "@@ -0,0 +1,3 @@",
      "--- old sql comment",
      "+++ new plus header",
      "+SELECT 1;",
      "\\ No newline at end of file",
    ].join("\n");
    const sqlSlice = sliceInlineDiff(sqlDiff, 10);
    expect(sqlSlice.lines.map((l) => l.kind)).toEqual(["hunk", "deleted", "added", "added"]);
    expect(sqlSlice.truncatedCount).toBe(0);

    // Shared split-path truncation and ellipsis-safe highlight index clamping
    const split = formatSplitPath("src/ui/surfaces/ThreadSurface.tsx", 20, (t, m) =>
      t.length <= m ? t : `${t.slice(0, m - 1)}…`,
    );
    expect(split.dirText.length + split.baseText.length).toBeLessThanOrEqual(20);
    expect(clampHighlightIndices([0, 4, 9, 10], 12, 10, 1)).toEqual([1, 5]);
    expect(clampHighlightIndices([0, 4, 9], 10, 10, 1)).toEqual([1, 5, 10]);
  });
});
