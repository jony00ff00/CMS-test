// Find each unit of the original version in a page made from it by hand: exact text first, kept in order, then
// close text between the units already found.
import { fuzzyFind } from '../text-match';
import { isWordChar, normalizeText, normalizedOffset, type Normalized } from './normalize';
import type { Unit } from './units';

/**
 * exact / moved / fuzzy: by its text. position / table: by where it sits next to text that was found (`relative.ts`).
 * picked: a place picked by hand (or a suggestion accepted), whatever its text.
 */
export type LocateHow = 'exact' | 'moved' | 'fuzzy' | 'position' | 'table' | 'picked';

export interface Location {
  unit: Unit;
  /** Range in the page's text index. */
  start: number;
  end: number;
  /** Range in the page's normalised text. */
  normStart: number;
  normEnd: number;
  how: LocateHow;
  /** 1 for the same text in order; less for close text, or text found out of order. */
  confidence: number;
  /** Several equally good places: the first one in order was taken. */
  ambiguous?: boolean;
  /** For close text: each normalised offset of the unit → normalised offset in the page. */
  align?: Int32Array;
  /** Why it is thought to be here (position, table, picked). */
  reason?: string;
}

export interface PageText {
  raw: string;
  norm: Normalized;
}

export function pageText(raw: string): PageText {
  return { raw, norm: normalizeText(raw) };
}

/** Candidates per unit above which a unit is too common to anchor the order. */
const MAX_CANDIDATES = 40;
/** Shortest unit (normalised characters) searched by close text. */
const MIN_FUZZY_LENGTH = 6;
/** Lowest confidence a close match is still reported at (below `minConfidence` it is not used). */
const REPORT_CONFIDENCE = 0.55;
/** Work budget for one close-text search (window × pattern length). */
const MAX_FUZZY_WORK = 40_000_000;

interface Candidate {
  unit: number;
  start: number;
  end: number;
  weight: number;
}

/**
 * Locate units (in their own order) in a page. Returns one entry per unit, by `unit.index` order of the given list
 * (undefined: not found).
 */
export function locateUnits(page: PageText, units: Unit[]): (Location | undefined)[] {
  const P = page.norm.text;
  const out: (Location | undefined)[] = new Array(units.length).fill(undefined);
  const raw = (normStart: number, normEnd: number) => ({ start: page.norm.map[normStart], end: rawEnd(page.raw, page.norm, normEnd) });

  // 1. Exact candidates on word boundaries.
  const candidates: Candidate[][] = units.map((u, k) => {
    const pat = u.norm.text;
    const found: Candidate[] = [];
    for (let at = P.indexOf(pat); at >= 0; at = P.indexOf(pat, at + 1)) {
      const end = at + pat.length;
      if ((isWordChar(pat[0]) && isWordChar(P[at - 1])) || (isWordChar(pat[pat.length - 1]) && isWordChar(P[end]))) continue;
      const r = raw(at, end);
      // A unit that is a whole block of the page counts more.
      const whole = isBlockEdge(page.raw, r.start, -1) && isBlockEdge(page.raw, r.end, 1);
      // A short piece (a year, "Yes") inside longer text is no anchor: it would hold that text against the unit it
      // belongs to. It can still be found between its neighbours below.
      if (!whole && pat.length < MIN_FUZZY_LENGTH) continue;
      found.push({ unit: k, start: at, end, weight: pat.length * (whole ? 1.5 : 1) });
      if (found.length > MAX_CANDIDATES) return [];
    }
    return found;
  });

  // 2. The heaviest chain of candidates in the units' order that never overlap (Fenwick tree over end offsets).
  const tree = new MaxTree(P.length + 1);
  const score = new Map<Candidate, { value: number; prev?: Candidate }>();
  let top: Candidate | undefined;
  let topValue = 0;
  for (const list of candidates) {
    const computed = list.map((c) => {
      const best = tree.query(c.start);
      return { c, value: best.value + c.weight, prev: best.item };
    });
    for (const { c, value, prev } of computed) {
      score.set(c, { value, prev });
      tree.update(c.end, value, c);
      if (value > topValue) {
        topValue = value;
        top = c;
      }
    }
  }
  for (let c = top; c; c = score.get(c)!.prev) {
    out[c.unit] = { unit: units[c.unit], ...raw(c.start, c.end), normStart: c.start, normEnd: c.end, how: 'exact', confidence: 1 };
  }

  // 3. Units found once but out of order (e.g. a slide the page shows elsewhere).
  const taken = () => out.filter((l): l is Location => !!l).sort((x, y) => x.normStart - y.normStart);
  let placed = taken();
  const free = (s: number, e: number) => !placed.some((l) => l.normStart < e && s < l.normEnd);
  for (let k = 0; k < units.length; k++) {
    if (out[k] || candidates[k].length !== 1) continue;
    const c = candidates[k][0];
    if (!free(c.start, c.end) || units[k].norm.text.length < MIN_FUZZY_LENGTH) continue;
    out[k] = { unit: units[k], ...raw(c.start, c.end), normStart: c.start, normEnd: c.end, how: 'moved', confidence: 0.9 };
    placed = taken();
  }

  // 4. The rest: between the units found before and after it, the same text first, then close text.
  for (let k = 0; k < units.length; k++) {
    if (out[k]) continue;
    const u = units[k];
    const pat = u.norm.text;
    let ws = 0;
    for (let p = k - 1; p >= 0; p--) if (out[p] && out[p]!.how !== 'moved') { ws = out[p]!.normEnd; break; }
    let we = P.length;
    for (let n = k + 1; n < units.length; n++) if (out[n] && out[n]!.how !== 'moved') { we = out[n]!.normStart; break; }
    if (we <= ws) continue;
    const win = P.slice(ws, we);
    // The same text in the window (a unit too common to anchor the order, e.g. "Yes"): the first one in order.
    const exact = boundedIndexes(win, pat).filter((at) => free(ws + at, ws + at + pat.length));
    if (exact.length) {
      const s = ws + exact[0];
      out[k] = { unit: u, ...raw(s, s + pat.length), normStart: s, normEnd: s + pat.length, how: 'exact', confidence: exact.length === 1 ? 1 : 0.85, ...(exact.length > 1 && { ambiguous: true }) };
      placed = taken();
      continue;
    }
    if (pat.length < MIN_FUZZY_LENGTH || win.length * Math.min(pat.length, 256) > MAX_FUZZY_WORK) continue;
    const budget = Math.floor(pat.length * (1 - REPORT_CONFIDENCE));
    const hits = fuzzyFind(win, pat, budget);
    if (!hits.length) continue;
    const h = hits[0];
    const s = ws + h.start;
    const e = ws + h.end;
    const confidence = Math.max(0, 1 - h.distance / Math.max(pat.length, e - s));
    if (confidence < REPORT_CONFIDENCE || sharedWords(pat, P.slice(s, e)) < 0.5 || !free(s, e)) continue;
    const far = hits.some((x) => Math.abs(x.start - h.start) > pat.length);
    out[k] = {
      unit: u,
      ...raw(s, e),
      normStart: s,
      normEnd: e,
      how: 'fuzzy',
      confidence: far ? confidence * 0.9 : confidence,
      ...(far && { ambiguous: true }),
      align: alignText(pat, P.slice(s, e)),
    };
    placed = taken();
  }
  return out;
}

/** The original offset just after normalised character `normEnd - 1`. */
function rawEnd(raw: string, n: Normalized, normEnd: number): number {
  if (normEnd <= 0) return n.map[0] ?? 0;
  const at = n.map[Math.min(normEnd, n.text.length) - 1];
  const code = raw.charCodeAt(at);
  return at + (code >= 0xd800 && code <= 0xdbff ? 2 : 1);
}

/** The share of `a`'s words that are also in `b` (close letters alone are not the same text). */
function sharedWords(a: string, b: string): number {
  const words = (t: string) => t.match(/[\p{L}\p{N}]+/gu) ?? [];
  const wa = words(a);
  if (!wa.length) return 0;
  const wb = new Set(words(b));
  return wa.filter((w) => wb.has(w)).length / wa.length;
}

/** Offsets of `pat` in `text` on word boundaries. */
function boundedIndexes(text: string, pat: string): number[] {
  const out: number[] = [];
  for (let at = text.indexOf(pat); at >= 0; at = text.indexOf(pat, at + 1)) {
    const end = at + pat.length;
    if ((isWordChar(pat[0]) && isWordChar(text[at - 1])) || (isWordChar(pat[pat.length - 1]) && isWordChar(text[end]))) continue;
    out.push(at);
  }
  return out;
}

/** True when only whitespace lies between `at` and a block boundary (a line break or the text's edge). */
function isBlockEdge(raw: string, at: number, dir: -1 | 1): boolean {
  for (let i = dir < 0 ? at - 1 : at; i >= 0 && i < raw.length; i += dir) {
    if (raw[i] === '\n') return true;
    if (!/\s/.test(raw[i])) return false;
  }
  return true;
}

/** For each offset of `a` (0..a.length), the matching offset in `b`, from an edit-distance alignment. */
export function alignText(a: string, b: string): Int32Array {
  const n = a.length;
  const m = b.length;
  const map = new Int32Array(n + 1);
  if ((n + 1) * (m + 1) > 4_000_000) {
    // Too long to align exactly: spread proportionally.
    for (let i = 0; i <= n; i++) map[i] = Math.round((i * m) / Math.max(1, n));
    return map;
  }
  const w = m + 1;
  const d = new Uint32Array((n + 1) * w);
  for (let i = 0; i <= n; i++) d[i * w] = i;
  for (let j = 0; j <= m; j++) d[j] = j;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const sub = d[(i - 1) * w + j - 1] + (a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1);
      d[i * w + j] = Math.min(sub, d[(i - 1) * w + j] + 1, d[i * w + j - 1] + 1);
    }
  }
  map[n] = m;
  for (let i = n, j = m; i > 0; ) {
    if (j > 0 && d[i * w + j] === d[(i - 1) * w + j - 1] + (a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1)) {
      i--;
      j--;
    } else if (d[i * w + j] === d[(i - 1) * w + j] + 1) {
      i--;
    } else {
      j--;
      continue;
    }
    map[i] = j;
  }
  return map;
}

/** A unit's own offset (in its text) as an offset in the page's text. */
export function pageOffset(page: PageText, loc: Location, unitOffset: number, edge: 'start' | 'end'): number {
  const i = normalizedOffset(loc.unit.norm, unitOffset);
  const j = loc.normStart + (loc.align ? loc.align[i] : i);
  if (edge === 'end') return rawEnd(page.raw, page.norm, j);
  return j >= page.norm.text.length ? page.norm.map[page.norm.text.length] : page.norm.map[j];
}

/** Max over a prefix of positions, remembering which item gave it. */
class MaxTree {
  private readonly value: Float64Array;
  private readonly item: (Candidate | undefined)[];
  constructor(private readonly size: number) {
    this.value = new Float64Array(size + 1);
    this.item = new Array(size + 1);
  }
  /** Best value at positions ≤ pos. */
  query(pos: number): { value: number; item?: Candidate } {
    let value = 0;
    let item: Candidate | undefined;
    for (let i = Math.min(pos, this.size - 1) + 1; i > 0; i -= i & -i) {
      if (this.value[i] > value) {
        value = this.value[i];
        item = this.item[i];
      }
    }
    return { value, item };
  }
  update(pos: number, value: number, item: Candidate) {
    for (let i = pos + 1; i <= this.size; i += i & -i) {
      if (value > this.value[i]) {
        this.value[i] = value;
        this.item[i] = item;
      }
    }
  }
}
