// Where text should be, from where it sits relative to text that was found: between two found neighbours (R1), or in
// the same row and column of a table (R2). These are guesses with a reason; below the node's "how sure" setting they
// are listed, not applied.
import type { Element } from 'hast';
import { toString } from 'hast-util-to-string';
import { elementMatch, rangeOf, type DocIndex } from '../doc-index';
import type { Location, PageText } from './locate';
import { normalizeText, normalizedOffset } from './normalize';
import { diceSimilarity as dice } from '../text-match';
import { shorten, type Unit } from './units';

/** Two neighbours found, as many blocks between them in the page as pieces missing: each is very likely its piece. */
export const BETWEEN_CONFIDENCE = 0.6;
/** One piece missing, several blocks between: the most alike one, if it is alike at all. */
export const BETWEEN_ALIKE_CONFIDENCE = 0.5;
/** The cell with the same row and column headings. */
export const TABLE_CONFIDENCE = 0.85;

export interface TableCell {
  el: Element;
  row: number;
  col: number;
  /** Normalised text of the row's first cell and the column's first cell (empty for those cells themselves). */
  rowHead: string;
  colHead: string;
  range?: { start: number; end: number };
}

/** Every cell of every table, with its row and column headings. Nested tables are tables of their own. */
export function tableCells(ix: DocIndex): TableCell[] {
  const out: TableCell[] = [];
  for (const { el, path } of ix.elements) {
    if (el.tagName !== 'table') continue;
    const rows: { el: Element; path: number[] }[][] = [];
    const walk = (node: Element, p: number[]) =>
      node.children.forEach((child, i) => {
        if (child.type !== 'element' || child.tagName === 'table') return;
        if (child.tagName === 'tr') {
          rows.push(
            child.children.flatMap((c, j) => (c.type === 'element' && (c.tagName === 'td' || c.tagName === 'th') ? [{ el: c, path: [...p, i, j] }] : [])),
          );
        } else walk(child, [...p, i]);
      });
    walk(el, path);
    const text = (c: { el: Element } | undefined) => (c ? normalizeText(toString(c.el)).text : '');
    rows.forEach((cells, r) =>
      cells.forEach((cell, c) =>
        out.push({
          el: cell.el,
          row: r,
          col: c,
          rowHead: c > 0 ? text(cells[0]) : '',
          colHead: r > 0 ? text(rows[0][c]) : '',
          range: rangeOf(ix, elementMatch(cell.path)),
        }),
      ),
    );
  }
  return out;
}

/** The page's lines (blocks of its text index), trimmed, with their raw ranges. */
function pageLines(raw: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let from = 0;
  for (let i = 0; i <= raw.length; i++) {
    if (i < raw.length && raw[i] !== '\n') continue;
    let s = from;
    let e = i;
    while (s < e && /\s/.test(raw[s])) s++;
    while (e > s && /\s/.test(raw[e - 1])) e--;
    if (e > s) out.push({ start: s, end: e });
    from = i + 1;
  }
  return out;
}

const quote = (u: Unit) => `“${shorten(u.text, 30)}”`;

/**
 * Guesses for units not found by their text. `located` is by unit index (as `locateUnits` returns it); `skip` holds
 * units found elsewhere (e.g. in the page's code). Returns new locations by unit index.
 */
export function locateRelative(
  page: { ix: DocIndex; text: PageText },
  original: DocIndex,
  units: Unit[],
  located: (Location | undefined)[],
  skip: Set<Unit>,
): Map<number, Location> {
  const out = new Map<number, Location>();
  const raw = page.text.raw;
  const taken: { start: number; end: number }[] = located.filter((l): l is Location => !!l).map((l) => ({ start: l.start, end: l.end }));
  const free = (s: number, e: number) => !taken.some((t) => t.start < e && s < t.end);
  const make = (u: Unit, start: number, end: number, how: 'position' | 'table', confidence: number, reason: string): Location => {
    taken.push({ start, end });
    return {
      unit: u,
      start,
      end,
      normStart: normalizedOffset(page.text.norm, start),
      normEnd: normalizedOffset(page.text.norm, end),
      how,
      confidence,
      reason,
    };
  };
  const missing = (k: number) => !located[k] && !skip.has(units[k]) && !out.has(k);

  // R2: tables. A cell of the original is the page's cell with the same row and column headings.
  const cells = units.some((u, k) => u.part === 'table' && missing(k)) ? tableCells(original) : [];
  const pageCells = cells.length ? tableCells(page.ix) : [];
  for (let k = 0; k < units.length; k++) {
    const u = units[k];
    if (u.part !== 'table' || !missing(k)) continue;
    const cell = cells.find((c) => c.range && c.range.start <= u.start && u.end <= c.range.end);
    if (!cell?.rowHead || !cell.colHead) continue;
    const same = pageCells.filter((c) => c.rowHead === cell.rowHead && c.colHead === cell.colHead && c.range);
    const target = same.find((c) => {
      const r = trimmed(raw, c.range!);
      return r.end > r.start && free(r.start, r.end);
    });
    if (!target) continue;
    const r = trimmed(raw, target.range!);
    const heads = `“${shorten(toString(cellAt(cells, cell, 'row')?.el ?? cell.el), 20)}” × “${shorten(toString(cellAt(cells, cell, 'col')?.el ?? cell.el), 20)}”`;
    out.set(k, make(u, r.start, r.end, 'table', same.length > 1 ? TABLE_CONFIDENCE - 0.1 : TABLE_CONFIDENCE, `In the same row and column of a table (${heads})`));
  }

  // R1: between two found neighbours on the same slide.
  const found = (k: number) => {
    const l = located[k] ?? out.get(k);
    return l && l.how !== 'moved' ? l : undefined;
  };
  const lines = pageLines(raw);
  for (let k = 0; k < units.length; ) {
    if (!missing(k)) {
      k++;
      continue;
    }
    // A run of missing units k..j-1.
    let j = k;
    while (j < units.length && missing(j) && units[j].slide?.number === units[k].slide?.number) j++;
    const prev = k > 0 && units[k - 1].slide?.number === units[k].slide?.number ? found(k - 1) : undefined;
    const next = j < units.length && units[j].slide?.number === units[k].slide?.number ? found(j) : undefined;
    const run = units.slice(k, j);
    const runIdx = k;
    k = j;
    if (!prev || !next || prev.end > next.start) continue;
    const between = lines.filter((l) => l.start >= prev.end && l.end <= next.start && free(l.start, l.end));
    const reason = `Between ${quote(prev.unit)} and ${quote(next.unit)}`;
    if (between.length === run.length) {
      run.forEach((u, i) => out.set(runIdx + i, make(u, between[i].start, between[i].end, 'position', BETWEEN_CONFIDENCE, reason)));
    } else if (run.length === 1 && between.length > 1) {
      const u = run[0];
      let best: { l: { start: number; end: number }; s: number } | undefined;
      for (const l of between) {
        const s = dice(u.norm.text, normalizeText(raw.slice(l.start, l.end)).text);
        if (!best || s > best.s) best = { l, s };
      }
      if (best && best.s >= 0.3) out.set(runIdx, make(u, best.l.start, best.l.end, 'position', BETWEEN_ALIKE_CONFIDENCE, `${reason}, the most alike text there`));
    }
  }
  return out;
}

function cellAt(cells: TableCell[], cell: TableCell, which: 'row' | 'col'): TableCell | undefined {
  return cells.find((c) => c.el !== cell.el && (which === 'row' ? c.row === cell.row && c.col === 0 : c.col === cell.col && c.row === 0) && sameTable(cells, c, cell));
}

function sameTable(cells: TableCell[], a: TableCell, b: TableCell): boolean {
  // Cells of one table are next to each other in the list, from row 0 col 0.
  const ia = cells.indexOf(a);
  const ib = cells.indexOf(b);
  const [lo, hi] = ia < ib ? [ia, ib] : [ib, ia];
  for (let i = lo + 1; i <= hi; i++) if (cells[i].row === 0 && cells[i].col === 0) return false;
  return true;
}

function trimmed(raw: string, r: { start: number; end: number }) {
  let s = r.start;
  let e = r.end;
  while (s < e && /\s/.test(raw[s])) s++;
  while (e > s && /\s/.test(raw[e - 1])) e--;
  return { start: s, end: e };
}

