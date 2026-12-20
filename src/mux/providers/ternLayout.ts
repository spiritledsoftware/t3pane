/**
 * Pure, socket-free in-place mutators and queries over Tern's disk-persisted
 * `Structure` JSON (`daemon.state`, `app/tern/src/session/attach.rs`).
 *
 * All mutations operate in-place on parsed JSON objects so unknown fields written
 * by newer Tern builds are preserved across `SwapLayout` round-trips.
 */

import type { MuxPaneInfo, SplitDirection } from "../types.ts";
import type { TernPaneInfo } from "./ternProto.ts";

const MIN_SPLIT_RATIO = 0.1;
const MAX_SPLIT_RATIO = 0.9;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export type TernNode =
  | { Leaf: number }
  | {
      Split: {
        id: number;
        axis: "Row" | "Column";
        ratio: number;
        a: TernNode;
        b: TernNode;
        [key: string]: unknown;
      };
    };

export interface TernPip {
  pane: number;
  owner: number;
  corner: string;
  size: { w: number; h: number };
  stashed?: string | null;
  raised: number;
  [key: string]: unknown;
}

export interface TernSavedTab {
  id: number;
  space: number;
  name: string | null;
  root: TernNode;
  focus: number;
  zoomed: boolean;
  pips?: TernPip[];
  sheets?: unknown[];
  [key: string]: unknown;
}

export interface TernSavedPane {
  id: number;
  cwd: string;
  command: string | null;
  browser?: unknown;
  file?: unknown;
  procs?: unknown;
  git?: unknown;
  sqlite?: unknown;
  notebook?: unknown;
  board?: unknown;
  canvas?: unknown;
  screen?: unknown;
  profiler?: unknown;
  disasm?: unknown;
  explorer?: unknown;
  carly?: boolean;
  chooser?: boolean;
  workplane?: unknown;
  plugin?: { fullscreen?: boolean; [key: string]: unknown } | null;
  [key: string]: unknown;
}

export interface TernStructure {
  spaces: Array<{ id: number; name: string; [key: string]: unknown }>;
  space: number;
  tabs: TernSavedTab[];
  active: number | null;
  panes: TernSavedPane[];
  recent: Array<[number, number]>;
  reveal?: number | null;
  [key: string]: unknown;
}

export function clampTernRatio(ratio: number): number {
  return Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, Number.isFinite(ratio) ? ratio : 0.5));
}

export function parseTernStructure(layoutJson: string | undefined): TernStructure | null {
  if (!layoutJson) return null;
  try {
    const parsed = JSON.parse(layoutJson) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Partial<TernStructure>;
    if (!Array.isArray(obj.tabs)) obj.tabs = [];
    if (!Array.isArray(obj.panes)) obj.panes = [];
    if (!Array.isArray(obj.spaces)) obj.spaces = [];
    if (!Array.isArray(obj.recent)) obj.recent = [];
    return obj as TernStructure;
  } catch {
    return null;
  }
}

export function isTerminalSavedPane(pane: TernSavedPane | undefined): boolean {
  if (!pane) return true;
  return (
    pane.browser == null &&
    pane.file == null &&
    pane.procs == null &&
    pane.git == null &&
    pane.sqlite == null &&
    pane.notebook == null &&
    pane.board == null &&
    pane.canvas == null &&
    pane.screen == null &&
    pane.profiler == null &&
    pane.disasm == null &&
    pane.explorer == null &&
    !pane.carly &&
    !pane.chooser &&
    pane.workplane == null &&
    pane.plugin == null
  );
}

function collectLeafIds(node: TernNode | undefined, out: number[]): void {
  if (!node) return;
  if ("Leaf" in node) {
    out.push(node.Leaf);
  } else if ("Split" in node && node.Split) {
    collectLeafIds(node.Split.a, out);
    collectLeafIds(node.Split.b, out);
  }
}

function firstLeafId(node: TernNode | undefined): number | null {
  if (!node) return null;
  if ("Leaf" in node) return node.Leaf;
  return firstLeafId(node.Split.a) ?? firstLeafId(node.Split.b);
}

export function findTabForPane(
  structure: TernStructure,
  paneNum: number,
): { readonly tab: TernSavedTab; readonly isPip: boolean } | null {
  for (const tab of structure.tabs) {
    const leaves: number[] = [];
    collectLeafIds(tab.root, leaves);
    if (leaves.includes(paneNum)) {
      return { tab, isPip: false };
    }
    if (tab.pips?.some((pip) => pip.pane === paneNum)) {
      return { tab, isPip: true };
    }
  }
  return null;
}

export function structureContainsPane(structure: TernStructure | null, paneNum: number): boolean {
  return structure !== null && findTabForPane(structure, paneNum) !== null;
}

function upsertRecentTab(structure: TernStructure, spaceId: number, tabId: number): void {
  const existing = structure.recent.find((pair) => pair[0] === spaceId);
  if (existing) {
    existing[1] = tabId;
  } else {
    structure.recent.push([spaceId, tabId]);
  }
}

function setActiveFocus(structure: TernStructure, tab: TernSavedTab, paneNum: number): void {
  tab.focus = paneNum;
  structure.space = tab.space;
  structure.active = tab.id;
  structure.reveal = paneNum;
  upsertRecentTab(structure, tab.space, tab.id);
}

function replaceLeafWithSplit(
  node: TernNode,
  targetLeaf: number,
  splitNode: TernNode,
): { readonly replaced: boolean; readonly next: TernNode } {
  if ("Leaf" in node) {
    if (node.Leaf === targetLeaf) {
      return { replaced: true, next: splitNode };
    }
    return { replaced: false, next: node };
  }
  const left = replaceLeafWithSplit(node.Split.a, targetLeaf, splitNode);
  if (left.replaced) {
    node.Split.a = left.next;
    return { replaced: true, next: node };
  }
  const right = replaceLeafWithSplit(node.Split.b, targetLeaf, splitNode);
  if (right.replaced) {
    node.Split.b = right.next;
    return { replaced: true, next: node };
  }
  return { replaced: false, next: node };
}

function removeLeafFromTree(
  node: TernNode,
  targetLeaf: number,
): { readonly found: boolean; readonly next: TernNode | null; readonly heir: number | null } {
  if ("Leaf" in node) {
    if (node.Leaf === targetLeaf) {
      return { found: true, next: null, heir: null };
    }
    return { found: false, next: node, heir: null };
  }

  const left = removeLeafFromTree(node.Split.a, targetLeaf);
  if (left.found) {
    if (left.next === null) {
      return { found: true, next: node.Split.b, heir: firstLeafId(node.Split.b) };
    }
    node.Split.a = left.next;
    return { found: true, next: node, heir: left.heir };
  }

  const right = removeLeafFromTree(node.Split.b, targetLeaf);
  if (right.found) {
    if (right.next === null) {
      return { found: true, next: node.Split.a, heir: firstLeafId(node.Split.a) };
    }
    node.Split.b = right.next;
    return { found: true, next: node, heir: right.heir };
  }

  return { found: false, next: node, heir: null };
}

export function validateSplittableOrigin(
  structure: TernStructure,
  originNum: number,
): { readonly tab: TernSavedTab; readonly savedPane: TernSavedPane | undefined } {
  const located = findTabForPane(structure, originNum);
  if (!located) {
    throw new Error(`Tern origin pane ${originNum} not found in layout`);
  }
  if (located.isPip) {
    throw new Error(`Tern pane ${originNum} is a picture in picture (PiP) and cannot be split`);
  }
  const savedPane = structure.panes.find((p) => p.id === originNum);
  if (
    savedPane?.workplane != null ||
    (Array.isArray(located.tab.sheets) && located.tab.sheets.length > 0)
  ) {
    throw new Error(`Tern pane ${originNum} is inside a Workplane tab and cannot be split`);
  }
  if (savedPane?.plugin?.fullscreen) {
    throw new Error(`Tern pane ${originNum} is a fullscreen plugin block and cannot be split`);
  }
  return { tab: located.tab, savedPane };
}

export function applySplitToStructure(
  structure: TernStructure,
  params: {
    readonly originNum: number;
    readonly newPaneNum: number;
    readonly splitId: number;
    readonly direction: SplitDirection;
    readonly targetRatio: number;
    readonly cwd: string;
    readonly savedCommand: string | null;
    readonly focus: boolean;
  },
): void {
  const { tab } = validateSplittableOrigin(structure, params.originNum);
  const before = params.direction === "left" || params.direction === "up";
  const axis: "Row" | "Column" =
    params.direction === "left" || params.direction === "right" ? "Row" : "Column";
  const childARatio = Number((before ? params.targetRatio : 1 - params.targetRatio).toFixed(6));

  const splitNode: TernNode = {
    Split: {
      id: params.splitId,
      axis,
      ratio: childARatio,
      a: { Leaf: before ? params.newPaneNum : params.originNum },
      b: { Leaf: before ? params.originNum : params.newPaneNum },
    },
  };
  const replaced = replaceLeafWithSplit(tab.root, params.originNum, splitNode);
  if (!replaced.replaced) {
    throw new Error(`Tern origin pane ${params.originNum} disappeared from split tree`);
  }
  tab.root = replaced.next;
  tab.zoomed = false;
  if (params.focus) {
    setActiveFocus(structure, tab, params.newPaneNum);
  }
  if (!structure.panes.some((p) => p.id === params.newPaneNum)) {
    structure.panes.push({
      id: params.newPaneNum,
      cwd: params.cwd,
      command: params.savedCommand,
    });
  }
}

function zoomTargetOf(tab: TernSavedTab, paneId: number): number {
  const pip = tab.pips?.find((p) => p.pane === paneId);
  return pip ? pip.owner : paneId;
}

export function applyFocusToStructure(structure: TernStructure, paneNum: number): void {
  const located = findTabForPane(structure, paneNum);
  if (!located) {
    throw new Error(`Tern pane ${paneNum} not found in layout`);
  }
  const { tab } = located;
  if (tab.zoomed && zoomTargetOf(tab, tab.focus) !== zoomTargetOf(tab, paneNum)) {
    tab.zoomed = false;
  }
  const pip = tab.pips?.find((p) => p.pane === paneNum);
  if (pip && pip.stashed != null) {
    pip.stashed = null;
  }
  setActiveFocus(structure, tab, paneNum);
}

/**
 * Remove `paneNum` from `structure` in-place. Returns `true` if `structure` was mutated.
 */
export function applyCloseToStructure(structure: TernStructure, paneNum: number): boolean {
  const located = findTabForPane(structure, paneNum);
  if (!located) return false;

  const { tab, isPip } = located;
  if (isPip) {
    const pips = tab.pips ?? [];
    const pipIdx = pips.findIndex((p) => p.pane === paneNum);
    const removed = pipIdx !== -1 ? pips.splice(pipIdx, 1)[0] : undefined;
    if (tab.focus === paneNum && removed) {
      tab.focus = removed.owner;
    }
  } else {
    const removed = removeLeafFromTree(tab.root, paneNum);
    if (removed.found) {
      if (removed.next !== null) {
        tab.root = removed.next;
        const heir = removed.heir ?? firstLeafId(tab.root);
        if (heir !== null) {
          for (const pip of tab.pips ?? []) {
            if (pip.owner === paneNum) {
              pip.owner = heir;
            }
          }
          if (tab.focus === paneNum) {
            tab.focus = heir;
            tab.zoomed = false;
          }
        }
      } else {
        // Last leaf in tab: promote highest-raised PiP if any, else remove tab
        const pips = tab.pips ?? [];
        if (pips.length > 0) {
          let frontIdx = 0;
          for (let i = 1; i < pips.length; i++) {
            if (pips[i]!.raised > pips[frontIdx]!.raised) {
              frontIdx = i;
            }
          }
          const promoted = pips.splice(frontIdx, 1)[0]!;
          tab.root = { Leaf: promoted.pane };
          for (const pip of pips) {
            if (pip.owner === paneNum) {
              pip.owner = promoted.pane;
            }
          }
          tab.focus = promoted.pane;
          tab.zoomed = false;
        } else {
          const tabIdx = structure.tabs.findIndex((t) => t.id === tab.id);
          if (tabIdx !== -1) structure.tabs.splice(tabIdx, 1);

          structure.recent = structure.recent.filter(([, tid]) => tid !== tab.id);
          if (structure.active === tab.id) {
            const sameSpaceTab = structure.tabs.find((t) => t.space === tab.space);
            if (sameSpaceTab) {
              structure.active = sameSpaceTab.id;
              upsertRecentTab(structure, sameSpaceTab.space, sameSpaceTab.id);
            } else if (structure.tabs.length > 0) {
              const nextTab = structure.tabs[0]!;
              structure.space = nextTab.space;
              structure.active = nextTab.id;
              upsertRecentTab(structure, nextTab.space, nextTab.id);
            } else {
              structure.active = null;
            }
          }
        }
      }
    }
  }

  structure.panes = structure.panes.filter((p) => p.id !== paneNum);
  if (structure.reveal === paneNum) {
    structure.reveal = null;
  }
  return true;
}

interface NormalizedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

function computeLeafRects(
  node: TernNode,
  rect: NormalizedRect,
  out: Map<number, NormalizedRect>,
): void {
  if ("Leaf" in node) {
    out.set(node.Leaf, rect);
    return;
  }
  const ratio = clampTernRatio(node.Split.ratio);
  if (node.Split.axis === "Row") {
    const aw = rect.w * ratio;
    computeLeafRects(node.Split.a, { x: rect.x, y: rect.y, w: aw, h: rect.h }, out);
    computeLeafRects(node.Split.b, { x: rect.x + aw, y: rect.y, w: rect.w - aw, h: rect.h }, out);
  } else {
    const ah = rect.h * ratio;
    computeLeafRects(node.Split.a, { x: rect.x, y: rect.y, w: rect.w, h: ah }, out);
    computeLeafRects(node.Split.b, { x: rect.x, y: rect.y + ah, w: rect.w, h: rect.h - ah }, out);
  }
}

export function applyDirectionalFocusToStructure(
  structure: TernStructure,
  direction: SplitDirection,
): boolean {
  if (structure.active === null) return false;
  const tab = structure.tabs.find(
    (t) => t.space === structure.space && t.id === structure.active,
  );
  if (!tab || tab.zoomed) return false;

  const rects = new Map<number, NormalizedRect>();
  computeLeafRects(tab.root, { x: 0, y: 0, w: 1, h: 1 }, rects);

  const focusedPip = tab.pips?.find((p) => p.pane === tab.focus);
  const originLeaf = focusedPip ? focusedPip.owner : tab.focus;
  const cur = rects.get(originLeaf);
  if (!cur) return false;

  const eps = 1e-4;
  let bestId: number | null = null;
  let bestOverlap = 0;

  for (const [id, cand] of rects.entries()) {
    if (id === originLeaf) continue;
    let touches = false;
    let overlap = 0;

    switch (direction) {
      case "right":
        touches = Math.abs(cand.x - (cur.x + cur.w)) < eps;
        overlap = Math.min(cur.y + cur.h, cand.y + cand.h) - Math.max(cur.y, cand.y);
        break;
      case "left":
        touches = Math.abs(cand.x + cand.w - cur.x) < eps;
        overlap = Math.min(cur.y + cur.h, cand.y + cand.h) - Math.max(cur.y, cand.y);
        break;
      case "down":
        touches = Math.abs(cand.y - (cur.y + cur.h)) < eps;
        overlap = Math.min(cur.x + cur.w, cand.x + cand.w) - Math.max(cur.x, cand.x);
        break;
      case "up":
        touches = Math.abs(cand.y + cand.h - cur.y) < eps;
        overlap = Math.min(cur.x + cur.w, cand.x + cand.w) - Math.max(cur.x, cand.x);
        break;
    }

    if (touches && overlap > eps && overlap > bestOverlap) {
      bestOverlap = overlap;
      bestId = id;
    }
  }

  const nextId = bestId ?? (focusedPip ? focusedPip.owner : null);
  if (nextId === null || nextId === tab.focus) return false;

  tab.focus = nextId;
  structure.reveal = nextId;
  return true;
}

export function extractLiveTerminalPanes(
  structure: TernStructure | null,
  panes: readonly TernPaneInfo[],
): MuxPaneInfo[] {
  const liveById = new Map<number, TernPaneInfo>();
  for (const p of panes) {
    if (p.exited === undefined && p.pane <= MAX_SAFE_BIGINT) {
      liveById.set(Number(p.pane), p);
    }
  }
  if (!structure) {
    return [...liveById.values()].map((p) => ({
      id: p.pane.toString(),
      focused: false,
      floating: false,
      title: p.title || undefined,
    }));
  }

  const savedById = new Map<number, TernSavedPane>();
  for (const sp of structure.panes) {
    savedById.set(sp.id, sp);
  }

  const seen = new Set<number>();
  const result: MuxPaneInfo[] = [];

  const recordEntry = (paneId: number, isActiveTab: boolean, tabFocus: number, floating: boolean) => {
    if (seen.has(paneId)) return;
    const live = liveById.get(paneId);
    if (!live || !isTerminalSavedPane(savedById.get(paneId))) return;
    seen.add(paneId);
    result.push({
      id: String(paneId),
      focused: isActiveTab && tabFocus === paneId,
      floating,
      title: live.title || undefined,
    });
  };

  for (const tab of structure.tabs) {
    const isActiveTab = tab.space === structure.space && tab.id === structure.active;
    const leaves: number[] = [];
    collectLeafIds(tab.root, leaves);
    for (const leafId of leaves) {
      recordEntry(leafId, isActiveTab, tab.focus, false);
    }
    for (const pip of tab.pips ?? []) {
      recordEntry(pip.pane, isActiveTab, tab.focus, true);
    }
  }

  return result;
}
