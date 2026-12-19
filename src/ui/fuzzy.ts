/**
 * Smart-case subsequence fuzzy matcher & character-span highlighter
 * inspired by `fzf`, `television`, and `snacks.nvim`.
 */

export interface FuzzyMatchResult {
  readonly score: number;
  readonly indices: ReadonlyArray<number>;
}

export interface HighlightSegment {
  readonly text: string;
  readonly matched: boolean;
}

function isWordBoundary(text: string, idx: number): boolean {
  if (idx === 0) return true;
  const prev = text[idx - 1]!;
  const curr = text[idx]!;
  if (prev === "/" || prev === "-" || prev === "_" || prev === "." || prev === " " || prev === ":") {
    return true;
  }
  // camelCase boundary
  if (prev >= "a" && prev <= "z" && curr >= "A" && curr <= "Z") {
    return true;
  }
  return false;
}

/**
 * Matches `query` as an ordered subsequence of `text`.
 * Returns `null` when no subsequence match exists; otherwise a score (higher is better)
 * and the sorted matched character indices in `text`.
 */
export function fuzzyMatch(query: string, text: string): FuzzyMatchResult | null {
  const q = query.trim();
  if (!q) return { score: 0, indices: [] };
  if (!text) return null;

  // Smart-case: case-sensitive if query has uppercase letters, else case-insensitive
  const caseSensitive = q !== q.toLowerCase();
  const needle = caseSensitive ? q : q.toLowerCase();
  const haystack = caseSensitive ? text : text.toLowerCase();

  // Fast exact substring check first to prefer contiguous runs at earliest/boundary positions
  const exactPos = haystack.indexOf(needle);
  if (exactPos >= 0) {
    const indices: number[] = [];
    for (let i = 0; i < needle.length; i++) indices.push(exactPos + i);
    let score = 100 + needle.length * 10;
    if (exactPos === 0) score += 40;
    else if (isWordBoundary(text, exactPos)) score += 24;
    if (needle.length === haystack.length) score += 30;
    score -= exactPos * 0.5;
    score -= Math.min(20, (text.length - needle.length) * 0.15);
    return { score, indices };
  }

  // Greedy forward pass preferring word-boundary matches, with fallback to earliest valid match
  const indices: number[] = [];
  let searchFrom = 0;
  for (let qi = 0; qi < needle.length; qi++) {
    const ch = needle[qi]!;
    let chosen = -1;
    let firstPos = -1;
    for (let ti = searchFrom; ti < haystack.length; ti++) {
      if (haystack[ti] !== ch) continue;
      if (firstPos === -1) firstPos = ti;
      // Prefer consecutive continuation or word boundary if remaining query still fits
      const prevIdx = indices.length > 0 ? indices[indices.length - 1]! : -2;
      if (ti === prevIdx + 1 || isWordBoundary(text, ti)) {
        // Verify remaining needle chars can still match after `ti`
        if (canMatchSuffix(needle, qi + 1, haystack, ti + 1)) {
          chosen = ti;
          break;
        }
      }
    }
    if (chosen === -1) chosen = firstPos;
    if (chosen === -1) return null;
    indices.push(chosen);
    searchFrom = chosen + 1;
  }

  // Score subsequence quality
  let score = 10;
  let consecutive = 0;
  for (let i = 0; i < indices.length; i++) {
    const pos = indices[i]!;
    if (i > 0 && pos === indices[i - 1]! + 1) {
      consecutive++;
      score += 8 + consecutive * 3;
    } else {
      consecutive = 0;
      if (i > 0) {
        score -= Math.min(6, (pos - indices[i - 1]! - 1) * 0.6);
      }
    }
    if (pos === 0) score += 18;
    else if (isWordBoundary(text, pos)) score += 12;
  }
  score -= Math.min(20, (text.length - needle.length) * 0.15);
  return { score, indices };
}

function canMatchSuffix(
  needle: string,
  nStart: number,
  haystack: string,
  hStart: number,
): boolean {
  let hi = hStart;
  for (let ni = nStart; ni < needle.length; ni++) {
    const found = haystack.indexOf(needle[ni]!, hi);
    if (found === -1) return false;
    hi = found + 1;
  }
  return true;
}

/**
 * Splits `text` into contiguous highlighted/unhighlighted segments from sorted `indices`.
 */
export function splitHighlightSegments(
  text: string,
  indices: ReadonlyArray<number>,
): HighlightSegment[] {
  if (!text) return [];
  if (indices.length === 0) return [{ text, matched: false }];

  const set = new Set(indices);
  const segments: HighlightSegment[] = [];
  let buf = "";
  let currentMatched = set.has(0);

  for (let i = 0; i < text.length; i++) {
    const m = set.has(i);
    if (m !== currentMatched) {
      if (buf) segments.push({ text: buf, matched: currentMatched });
      buf = text[i]!;
      currentMatched = m;
    } else {
      buf += text[i]!;
    }
  }
  if (buf) segments.push({ text: buf, matched: currentMatched });
  return segments;
}

/**
 * Filters & ranks an array by fuzzy matching `query` against primary and optional secondary fields.
 */
export function fuzzyFilterRank<T>(
  items: ReadonlyArray<T>,
  query: string,
  getPrimary: (item: T) => string,
  getSecondary?: (item: T) => string | undefined,
): Array<{ readonly item: T; readonly indices: ReadonlyArray<number>; readonly score: number }> {
  const q = query.trim();
  if (!q) {
    return items.map((item) => ({ item, indices: [], score: 0 }));
  }

  const scored: Array<{
    readonly item: T;
    readonly indices: ReadonlyArray<number>;
    readonly score: number;
    readonly origIdx: number;
  }> = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const primary = getPrimary(item);
    const pm = fuzzyMatch(q, primary);
    if (pm) {
      scored.push({ item, indices: pm.indices, score: pm.score + 25, origIdx: i });
      continue;
    }
    if (getSecondary) {
      const sec = getSecondary(item);
      if (sec) {
        const sm = fuzzyMatch(q, sec);
        if (sm) {
          scored.push({ item, indices: [], score: sm.score, origIdx: i });
        }
      }
    }
  }

  scored.sort((a, b) => b.score - a.score || a.origIdx - b.origIdx);
  return scored.map(({ item, indices, score }) => ({ item, indices, score }));
}
