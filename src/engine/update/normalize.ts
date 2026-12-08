// Text normalisation for comparing documents: the same words count as the same text even when quotes, dashes,
// spaces, case or bullet characters differ. Every normalised character remembers where it came from, so offsets
// found in normalised text map back to the original.

export interface Normalized {
  text: string;
  /**
   * `map[i]` is the offset in the original of normalised character i; `map[text.length]` is the offset just after the
   * last character used. So normalised [i, j) came from original [map[i], map[j]).
   */
  map: number[];
}

const REPLACE: Record<string, string> = {
  '‘': "'", '’': "'", '‚': "'", '‛': "'", '′': "'", '`': "'", '´': "'",
  '“': '"', '”': '"', '„': '"', '‟': '"', '″': '"', '«': '"', '»': '"',
  '‐': '-', '‑': '-', '‒': '-', '–': '-', '—': '-', '―': '-', '−': '-',
  '…': '...',
};

/** Characters that never count: bullets typed as text, zero-width characters and soft hyphens. */
const SKIP = new Set(['•', '▪', '◦', '‣', '⁃', '●', '○', '■', '□', '►', '▶', '✓', '✔', '​', '‌', '‍', '⁠', '﻿', '­']);

const SPACE = /\s/;

/** Lower case, plain quotes and dashes, one space between words, no bullets or invisible characters. */
export function normalizeText(raw: string): Normalized {
  const out: string[] = [];
  const map: number[] = [];
  let space = true; // drop leading whitespace
  let end = 0;
  let i = 0;
  for (const ch of raw) {
    const at = i;
    i += ch.length;
    if (SPACE.test(ch)) {
      if (!space) {
        out.push(' ');
        map.push(at);
        space = true;
      }
      continue;
    }
    if (SKIP.has(ch)) continue;
    const n = REPLACE[ch] ?? (ch.charCodeAt(0) < 128 ? ch.toLowerCase() : ch.normalize('NFKC').toLowerCase());
    for (const c of n) {
      out.push(c);
      map.push(at);
    }
    space = false;
    end = i;
  }
  if (out[out.length - 1] === ' ') {
    out.pop();
    map.pop();
  }
  map.push(out.length ? end : 0);
  return { text: out.join(''), map };
}

/** The normalised offset of an original offset: the first normalised character at or after it. */
export function normalizedOffset(n: Normalized, raw: number): number {
  let lo = 0;
  let hi = n.map.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (n.map[mid] < raw) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export const isWordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}_]/u.test(c);

export interface Token {
  start: number;
  end: number;
  /** What the token counts as: its normalised text (" " for whitespace). */
  key: string;
}

/** Words, runs of whitespace and single other characters, with their offsets. */
export function tokenize(raw: string): Token[] {
  const out: Token[] = [];
  const re = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    const text = m[0];
    const key = SPACE.test(text[0]) ? ' ' : normalizeText(text).text;
    out.push({ start: m.index, end: m.index + text.length, key });
  }
  return out;
}

/** One change between two texts: original [start, end) becomes `text`. */
export interface TextOp {
  start: number;
  end: number;
  text: string;
}

const MAX_CELLS = 250_000;

/**
 * The word-level changes that turn `a` into `b`, as ranges of `a` and their new text. Changes separated by
 * whitespace alone become one, so "big red" → "small blue" is one change.
 */
export function wordDiff(a: string, b: string): TextOp[] {
  const ta = tokenize(a);
  const tb = tokenize(b);
  let pre = 0;
  while (pre < ta.length && pre < tb.length && ta[pre].key === tb[pre].key) pre++;
  let suf = 0;
  while (suf < ta.length - pre && suf < tb.length - pre && ta[ta.length - 1 - suf].key === tb[tb.length - 1 - suf].key) suf++;
  const ma = ta.slice(pre, ta.length - suf);
  const mb = tb.slice(pre, tb.length - suf);
  if (!ma.length && !mb.length) return [];

  // Pairs of equal tokens (i in ma, j in mb), in order: the longest common subsequence, or none when it is too big.
  const same: [number, number][] = [];
  const n = ma.length;
  const m = mb.length;
  if (n && m && (n + 1) * (m + 1) <= MAX_CELLS) {
    const w = m + 1;
    const lcs = new Uint16Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * w + j] = ma[i].key === mb[j].key ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
      }
    }
    for (let i = 0, j = 0; i < n && j < m; ) {
      if (ma[i].key === mb[j].key) {
        same.push([i, j]);
        i++;
        j++;
      } else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) i++;
      else j++;
    }
  }
  // Whitespace alone never anchors a change: it would split "big red" → "small blue" into two.
  const anchors = same.filter(([i]) => ma[i].key !== ' ');

  const ops: (TextOp & { bs: number; be: number })[] = [];
  // Where the middle part ends (the common suffix starts).
  const aTail = suf > 0 ? ta[ta.length - suf].start : a.length;
  const bTail = suf > 0 ? tb[tb.length - suf].start : b.length;
  const aStartOf = (i: number) => (i < ma.length ? ma[i].start : aTail);
  const bStartOf = (j: number) => (j < mb.length ? mb[j].start : bTail);
  let pi = 0;
  let pj = 0;
  const flush = (i: number, j: number) => {
    if (i === pi && j === pj) return;
    const start = aStartOf(pi);
    const end = i > pi ? ma[i - 1].end : start;
    const bs = bStartOf(pj);
    const be = j > pj ? mb[j - 1].end : bs;
    // Next to the previous change with one punctuation mark between (e.g. "2,400" → "3,600"): one change.
    const prev = ops[ops.length - 1];
    if (prev && /^[.,:/-]$/.test(a.slice(prev.end, start)) && a.slice(prev.end, start) === b.slice(prev.be, bs)) {
      prev.end = end;
      prev.be = be;
      prev.text = b.slice(prev.bs, be);
    } else ops.push({ start, end, text: b.slice(bs, be), bs, be });
  };
  for (const [i, j] of anchors) {
    flush(i, j);
    pi = i + 1;
    pj = j + 1;
  }
  flush(ma.length, mb.length);
  return trimOps(ops.map(({ start, end, text }) => ({ start, end, text })), a);
}

/** Drop whitespace-only differences at the edges of each change (keeps the page's own spacing). */
function trimOps(ops: TextOp[], a: string): TextOp[] {
  const out: TextOp[] = [];
  for (const op of ops) {
    let { start, end, text } = op;
    while (start < end && text.length && SPACE.test(a[start]) && SPACE.test(text[0])) {
      start++;
      text = text.slice(1);
    }
    while (start < end && text.length && SPACE.test(a[end - 1]) && SPACE.test(text[text.length - 1])) {
      end--;
      text = text.slice(0, -1);
    }
    if (start === end && !text) continue;
    if (normalizeText(a.slice(start, end)).text === normalizeText(text).text && normalizeText(text).text !== '') continue;
    out.push({ start, end, text });
  }
  return out;
}
