import type { OverlayMode } from "../../state/appState.ts";
import {
  truncatePathKeepLeaf,
  truncatePathKeepLeafWithHighlights,
  type TruncatedPathWithHighlights,
} from "./telescopePreview.ts";

export { truncatePathKeepLeafWithHighlights, type TruncatedPathWithHighlights };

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
  rowInnerCols = 80,
): boolean {
  if (modeKind === "project-picker") {
    return !splitPreview && rowInnerCols >= 56;
  }
  if (!splitPreview) return true;
  return (
    modeKind === "content-search" ||
    modeKind === "model-picker" ||
    modeKind === "pr-picker"
  );
}

/**
 * Computes the column cap for a picker row's left-list `group` disambiguator, scaling down
 * proportionally on narrow overlays so the primary row label is never starved.
 */
export function computePickerGroupMaxCols(
  modeKind: OverlayMode["kind"],
  splitPreview: boolean,
  rowInnerCols = 80,
): number {
  const safeRow = Math.max(20, Math.floor(rowInnerCols));
  if (modeKind === "content-search") {
    const cap = splitPreview ? 20 : 26;
    const ratio = splitPreview ? 0.42 : 0.36;
    return Math.min(cap, Math.max(10, Math.floor(safeRow * ratio)));
  }
  if (modeKind === "pr-picker") {
    const cap = splitPreview ? 16 : 22;
    const ratio = splitPreview ? 0.34 : 0.3;
    return Math.min(cap, Math.max(10, Math.floor(safeRow * ratio)));
  }
  if (modeKind === "model-picker") {
    const cap = splitPreview ? 14 : 18;
    const ratio = splitPreview ? 0.3 : 0.28;
    return Math.min(cap, Math.max(8, Math.floor(safeRow * ratio)));
  }
  return Math.min(14, Math.max(6, Math.floor(safeRow * 0.24)));
}

/**
 * Formats a picker row's left-list `group` label, using middle-truncation for file paths
 * and repository identifiers so basenames and repository names remain readable.
 */
export function formatPickerGroupLabel(
  modeKind: OverlayMode["kind"],
  group: string,
  splitPreview: boolean,
  rowInnerCols = 80,
): string {
  const maxCols = computePickerGroupMaxCols(modeKind, splitPreview, rowInnerCols);
  if (modeKind === "content-search" || modeKind === "pr-picker") {
    return truncatePathKeepLeaf(group, maxCols);
  }
  return truncateEnd(group, maxCols);
}

export function resolvePickerEmptyMessage(input: {
  readonly modeKind: OverlayMode["kind"];
  readonly query: string;
  readonly hasWorkspace: boolean;
  readonly hasEnv?: boolean;
  readonly resultTag?: "Initial" | "Success" | "Failure";
  readonly selectedProjectTitle?: string | null;
}): string {
  const q = input.query.trim();
  const hasEnv = input.hasEnv ?? input.hasWorkspace;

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
    if (!input.hasWorkspace) {
      return "No active workspace — select a project or thread first.";
    }
    if (q.length < 2) {
      return "Type at least 2 characters to search across project files…";
    }
    if (input.resultTag === "Initial") {
      return "Searching project contents…";
    }
    if (input.resultTag === "Failure") {
      return "Unable to search project contents. Check connection or retry.";
    }
    return "No matching lines.";
  }

  if (input.modeKind === "pr-picker") {
    if (!hasEnv) {
      return "No active environment — connect to a server to load pull requests.";
    }
    if (input.resultTag === "Initial") {
      return "Loading pull requests…";
    }
    if (input.resultTag === "Failure") {
      return "Unable to load pull requests.";
    }
    return "No matching pull requests.";
  }

  if (input.modeKind === "branch-picker") {
    if (!input.hasWorkspace) {
      return "No active workspace — select a project or thread first.";
    }
    if (input.resultTag === "Initial") {
      return "Loading branches…";
    }
    if (input.resultTag === "Failure") {
      return "Unable to load branches.";
    }
    return "No matching branches.";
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
 * Shared row budget for Switch Project right-side detail (`env · N threads`), bounded by
 * `rowInnerCols` so project titles keep a readable minimum and thread counts never clip.
 */
export function computeProjectDetailMaxCols(
  rowInnerCols: number,
  splitPreview: boolean,
  showGroup = false,
): number {
  const safeRow = Math.max(20, Math.floor(rowInnerCols));
  const cap = splitPreview ? 24 : 32;
  const groupCols = showGroup ? 8 : 0; // "Project " or "Scope "
  const minTitleCols = Math.max(10, Math.floor(safeRow * 0.34));
  const reserved = 2 + groupCols + minTitleCols + 2; // cursor + group + title + gap
  const available = Math.max(0, safeRow - reserved);
  return Math.min(cap, Math.max(10, available), Math.max(10, safeRow - 2 - groupCols - 10));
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
 * Computes the column budget for a picker row's right-side `detail` text without forcing an
 * unbounded floor that would starve primary labels on narrow overlays.
 */
export function computePickerDetailMaxCols(input: {
  readonly modeKind: OverlayMode["kind"];
  readonly rowInnerCols: number;
  readonly splitPreview: boolean;
  readonly labelLength: number;
  readonly groupLength: number;
  readonly keyHintLength: number;
}): number {
  const safeRow = Math.max(20, Math.floor(input.rowInnerCols));
  if (input.modeKind === "project-picker") {
    return computeProjectDetailMaxCols(safeRow, input.splitPreview, input.groupLength > 0);
  }
  const reserved =
    2 + // cursor + gap
    (input.groupLength > 0 ? input.groupLength + 1 : 0) +
    input.labelLength +
    (input.keyHintLength > 0 ? input.keyHintLength + 1 : 0) +
    3; // spacing between left and right columns
  const available = Math.max(0, safeRow - reserved);
  if (input.splitPreview) {
    return Math.min(16, available);
  }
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
