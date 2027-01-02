/**
 * Smart-case fuzzy matcher & character-span highlighter powered by `fuzzysort` v4.
 */

import fuzzysort, { type Prepared } from "fuzzysort";

export interface FuzzyMatchResult {
  readonly score: number;
  readonly indices: ReadonlyArray<number>;
}

export interface HighlightSegment {
  readonly text: string;
  readonly matched: boolean;
}

const EMPTY_INDICES: ReadonlyArray<number> = Object.freeze([]);
const PRIMARY_MATCH_BOOST = 25;
const MAX_PREPARED_CACHE = 16_384;
const MAX_CACHED_STRING_LENGTH = 512;
const preparedCache = new Map<string, Prepared>();

function getPrepared(text: string): Prepared | string {
  if (text.length > MAX_CACHED_STRING_LENGTH) {
    return text;
  }
  const existing = preparedCache.get(text);
  if (existing) {
    // Refresh LRU recency
    preparedCache.delete(text);
    preparedCache.set(text, existing);
    return existing;
  }
  if (preparedCache.size >= MAX_PREPARED_CACHE) {
    const oldest = preparedCache.keys().next().value;
    if (oldest !== undefined) preparedCache.delete(oldest);
  }
  const prepared = fuzzysort.prepare(text);
  preparedCache.set(text, prepared);
  return prepared;
}

/**
 * Clears the internal `fuzzysort` prepared-target cache.
 */
export function clearFuzzyCache(): void {
  preparedCache.clear();
  fuzzysort.cleanup();
}

function isWordBoundary(text: string, idx: number): boolean {
  if (idx === 0) return true;
  const prev = text[idx - 1]!;
  const curr = text[idx]!;
  if (
    prev === "/" ||
    prev === "-" ||
    prev === "_" ||
    prev === "." ||
    prev === " " ||
    prev === ":"
  ) {
    return true;
  }
  return prev >= "a" && prev <= "z" && curr >= "A" && curr <= "Z";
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
 * Case-sensitive subsequence matcher for smart-case terms containing uppercase
 * characters. Uses a single calibrated score scale in `(0, 1]` matching `fuzzysort` v4.
 */
function matchCaseSensitiveTerm(needle: string, text: string): FuzzyMatchResult | null {
  if (!canMatchSuffix(needle, 0, text, 0)) return null;

  const exactPos = text.indexOf(needle);
  if (exactPos >= 0) {
    const indices: number[] = [];
    for (let i = 0; i < needle.length; i++) indices.push(exactPos + i);
    if (exactPos === 0 && needle.length === text.length) {
      return { score: 1, indices };
    }
    let raw = 100 + needle.length * 10;
    if (exactPos === 0) raw += 40;
    else if (isWordBoundary(text, exactPos)) raw += 24;
    raw -= exactPos * 0.5;
    raw -= Math.min(20, (text.length - needle.length) * 0.15);
    const score = 0.5 + 0.5 * (1 - 1 / (1 + Math.max(1, raw) / 100));
    return { score, indices };
  }

  const indices: number[] = [];
  let searchFrom = 0;
  for (let qi = 0; qi < needle.length; qi++) {
    const ch = needle[qi]!;
    let chosen = -1;
    let firstPos = -1;
    for (let ti = searchFrom; ti < text.length; ti++) {
      if (text[ti] !== ch) continue;
      if (firstPos === -1) firstPos = ti;
      const prevIdx = indices.length > 0 ? indices[indices.length - 1]! : -2;
      if (ti === prevIdx + 1 || isWordBoundary(text, ti)) {
        if (canMatchSuffix(needle, qi + 1, text, ti + 1)) {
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

  let raw = 10;
  let consecutive = 0;
  for (let i = 0; i < indices.length; i++) {
    const pos = indices[i]!;
    if (i > 0 && pos === indices[i - 1]! + 1) {
      consecutive++;
      raw += 8 + consecutive * 3;
    } else {
      consecutive = 0;
      if (i > 0) raw -= Math.min(6, (pos - indices[i - 1]! - 1) * 0.6);
    }
    if (pos === 0) raw += 18;
    else if (isWordBoundary(text, pos)) raw += 12;
  }
  raw -= Math.min(20, (text.length - needle.length) * 0.15);
  const score = Math.max(1e-6, 0.9 * (1 - 1 / (1 + Math.max(1, raw) / 60)));
  return { score, indices };
}

function matchSmartCase(query: string, text: string): FuzzyMatchResult | null {
  if (!query.includes(" ")) {
    return matchCaseSensitiveTerm(query, text);
  }
  const terms = query.split(/\s+/);
  const indexSet = new Set<number>();
  let totalScore = 0;
  for (const term of terms) {
    if (!term) continue;
    const termMatch =
      term !== term.toLowerCase()
        ? matchCaseSensitiveTerm(term, text)
        : matchFuzzysort(term, text);
    if (!termMatch) return null;
    totalScore += termMatch.score;
    for (const idx of termMatch.indices) indexSet.add(idx);
  }
  const indices = Array.from(indexSet).sort((a, b) => a - b);
  return { score: totalScore / terms.length, indices };
}

function matchFuzzysort(query: string, text: string): FuzzyMatchResult | null {
  const res = fuzzysort.single(query, getPrepared(text));
  if (!res) return null;
  return { score: res.score, indices: res.indexes };
}

/**
 * Matches `query` against `text` using `fuzzysort` v4 with smart-case semantics
 * (case-insensitive for all-lowercase queries, case-sensitive when uppercase letters appear).
 * Returns `null` when no match exists; otherwise a score in `(0, 1]` (higher is better)
 * and sorted matched UTF-16 character indices in `text`.
 */
export function fuzzyMatch(query: string, text: string): FuzzyMatchResult | null {
  const q = query.trim();
  if (!q) return { score: 0, indices: EMPTY_INDICES };
  if (!text) return null;

  if (q !== q.toLowerCase()) {
    return matchSmartCase(q, text);
  }

  return matchFuzzysort(q, text);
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
    return items.map((item) => ({ item, indices: EMPTY_INDICES, score: 0 }));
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
      scored.push({
        item,
        indices: pm.indices,
        score: pm.score + PRIMARY_MATCH_BOOST,
        origIdx: i,
      });
      continue;
    }
    if (getSecondary) {
      const sec = getSecondary(item);
      if (sec) {
        const sm = fuzzyMatch(q, sec);
        if (sm) {
          scored.push({ item, indices: EMPTY_INDICES, score: sm.score, origIdx: i });
        }
      }
    }
  }

  scored.sort((a, b) => b.score - a.score || a.origIdx - b.origIdx);
  return scored.map(({ item, indices, score }) => ({ item, indices, score }));
}
