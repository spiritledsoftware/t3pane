import { describe, expect, test } from "bun:test";
import {
  clearFuzzyCache,
  fuzzyFilterRank,
  fuzzyMatch,
  splitHighlightSegments,
} from "../src/ui/fuzzy.ts";

describe("fuzzysort-backed fuzzy matching & smart-case invariants", () => {
  test("smart-case aligns uppercase query to uppercase characters even when lowercase appears earlier", () => {
    const res = fuzzyMatch("TS", "tests/ThreadSurface.tsx");
    expect(res).not.toBeNull();
    expect(res!.indices).toEqual([6, 12]);
    expect(res!.indices.map((i) => "tests/ThreadSurface.tsx"[i])).toEqual(["T", "S"]);
  });

  test("smart-case rejects targets missing uppercase characters", () => {
    expect(fuzzyMatch("TS", "threadsurface.tsx")).toBeNull();
    expect(fuzzyMatch("DiffS", "diffsurface.tsx")).toBeNull();
  });

  test("supports multi-term space-separated lowercase queries with sorted highlight indices", () => {
    const res = fuzzyMatch("surface thread", "ThreadSurface.tsx");
    expect(res).not.toBeNull();
    const indices = res!.indices;
    for (let i = 1; i < indices.length; i++) {
      expect(indices[i]!).toBeGreaterThan(indices[i - 1]!);
    }
    const segs = splitHighlightSegments("ThreadSurface.tsx", indices);
    expect(segs.map((s) => s.text).join("")).toBe("ThreadSurface.tsx");
  });

  test("preserves UTF-16 index alignment across astral emoji and diacritics", () => {
    const emojiText = "🚀a🔥b";
    const emojiRes = fuzzyMatch("ab", emojiText);
    expect(emojiRes).not.toBeNull();
    expect(emojiRes!.indices).toEqual([2, 5]);
    const segs = splitHighlightSegments(emojiText, emojiRes!.indices);
    expect(segs.map((s) => s.text).join("")).toBe(emojiText);
    expect(segs.filter((s) => s.matched).map((s) => s.text)).toEqual(["a", "b"]);

    const diacriticRes = fuzzyMatch("cafe", "café");
    expect(diacriticRes).not.toBeNull();
    expect(diacriticRes!.indices).toEqual([0, 1, 2, 3]);
  });

  test("clearFuzzyCache resets internal state without affecting subsequent results", () => {
    const before = fuzzyMatch("diff", "src/ui/surfaces/DiffSurface.tsx");
    clearFuzzyCache();
    const after = fuzzyMatch("diff", "src/ui/surfaces/DiffSurface.tsx");
    expect(before).not.toBeNull();
    expect(after).not.toBeNull();
    expect(after!.score).toBe(before!.score);
    expect(after!.indices).toEqual(before!.indices);
  });

  test("handles empty queries, empty targets, and long repetitive strings safely", () => {
    expect(fuzzyMatch("   ", "abc")).toEqual({ score: 0, indices: [] });
    expect(fuzzyMatch("abc", "")).toBeNull();
    const longText = `${"a".repeat(500)}b${"a".repeat(500)}`;
    const res = fuzzyMatch("aaaaaaaaaab", longText);
    expect(res).not.toBeNull();
    expect(res!.score).toBeGreaterThan(0);

    const ranked = fuzzyFilterRank(
      [{ name: "alpha" }, { name: "beta" }],
      "",
      (x) => x.name,
    );
    expect(ranked).toHaveLength(2);
    expect(ranked[0]!.indices).toEqual([]);
  });
});
