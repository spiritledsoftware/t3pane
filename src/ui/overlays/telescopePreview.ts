import os from "node:os";
import type { ServerProvider } from "@t3tools/contracts";

export const TELESCOPE_SPLIT_MIN_COLS = 90;

export function shouldUseSplitPicker(cols: number): boolean {
  return cols >= TELESCOPE_SPLIT_MIN_COLS;
}

/**
 * Format a workspace path for display, optionally shortening the local user's home directory to `~`.
 */
export function formatDisplayPath(rawPath: string, shortenHome = true): string {
  if (shortenHome) {
    const home = os.homedir();
    if (home && (rawPath === home || rawPath.startsWith(`${home}/`))) {
      return `~${rawPath.slice(home.length)}`;
    }
  }
  return rawPath;
}

export interface TruncatedPathWithHighlights {
  readonly text: string;
  readonly indices?: ReadonlyArray<number>;
}

/**
 * Middle-truncates a path to fit within `maxCols` while keeping the leaf directory or filename
 * readable, remapping fuzzy highlight indices so matched characters remain accurately aligned.
 */
export function truncatePathKeepLeafWithHighlights(
  rawPath: string,
  maxCols: number,
  matchIndices?: ReadonlyArray<number>,
): TruncatedPathWithHighlights {
  if (maxCols <= 1) {
    const text = rawPath.slice(0, Math.max(0, maxCols));
    return {
      text,
      indices: matchIndices?.filter((i) => i >= 0 && i < text.length),
    };
  }
  if (rawPath.length <= maxCols) {
    return { text: rawPath, indices: matchIndices };
  }
  if (maxCols <= 3) {
    const keep = maxCols - 1;
    return {
      text: `${rawPath.slice(0, keep)}…`,
      indices: matchIndices?.filter((i) => i >= 0 && i < keep),
    };
  }

  const sepIdx = rawPath.lastIndexOf("/");
  if (sepIdx > 0 && rawPath.length - sepIdx < maxCols - 2) {
    const tail = rawPath.slice(sepIdx);
    const prefixBudget = Math.max(1, maxCols - tail.length - 1);
    const text = `${rawPath.slice(0, prefixBudget)}…${tail}`;
    if (!matchIndices) return { text };
    const mapped: number[] = [];
    for (const idx of matchIndices) {
      if (idx >= 0 && idx < prefixBudget) {
        mapped.push(idx);
      } else if (idx >= sepIdx && idx < rawPath.length) {
        mapped.push(prefixBudget + 1 + (idx - sepIdx));
      }
    }
    return { text, indices: mapped };
  }

  const tailLen = maxCols - 1;
  const tailStart = rawPath.length - tailLen;
  const text = `…${rawPath.slice(tailStart)}`;
  if (!matchIndices) return { text };
  const mapped: number[] = [];
  for (const idx of matchIndices) {
    if (idx >= tailStart && idx < rawPath.length) {
      mapped.push(1 + (idx - tailStart));
    }
  }
  return { text, indices: mapped };
}

/**
 * Truncate a path to fit within `maxCols` while keeping the leaf directory name visible.
 */
export function truncatePathKeepLeaf(rawPath: string, maxCols: number): string {
  return truncatePathKeepLeafWithHighlights(rawPath, maxCols).text;
}

export interface FilePreviewSlice {
  readonly startLine: number;
  readonly endLine: number;
  readonly totalLines: number;
  readonly code: string;
  readonly focusLine?: number;
}

/**
 * Extract a window of lines from `contents` centered around `focusLine` (1-based)
 * for Telescope-style live syntax-highlighted file previews.
 */
export function sliceFilePreview(
  contents: string,
  focusLine?: number,
  windowLines = 34,
): FilePreviewSlice {
  const allLines = contents.split("\n");
  const totalLines = allLines.length;
  const maxLines = Math.max(6, windowLines);

  let startIdx = 0;
  if (focusLine !== undefined && focusLine >= 1 && totalLines > maxLines) {
    const center = Math.min(totalLines - 1, Math.max(0, focusLine - 1));
    startIdx = Math.max(0, Math.min(totalLines - maxLines, center - Math.floor(maxLines / 2)));
  }
  const endIdx = Math.min(totalLines, startIdx + maxLines);
  const sliced = allLines.slice(startIdx, endIdx);

  return {
    startLine: startIdx + 1,
    endLine: endIdx,
    totalLines,
    code: sliced.join("\n"),
    focusLine: focusLine !== undefined && focusLine >= 1 ? focusLine : undefined,
  };
}

export interface ModelPreviewInfo {
  readonly title: string;
  readonly slug: string;
  readonly providerLabel: string;
  readonly driver: string;
  readonly status: string;
  readonly enabled: boolean;
  readonly contextWindow?: string;
  readonly capabilities: ReadonlyArray<string>;
  readonly effortLevels: ReadonlyArray<string>;
}

/**
 * Extract structured provider/model metadata for the Telescope Model Picker preview pane.
 */
export function buildModelPreviewInfo(
  provider: ServerProvider,
  model: ServerProvider["models"][number],
): ModelPreviewInfo {
  const caps: string[] = [];
  const effortLevels: string[] = [];
  const raw = model as unknown as Record<string, unknown>;

  if (typeof raw.contextWindow === "number" && raw.contextWindow > 0) {
    // Handled below
  }
  const capabilitiesObj = raw.capabilities as Record<string, unknown> | undefined;
  if (capabilitiesObj && typeof capabilitiesObj === "object") {
    for (const [k, v] of Object.entries(capabilitiesObj)) {
      if (v === true) caps.push(k);
    }
    if (Array.isArray(capabilitiesObj.reasoningEffortLevels)) {
      for (const lvl of capabilitiesObj.reasoningEffortLevels) {
        if (typeof lvl === "string") effortLevels.push(lvl);
        else if (lvl && typeof lvl === "object" && typeof (lvl as { value?: unknown }).value === "string") {
          effortLevels.push((lvl as { value: string }).value);
        }
      }
    }
  }
  if (Array.isArray(raw.options)) {
    for (const opt of raw.options as Array<Record<string, unknown>>) {
      if (opt && opt.id === "effort" && Array.isArray(opt.values)) {
        for (const val of opt.values) {
          if (typeof val === "string") effortLevels.push(val);
          else if (val && typeof val === "object" && typeof (val as { value?: unknown }).value === "string") {
            effortLevels.push((val as { value: string }).value);
          }
        }
      }
    }
  }
  if (effortLevels.length === 0) {
    effortLevels.push("low", "medium", "high", "xhigh");
  }

  let contextWindow: string | undefined;
  const ctxVal =
    typeof raw.contextWindow === "number"
      ? raw.contextWindow
      : typeof raw.maxContextTokens === "number"
        ? raw.maxContextTokens
        : undefined;
  if (ctxVal && ctxVal > 0) {
    contextWindow =
      ctxVal >= 1_000_000
        ? `${(ctxVal / 1_000_000).toFixed(1)}M tokens`
        : `${Math.round(ctxVal / 1_000)}K tokens`;
  }

  return {
    title: model.name || model.slug,
    slug: model.slug,
    providerLabel: provider.displayName ?? provider.driver,
    driver: provider.driver,
    status: provider.status,
    enabled: provider.enabled,
    contextWindow,
    capabilities: caps,
    effortLevels: [...new Set(effortLevels)],
  };
}
