// What changed between two versions of a document: slides paired up, then their units compared.
import { hashString } from '../hash';
import { diceSimilarity, similarity } from '../text-match';
import { wordDiff, type TextOp } from './normalize';
import { slideName, type DocumentUnits, type Unit, type UnitGroup } from './units';

export type SlideRef = { number: number; title?: string };

export type Change =
  | { kind: 'changed'; key: string; old: Unit; new: Unit; ops: TextOp[] }
  | { kind: 'removed'; key: string; old: Unit; slideRemoved?: boolean }
  /** `after` / `before`: the original's units around the place it was added (for placing it later). */
  | { kind: 'added'; key: string; new: Unit; after?: Unit; before?: Unit; slideAdded?: boolean };

export interface SlidePair {
  old?: SlideRef;
  new?: SlideRef;
  /** Paired out of order: the slide moved in the deck. */
  moved?: boolean;
}

export interface VersionDiff {
  changes: Change[];
  slides: SlidePair[];
  /** Units that stayed the same. */
  unchanged: number;
  warnings: string[];
}

/** How alike two units must be to count as one changed unit (rather than one removed and one added). */
const CHANGED_SIMILARITY = 0.5;
const SLIDE_SIMILARITY = 0.5;
const MOVED_SLIDE_SIMILARITY = 0.6;

const changeKey = (kind: string, slide: SlideRef | undefined, a: string, b: string) =>
  hashString(`${kind}\u0000${slide?.title ?? slide?.number ?? ''}\u0000${a}\u0000${b}`);

/** Compare two versions of a document (decks slide by slide). */
export function diffVersions(a: DocumentUnits, b: DocumentUnits): VersionDiff {
  const warnings: string[] = [];
  const changes: Change[] = [];
  const slides: SlidePair[] = [];
  let unchanged = 0;

  const both = a.hasSlides && b.hasSlides;
  // Without slides on both sides, everything is compared as one group.
  const one = (d: DocumentUnits): UnitGroup[] => [{ titleNorm: '', units: d.units }];
  const groupsA = both ? a.groups : one(a);
  const groupsB = both ? b.groups : one(b);
  const pairs = both ? pairGroups(groupsA, groupsB) : [{ a: 0, b: 0 }];
  for (const p of pairs) {
    const ga = p.a !== undefined ? groupsA[p.a] : undefined;
    const gb = p.b !== undefined ? groupsB[p.b] : undefined;
    slides.push({ ...(ga?.slide && { old: ga.slide }), ...(gb?.slide && { new: gb.slide }), ...(p.moved && { moved: true }) });
    if (p.moved && ga?.slide && gb?.slide) {
      warnings.push(`${capital(slideName(gb.slide))} moved (it was slide ${ga.slide.number}): the page keeps its own order`);
    }
    if (ga && !gb) {
      for (const u of ga.units) changes.push({ kind: 'removed', key: changeKey('removed', u.slide, u.norm.text, ''), old: u, ...(both && { slideRemoved: true }) });
      continue;
    }
    if (gb && !ga) {
      for (const u of gb.units) changes.push({ kind: 'added', key: changeKey('added', u.slide, '', u.norm.text), new: u, ...(both && { slideAdded: true }) });
      continue;
    }
    const r = diffUnits(ga!.units, gb!.units);
    unchanged += r.unchanged;
    changes.push(...r.changes);
  }
  return { changes, slides, unchanged, warnings };
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ---------------------------------------------------------------------------------------------
// Slides

function slideSimilarity(a: UnitGroup, b: UnitGroup, content: (g: UnitGroup) => string): number {
  const body = diceSimilarity(content(a), content(b));
  if (a.titleNorm && b.titleNorm) return 0.7 * similarity(a.titleNorm, b.titleNorm) + 0.3 * body;
  return body;
}

/** Pair the groups of two documents: in order where they are alike enough, then out of order (moved slides). */
function pairGroups(a: UnitGroup[], b: UnitGroup[]): { a?: number; b?: number; moved?: boolean }[] {
  const contentCache = new Map<UnitGroup, string>();
  const content = (g: UnitGroup) => {
    let c = contentCache.get(g);
    if (c === undefined) contentCache.set(g, (c = g.units.map((u) => u.norm.text).join(' ').slice(0, 2000)));
    return c;
  };
  const n = a.length;
  const m = b.length;
  const sim: number[][] = a.map((ga) => b.map((gb) => slideSimilarity(ga, gb, content)));
  // Best in-order pairing (sum of similarities of the pairs above the threshold).
  const w = m + 1;
  const best = new Float64Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const s = sim[i][j];
      best[i * w + j] = Math.max(best[(i + 1) * w + j], best[i * w + j + 1], s >= SLIDE_SIMILARITY ? best[(i + 1) * w + j + 1] + s : -Infinity);
    }
  }
  const paired: { a?: number; b?: number; moved?: boolean }[] = [];
  const usedA = new Set<number>();
  const usedB = new Set<number>();
  for (let i = 0, j = 0; i < n && j < m; ) {
    const s = sim[i][j];
    if (s >= SLIDE_SIMILARITY && best[i * w + j] === best[(i + 1) * w + j + 1] + s) {
      paired.push({ a: i, b: j });
      usedA.add(i);
      usedB.add(j);
      i++;
      j++;
    } else if (best[(i + 1) * w + j] >= best[i * w + j + 1]) i++;
    else j++;
  }
  // Out of order: the most alike remaining pairs, greedily.
  const rest: { i: number; j: number; s: number }[] = [];
  for (let i = 0; i < n; i++) if (!usedA.has(i)) for (let j = 0; j < m; j++) if (!usedB.has(j) && sim[i][j] >= MOVED_SLIDE_SIMILARITY) rest.push({ i, j, s: sim[i][j] });
  rest.sort((x, y) => y.s - x.s);
  for (const r of rest) {
    if (usedA.has(r.i) || usedB.has(r.j)) continue;
    paired.push({ a: r.i, b: r.j, moved: true });
    usedA.add(r.i);
    usedB.add(r.j);
  }
  for (let i = 0; i < n; i++) if (!usedA.has(i)) paired.push({ a: i });
  for (let j = 0; j < m; j++) if (!usedB.has(j)) paired.push({ b: j });
  // In the original's order; added slides after the slide before them in the new deck.
  const orderOf = (p: { a?: number; b?: number }) => (p.a !== undefined ? p.a : (paired.filter((q) => q.a !== undefined && q.b !== undefined && q.b < p.b!).map((q) => q.a!).pop() ?? -1) + 0.5);
  return paired.sort((x, y) => orderOf(x) - orderOf(y) || (x.b ?? 0) - (y.b ?? 0));
}

// ---------------------------------------------------------------------------------------------
// Units

const MAX_CELLS = 4_000_000;

/** Compare two runs of units: equal ones stay, alike ones in the same gap are changed, the rest removed / added. */
export function diffUnits(a: Unit[], b: Unit[]): { changes: Change[]; unchanged: number } {
  const same = commonUnits(a, b);
  const changes: Change[] = [];
  let pi = 0;
  let pj = 0;
  const gap = (i: number, j: number) => {
    changes.push(...pairGap(a.slice(pi, i), b.slice(pj, j), a[pi - 1], a[i]));
  };
  for (const [i, j] of same) {
    gap(i, j);
    pi = i + 1;
    pj = j + 1;
  }
  gap(a.length, b.length);
  return { changes, unchanged: same.length };
}

/** Pairs of equal units, in order (the longest common subsequence; patience anchors for very long documents). */
function commonUnits(a: Unit[], b: Unit[]): [number, number][] {
  const out: [number, number][] = [];
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre].norm.text === b[pre].norm.text) out.push([pre, pre]), pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf].norm.text === b[b.length - 1 - suf].norm.text) suf++;
  const mid = lcs(a, b, pre, a.length - suf, pre, b.length - suf);
  out.push(...mid);
  for (let k = suf; k > 0; k--) out.push([a.length - k, b.length - k]);
  return out;
}

function lcs(a: Unit[], b: Unit[], a0: number, a1: number, b0: number, b1: number): [number, number][] {
  const n = a1 - a0;
  const m = b1 - b0;
  if (!n || !m) return [];
  if ((n + 1) * (m + 1) <= MAX_CELLS) {
    const w = m + 1;
    const t = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        t[i * w + j] = a[a0 + i].norm.text === b[b0 + j].norm.text ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
      }
    }
    const out: [number, number][] = [];
    for (let i = 0, j = 0; i < n && j < m; ) {
      if (a[a0 + i].norm.text === b[b0 + j].norm.text) {
        out.push([a0 + i, b0 + j]);
        i++;
        j++;
      } else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) i++;
      else j++;
    }
    return out;
  }
  // Too long for a table: anchor on units that occur once on each side (patience diff), then recurse between them.
  const count = new Map<string, { a: number; b: number; ai: number; bj: number }>();
  for (let i = a0; i < a1; i++) {
    const c = count.get(a[i].norm.text) ?? { a: 0, b: 0, ai: i, bj: -1 };
    c.a++;
    count.set(a[i].norm.text, c);
  }
  for (let j = b0; j < b1; j++) {
    const c = count.get(b[j].norm.text);
    if (c) {
      c.b++;
      c.bj = j;
    }
  }
  const unique = [...count.values()].filter((c) => c.a === 1 && c.b === 1).sort((x, y) => x.ai - y.ai);
  const chain = longestIncreasing(unique.map((c) => c.bj)).map((k) => unique[k]);
  if (!chain.length) return [];
  const out: [number, number][] = [];
  let pa = a0;
  let pb = b0;
  for (const c of chain) {
    out.push(...lcs(a, b, pa, c.ai, pb, c.bj), [c.ai, c.bj]);
    pa = c.ai + 1;
    pb = c.bj + 1;
  }
  out.push(...lcs(a, b, pa, a1, pb, b1));
  return out;
}

/** Indexes of the longest strictly increasing subsequence. */
function longestIncreasing(values: number[]): number[] {
  const tails: number[] = [];
  const prev = new Array<number>(values.length).fill(-1);
  for (let k = 0; k < values.length; k++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (values[tails[mid]] < values[k]) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[k] = tails[lo - 1];
    tails[lo] = k;
  }
  const out: number[] = [];
  for (let k = tails[tails.length - 1] ?? -1; k >= 0; k = prev[k]) out.push(k);
  return out.reverse();
}

/** Inside a gap between equal units: pair alike units in order (changed); the others are removed or added. */
function pairGap(olds: Unit[], news: Unit[], before: Unit | undefined, after: Unit | undefined): Change[] {
  if (!olds.length && !news.length) return [];
  const n = olds.length;
  const m = news.length;
  const sim = olds.map((o) => news.map((nw) => similarity(o.norm.text, nw.norm.text)));
  const w = m + 1;
  const best = new Float64Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const s = sim[i][j];
      best[i * w + j] = Math.max(best[(i + 1) * w + j], best[i * w + j + 1], s >= CHANGED_SIMILARITY ? best[(i + 1) * w + j + 1] + s : -Infinity);
    }
  }
  const out: Change[] = [];
  let lastOld = before;
  const nextOld = (i: number) => (i < n ? olds[i] : after);
  for (let i = 0, j = 0; i < n || j < m; ) {
    if (i < n && j < m && sim[i][j] >= CHANGED_SIMILARITY && best[i * w + j] === best[(i + 1) * w + j + 1] + sim[i][j]) {
      const o = olds[i];
      const nw = news[j];
      out.push({ kind: 'changed', key: changeKey('changed', o.slide, o.norm.text, nw.norm.text), old: o, new: nw, ops: wordDiff(o.text, nw.text) });
      lastOld = o;
      i++;
      j++;
    } else if (i < n && (j >= m || best[(i + 1) * w + j] >= best[i * w + j + 1])) {
      const o = olds[i];
      out.push({ kind: 'removed', key: changeKey('removed', o.slide, o.norm.text, ''), old: o });
      lastOld = o;
      i++;
    } else {
      const nw = news[j];
      const next = nextOld(i);
      out.push({ kind: 'added', key: changeKey('added', nw.slide, '', nw.norm.text), new: nw, ...(lastOld && { after: lastOld }), ...(next && { before: next }) });
      j++;
    }
  }
  return out;
}
