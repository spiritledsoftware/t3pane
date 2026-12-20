/**
 * Terminal-native data visualization & micro-UI helpers inspired by
 * `btop`, `diffnav`, `Charm Crush`, `Claude Code`, and `OpenCode`.
 */

const SPARK_GLYPHS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"] as const;
const FRACTIONAL_BLOCKS = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉", "█"] as const;

/**
 * Renders an 8-level vertical Unicode sparkline (`▁▂▃▄▅▆▇█`) from a series of non-negative values.
 */
export function renderSparkline(values: ReadonlyArray<number>, maxWidth?: number): string {
  if (values.length === 0) return "";
  const series = (
    maxWidth && values.length > maxWidth ? values.slice(values.length - maxWidth) : values
  ).map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const max = Math.max(0, ...series);
  if (max <= 0) return SPARK_GLYPHS[0].repeat(series.length);

  let out = "";
  for (const clamped of series) {
    if (clamped === 0) {
      out += " ";
      continue;
    }
    const idx = Math.min(
      SPARK_GLYPHS.length - 1,
      Math.max(0, Math.round((clamped / max) * (SPARK_GLYPHS.length - 1))),
    );
    out += SPARK_GLYPHS[idx]!;
  }
  return out;
}

/**
 * Downsamples a full-window series into `maxWidth` contiguous bins when the series is wider
 * than the target sparkline width, preserving the entire time window instead of truncating
 * older buckets.
 */
export function sampleSparklineSeries(
  values: ReadonlyArray<number>,
  maxWidth?: number,
): ReadonlyArray<number> {
  if (values.length === 0 || maxWidth === undefined || maxWidth <= 0 || values.length <= maxWidth) {
    return values;
  }
  const bins: number[] = [];
  for (let i = 0; i < maxWidth; i++) {
    const start = Math.floor((i * values.length) / maxWidth);
    const end = Math.max(start + 1, Math.floor(((i + 1) * values.length) / maxWidth));
    let sum = 0;
    for (let j = start; j < end && j < values.length; j++) {
      const v = values[j]!;
      if (Number.isFinite(v) && v > 0) sum += v;
    }
    bins.push(sum);
  }
  return bins;
}

/**
 * Renders a smooth sub-cell horizontal progress bar using Unicode eighth-blocks (`▏▎▍▌▋▊▉█`),
 * giving 8× finer visual resolution than whole-cell `█` bars (inspired by `btop`).
 */
export function renderFractionalBar(ratio: number, width = 22, emptyChar = "░"): string {
  const safeWidth = Math.max(1, Math.floor(width));
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  const eighths = Math.round(clamped * safeWidth * 8);
  const full = Math.floor(eighths / 8);
  const rem = eighths % 8;
  if (full >= safeWidth) return "█".repeat(safeWidth);
  const partial = rem > 0 ? FRACTIONAL_BLOCKS[rem]! : "";
  const remaining = Math.max(0, safeWidth - full - (partial ? 1 : 0));
  return `${"█".repeat(full)}${partial}${emptyChar.repeat(remaining)}`;
}

export interface DiffStatPipsModel {
  readonly plus: string;
  readonly minus: string;
  readonly total: number;
}

/**
 * Computes proportional `+++--` diff stat pips (inspired by `git diff --stat` and `diffnav`).
 */
export function computeDiffStatPips(
  insertions: number,
  deletions: number,
  maxPips = 5,
): DiffStatPipsModel {
  const adds = Math.max(0, Math.floor(insertions));
  const dels = Math.max(0, Math.floor(deletions));
  const total = adds + dels;
  if (total === 0 || maxPips <= 0) {
    return { plus: "", minus: "", total: 0 };
  }
  const pips = Math.min(maxPips, total);
  let plusCount = Math.round((adds / total) * pips);
  let minusCount = pips - plusCount;
  if (adds > 0 && plusCount === 0) {
    plusCount = 1;
    minusCount = Math.max(0, pips - 1);
  } else if (dels > 0 && minusCount === 0 && pips > 1) {
    minusCount = 1;
    plusCount = Math.max(0, pips - 1);
  }
  return {
    plus: "+".repeat(plusCount),
    minus: "-".repeat(minusCount),
    total,
  };
}

export interface ContextMeterModel {
  readonly bar: string;
  readonly label: string;
  readonly percent: number;
  readonly tone: "success" | "warning" | "error";
}

export function formatCompactTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(Math.round(tokens));
}

/**
 * Builds a compact statusline context-window meter inspired by Claude Code / OpenCode / Codex CLI.
 * Thresholds: `<70%` healthy, `70–85%` warn (consider `/compact`), `>85%` critical.
 */
export function buildContextMeter(
  usedTokens: number,
  maxTokens: number | null,
  usedPercentage: number | null,
  barWidth = 5,
): ContextMeterModel | null {
  if (!Number.isFinite(usedTokens) || usedTokens <= 0) return null;
  const pct =
    usedPercentage !== null && Number.isFinite(usedPercentage)
      ? Math.max(0, Math.min(100, Math.round(usedPercentage)))
      : maxTokens && maxTokens > 0
        ? Math.max(0, Math.min(100, Math.round((usedTokens / maxTokens) * 100)))
        : null;

  if (pct === null) {
    return {
      bar: "",
      label: `${formatCompactTokenCount(usedTokens)} tok`,
      percent: 0,
      tone: "success",
    };
  }

  const tone: ContextMeterModel["tone"] =
    pct >= 85 ? "error" : pct >= 70 ? "warning" : "success";
  const bar = renderFractionalBar(pct / 100, barWidth, "░");
  return {
    bar,
    label: `${pct}%`,
    percent: pct,
    tone,
  };
}

/**
 * Splits a relative file path into dimmed parent directory prefix and bright basename.
 */
export function splitDirAndBase(filePath: string): { readonly dir: string; readonly base: string } {
  const normalized = filePath.replace(/\/+$/, "");
  const slash = normalized.lastIndexOf("/");
  if (slash === -1) return { dir: "", base: normalized };
  return {
    dir: normalized.slice(0, slash + 1),
    base: normalized.slice(slash + 1),
  };
}

/**
 * Truncates a path into dimmed directory prefix + bright basename within `maxWidth` cells,
 * prioritizing basename legibility (shared by Diffs and Files explorers).
 */
export function formatSplitPath(
  filePath: string,
  maxWidth: number,
  truncate: (text: string, max: number) => string,
): { readonly dirText: string; readonly baseText: string } {
  const parts = splitDirAndBase(filePath);
  const budget = Math.max(8, maxWidth);
  const dirText = parts.dir
    ? truncate(parts.dir, Math.max(4, Math.floor(budget * 0.45)))
    : "";
  const baseText = truncate(parts.base, Math.max(6, budget - dirText.length));
  return { dirText, baseText };
}

/**
 * Filters match indices so that when `originalLength > maxChars` (producing a trailing `"…"`
 * at index `maxChars - 1`), neither the ellipsis nor out-of-range characters are highlighted.
 */
export function clampHighlightIndices(
  indices: ReadonlyArray<number> | undefined,
  originalLength: number,
  maxChars: number,
  offset = 0,
): number[] {
  if (!indices || indices.length === 0) return [];
  const limit = originalLength > maxChars ? Math.max(0, maxChars - 1) : originalLength;
  const out: number[] = [];
  for (const idx of indices) {
    if (idx >= 0 && idx < limit) {
      out.push(idx + offset);
    }
  }
  return out;
}

export interface InlineDiffLine {
  readonly kind: "added" | "deleted" | "hunk" | "context";
  readonly text: string;
}

export interface InlineDiffSlice {
  readonly lines: ReadonlyArray<InlineDiffLine>;
  readonly truncatedCount: number;
}

const PRE_HUNK_META_PREFIXES = [
  "diff --git ",
  "index ",
  "--- ",
  "+++ ",
  "new file mode",
  "deleted file mode",
  "old mode ",
  "new mode ",
  "similarity index ",
  "dissimilarity index ",
  "rename from ",
  "rename to ",
  "copy from ",
  "copy to ",
  "Binary files ",
] as const;

/**
 * Extracts a compact, scannable inline diff snippet from a `file_change` tool item's `diffStr`.
 * Skips pre-hunk git metadata headers while preserving legitimate `-- ` / `++ ` code lines inside hunks.
 */
export function sliceInlineDiff(diffStr: string, maxLines = 10): InlineDiffSlice {
  if (!diffStr || !diffStr.trim()) return { lines: [], truncatedCount: 0 };
  const raw = diffStr.split("\n");
  const hasHunkHeader = raw.some((line) => line.startsWith("@@"));
  let inHunk = !hasHunkHeader;
  const filtered: InlineDiffLine[] = [];

  for (const line of raw) {
    if (line.startsWith("@@")) {
      inHunk = true;
      filtered.push({ kind: "hunk", text: line });
      continue;
    }
    if (line.startsWith("\\ No newline")) {
      continue;
    }
    if (!inHunk) {
      continue;
    }
    if (!hasHunkHeader && PRE_HUNK_META_PREFIXES.some((p) => line.startsWith(p))) {
      continue;
    }
    if (line.startsWith("+")) {
      filtered.push({ kind: "added", text: line });
    } else if (line.startsWith("-")) {
      filtered.push({ kind: "deleted", text: line });
    } else if (line.length > 0) {
      filtered.push({ kind: "context", text: line });
    }
  }

  if (filtered.length <= maxLines) {
    return { lines: filtered, truncatedCount: 0 };
  }
  return {
    lines: filtered.slice(0, maxLines),
    truncatedCount: filtered.length - maxLines,
  };
}

/**
 * Computes the sweep cursor index for a Charm Crush–style shimmer text band.
 * Cycles smoothly across `[-3, length + 2]` so the highlight enters and exits cleanly.
 */
export function computeShimmerCenter(tick: number, length: number): number {
  const span = Math.max(4, length + 6);
  return (Math.abs(Math.floor(tick)) % span) - 3;
}

/**
 * Classifies a file's diff status (`A` added, `D` deleted, `R` renamed, `M` modified)
 * from its parsed patch metadata.
 */
export function inferDiffFileStatus(
  oldPath: string,
  newPath: string,
  metaLines: ReadonlyArray<string>,
): "A" | "D" | "R" | "M" {
  for (const line of metaLines) {
    if (line.startsWith("new file") || line === "--- /dev/null") return "A";
    if (line.startsWith("deleted file") || line === "+++ /dev/null") return "D";
    if (line.startsWith("rename ")) return "R";
  }
  if (oldPath && newPath && oldPath !== newPath) return "R";
  return "M";
}
