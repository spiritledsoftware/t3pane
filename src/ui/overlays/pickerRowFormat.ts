import type { OverlayMode } from "../../state/appState.ts";
import { truncatePathKeepLeaf } from "./telescopePreview.ts";

function truncateEnd(text: string, maxCols: number): string {
  if (maxCols <= 0) return "";
  if (text.length <= maxCols) return text;
  if (maxCols === 1) return "…";
  return `${text.slice(0, maxCols - 1)}…`;
}

/**
 * Determines whether the left results list in an overlay picker should keep its
 * disambiguating `group` column visible (e.g. file path in grep, provider in model picker,
 * repository in PR picker) even when the 2-column Telescope preview pane is open.
 */
export function shouldShowGroupInLeftList(
  modeKind: OverlayMode["kind"],
  splitPreview: boolean,
): boolean {
  if (!splitPreview) return true;
  return (
    modeKind === "content-search" ||
    modeKind === "model-picker" ||
    modeKind === "pr-picker"
  );
}

/**
 * Formats a picker row's left-list `group` label, using middle-truncation for file paths
 * and repository identifiers so basenames and repository names remain readable.
 */
export function formatPickerGroupLabel(
  modeKind: OverlayMode["kind"],
  group: string,
  splitPreview: boolean,
): string {
  if (modeKind === "content-search") {
    return truncatePathKeepLeaf(group, splitPreview ? 20 : 26);
  }
  if (modeKind === "pr-picker") {
    return truncatePathKeepLeaf(group, splitPreview ? 16 : 22);
  }
  if (modeKind === "model-picker") {
    return truncateEnd(group, splitPreview ? 14 : 18);
  }
  return truncateEnd(group, 14);
}

export interface TruncatedPathWithHighlights {
  readonly text: string;
  readonly indices?: ReadonlyArray<number>;
}

/**
 * Middle-truncates a file path to fit within `maxCols` while keeping the filename readable,
 * remapping fuzzy highlight indices so matched characters remain accurately aligned.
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

export function resolvePickerEmptyMessage(input: {
  readonly modeKind: OverlayMode["kind"];
  readonly query: string;
  readonly hasWorkspace: boolean;
  readonly resultTag?: "Initial" | "Success" | "Failure";
  readonly selectedProjectTitle?: string | null;
}): string {
  const q = input.query.trim();
  if (input.modeKind === "file-picker") {
    if (!input.hasWorkspace) {
      return "No active workspace — select a project or thread first.";
    }
    if (input.resultTag === "Initial") {
      return "Loading workspace files…";
    }
    if (input.resultTag === "Failure") {
      return "Unable to load workspace files. Type to retry or check connection.";
    }
    return q.length === 0 ? "Type to search workspace files…" : "No matching files.";
  }

  if (input.modeKind === "content-search") {
    if (q.length < 2) {
      return "Type at least 2 characters to search across project files…";
    }
    if (input.resultTag === "Initial") {
      return "Searching project contents…";
    }
    return "No matching lines.";
  }

  if (input.modeKind === "pr-picker") {
    return input.resultTag === "Initial" ? "Loading pull requests…" : "No matching pull requests.";
  }

  if (input.modeKind === "branch-picker") {
    return input.resultTag === "Initial" ? "Loading branches…" : "No matching branches.";
  }

  if (input.modeKind === "thread-switcher" && input.selectedProjectTitle) {
    return `No matching threads in ${input.selectedProjectTitle}. Press Alt+O to switch projects or view All Projects.`;
  }

  return "No matching items.";
}

export function formatThreadCount(count: number): string {
  return count === 1 ? "1 thread" : `${count} threads`;
}

export function formatProjectCount(count: number): string {
  return count === 1 ? "1 project" : `${count} projects`;
}

/**
 * Formats the Switch Project row detail string so thread counts (with proper singular/plural
 * wording) remain visible even when paired with long environment labels.
 */
export function formatProjectPickerDetail(input: {
  readonly environmentLabel?: string | null;
  readonly multiEnv: boolean;
  readonly totalCount: number;
  readonly activeCount: number;
  readonly workingCount: number;
  readonly runningGlyph: string;
  readonly maxCols: number;
}): string {
  const countLabel =
    input.workingCount > 0
      ? `${input.workingCount}${input.runningGlyph} ${formatThreadCount(input.totalCount)}`
      : input.activeCount > 0 && input.activeCount < input.totalCount
        ? `${input.activeCount}/${input.totalCount} threads`
        : formatThreadCount(input.totalCount);

  if (!input.multiEnv || !input.environmentLabel) {
    return countLabel;
  }

  const full = `${input.environmentLabel} · ${countLabel}`;
  if (full.length <= input.maxCols) {
    return full;
  }

  const sep = " · ";
  const envBudget = input.maxCols - countLabel.length - sep.length;
  if (envBudget >= 4) {
    return `${truncateEnd(input.environmentLabel, envBudget)}${sep}${countLabel}`;
  }
  return countLabel;
}

export function formatEffortRowLabel(
  label: string,
  isActive: boolean,
  doneGlyph: string,
): { readonly text: string; readonly prefixLen: number } {
  if (!isActive) return { text: label, prefixLen: 0 };
  const prefix = `${doneGlyph} `;
  return { text: `${prefix}${label}`, prefixLen: prefix.length };
}

/**
 * Computes the column budget for a picker row's right-side `detail` text so 1-column pickers
 * such as Select Reasoning Effort display full descriptions when space allows.
 */
export function computePickerDetailMaxCols(input: {
  readonly modeKind: OverlayMode["kind"];
  readonly rowInnerCols: number;
  readonly splitPreview: boolean;
  readonly labelLength: number;
  readonly groupLength: number;
  readonly shortcutLength: number;
}): number {
  if (input.modeKind === "project-picker") {
    return input.splitPreview ? 24 : 32;
  }
  if (input.splitPreview) {
    return 16;
  }
  const reserved =
    2 + // cursor + gap
    (input.groupLength > 0 ? input.groupLength + 1 : 0) +
    input.labelLength +
    (input.shortcutLength > 0 ? input.shortcutLength + 1 : 0) +
    3; // spacing between left and right columns
  const available = Math.max(22, input.rowInnerCols - reserved);
  if (input.modeKind === "effort-picker") {
    return available;
  }
  return Math.min(48, available);
}

/**
 * Deduplicates local/remote classification in Select Branch so `local` or `remote` is never
 * rendered twice on the same row.
 */
export function formatBranchPickerRowMeta(ref: {
  readonly isRemote?: boolean;
  readonly isDefault?: boolean;
  readonly current?: boolean;
  readonly remoteName?: string | null;
}): { readonly group: "local" | "remote"; readonly detail?: string } {
  if (ref.isRemote) {
    const remote = ref.remoteName?.trim();
    return {
      group: "remote",
      detail: remote && remote !== "remote" ? remote : undefined,
    };
  }
  if (ref.isDefault) {
    return { group: "local", detail: "default" };
  }
  if (ref.current) {
    return { group: "local", detail: "current" };
  }
  return { group: "local", detail: undefined };
}

export interface KeymapGridLayout {
  readonly columns: number;
  readonly cellWidth: number;
  readonly keyWidth: number;
  readonly columnGap: number;
}

export function computeKeymapGridLayout(availableCols: number): KeymapGridLayout {
  const safeCols = Math.max(24, Math.floor(availableCols));
  const columnGap = 2;
  const columns = safeCols >= 96 ? 3 : safeCols >= 58 ? 2 : 1;
  const cellWidth = Math.max(20, Math.floor((safeCols - columnGap * (columns - 1)) / columns));
  const keyWidth = Math.min(14, Math.max(8, Math.floor(cellWidth * 0.42)));
  return { columns, cellWidth, keyWidth, columnGap };
}

/**
 * Formats a single cell for the Keymap Cheat-Sheet Active Global Chords grid to an exact
 * fixed width so all columns align cleanly across rows.
 */
export function formatKeymapGridCell(
  row: { readonly key: string; readonly label: string; readonly custom?: boolean },
  layout: Pick<KeymapGridLayout, "cellWidth" | "keyWidth">,
): string {
  const prefix = row.custom ? "* " : "  ";
  const keyCol = truncateEnd(row.key, layout.keyWidth).padEnd(layout.keyWidth);
  const labelBudget = Math.max(4, layout.cellWidth - prefix.length - layout.keyWidth - 1);
  const labelCol = truncateEnd(row.label, labelBudget);
  return `${prefix}${keyCol} ${labelCol}`.padEnd(layout.cellWidth);
}

export function chunkKeymapGridRows<T>(
  items: ReadonlyArray<T>,
  columns: number,
): ReadonlyArray<ReadonlyArray<T>> {
  const safeCols = Math.max(1, Math.floor(columns));
  const rows: Array<ReadonlyArray<T>> = [];
  for (let i = 0; i < items.length; i += safeCols) {
    rows.push(items.slice(i, i + safeCols));
  }
  return rows;
}
