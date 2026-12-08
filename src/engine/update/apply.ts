// Apply the differences between two versions of a document to a page made from the first one by hand.
import type { Element, ElementContent, Nodes, Root, Text } from 'hast';
import { buildTextIndex, locate, nodeAtPath, type TextIndex } from '../document';
import { enclosingBlock, indexDocument } from '../doc-index';
import type { CmsDocument, Selection } from '../types';
import { diffVersions, type Change } from './diff';
import { locateUnits, pageOffset, pageText, type Location, type PageText } from './locate';
import { normalizeText } from './normalize';
import { documentUnits, shorten, slideName, type Unit } from './units';

export type UpdateStatus =
  /** Done. */
  | 'applied'
  /** The original's text was not found in the page. */
  | 'not-found'
  /** Found, but not surely enough to change. */
  | 'low-confidence'
  /** Found, but the page's wording differs where the change is. */
  | 'conflict'
  /** New text: not added to the page (yet). */
  | 'not-placed'
  /** Removed text that the page never had: nothing to do. */
  | 'not-in-page'
  /** Left alone by a decision (or the options). */
  | 'skipped';

export interface UpdateChange {
  /** Stable for the same change: decisions are stored under it. */
  key: string;
  kind: Change['kind'];
  slide?: { number: number; title?: string };
  old?: string;
  new?: string;
  status: UpdateStatus;
  confidence?: number;
  how?: Location['how'];
  /** What happened, in words. */
  message: string;
  /** A slide added or removed as a whole. */
  wholeSlide?: boolean;
}

export interface UpdateDecision {
  /** skip: leave the page alone; apply: change it even at low confidence. */
  action: 'skip' | 'apply';
}

export interface UpdateOptions {
  /** Compare speaker notes too (default false). */
  includeNotes?: boolean;
  /** Lowest confidence a place is changed at without asking (default 0.8). */
  minConfidence?: number;
  /** remove (default): text removed from the deck goes from the page; report: only list it. */
  removed?: 'remove' | 'report';
  decisions?: Record<string, UpdateDecision>;
}

export interface UpdateResult {
  document: CmsDocument;
  changes: UpdateChange[];
  /** The original's units found in the page, as a selection of the page (for the "Recognised" view). */
  recognised: Selection;
  /** How many of the original's units were found in the page. */
  found: number;
  units: number;
  unchanged: number;
  warnings: string[];
  problems: string[];
}

export const DEFAULT_MIN_CONFIDENCE = 0.8;

/** Elements that are content of their own: a block holding one is never removed with its text. */
const KEEP_TAGS = new Set(['img', 'picture', 'svg', 'video', 'audio', 'iframe', 'canvas', 'object', 'embed', 'input', 'select', 'textarea', 'button', 'script', 'style', 'template', 'math']);
/** Never removed as a whole, even when the text in them goes. */
const NEVER_REMOVE = new Set(['body', 'main', 'html']);

interface TextEdit {
  start: number;
  end: number;
  text: string;
  /** Where an insertion attaches: to the text before it (backward) or after it. */
  bias: 'forward' | 'backward';
}

/**
 * Bring `page` up to date: every difference between `original` and `updated` is found in the page and applied
 * there; everything else in the page stays as it is.
 */
export function updateFromVersion(page: CmsDocument, original: CmsDocument, updated: CmsDocument, options: UpdateOptions = {}): UpdateResult {
  const minConfidence = options.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  const decisions = options.decisions ?? {};
  const a = documentUnits(original, { includeNotes: options.includeNotes });
  const b = documentUnits(updated, { includeNotes: options.includeNotes });
  const diff = diffVersions(a, b);

  // Work on a copy: nodes never change their inputs.
  const tree = structuredClone(page.tree) as Root;
  const copy: CmsDocument = { ...page, tree };
  const index = buildTextIndex(tree);
  const text = pageText(index.text);
  const located = locateUnits(text, a.units);
  const where = new Map<Unit, Location>();
  located.forEach((l, k) => l && where.set(a.units[k], l));

  const edits: TextEdit[] = [];
  const removeBlocks: Element[] = [];
  const changes: UpdateChange[] = [];
  const warnings = [...diff.warnings];
  const ix = indexDocument(copy);

  // A slide removed as a whole: the element holding exactly its text (e.g. its <section>) goes in one piece.
  const slideBlocks = options.removed === 'report' ? new Map<Change, Element>() : removedSlideBlocks(ix, text, diff.changes, where, minConfidence, decisions);

  for (const change of diff.changes) {
    const base = describe(change);
    const decision = decisions[change.key]?.action;
    if (decision === 'skip') {
      changes.push({ ...base, status: 'skipped', message: 'Left as it is (skipped)' });
      continue;
    }
    if (change.kind === 'added') {
      changes.push({ ...base, status: 'not-placed', message: 'New text: not added to the page' });
      continue;
    }
    const loc = where.get(change.old);
    if (!loc) {
      if (change.kind === 'removed') changes.push({ ...base, status: 'not-in-page', message: 'Removed; the page does not have it' });
      else changes.push({ ...base, status: 'not-found', message: 'Not found in the page' });
      continue;
    }
    const found = { confidence: round(loc.confidence), how: loc.how };
    if (loc.confidence < minConfidence && decision !== 'apply') {
      changes.push({ ...base, ...found, status: 'low-confidence', message: `Found only roughly (${Math.round(loc.confidence * 100)}% sure): not changed` });
      continue;
    }
    if (change.kind === 'removed') {
      if (options.removed === 'report') {
        changes.push({ ...base, ...found, status: 'skipped', message: 'Removed in the new version: left in the page (the node only reports removals)' });
        continue;
      }
      const block = slideBlocks.get(change) ?? removableBlock(ix, text, loc);
      if (block) removeBlocks.push(block);
      else edits.push(removalEdit(text.raw, loc));
      changes.push({ ...base, ...found, status: 'applied', message: slideBlocks.has(change) ? `Removed with its slide (its ${block!.tagName})` : block ? `Removed (its ${block.tagName})` : 'Removed' });
      continue;
    }
    // Changed: only the words that changed, where the page still has the original's words around them.
    const planned: TextEdit[] = [];
    let conflict: string | undefined;
    for (const op of change.ops) {
      const insertion = op.start === op.end;
      const start = insertion && op.start >= change.old.text.length ? pageOffset(text, loc, op.start, 'end') : pageOffset(text, loc, op.start, 'start');
      const end = insertion ? start : pageOffset(text, loc, op.end, 'end');
      if (loc.how === 'fuzzy') {
        const expected = normalizeText(withContext(change.old.text, op.start, op.end, 0, change.old.text.length)).text;
        const actual = normalizeText(withContext(text.raw, start, Math.max(start, end), loc.start, loc.end)).text;
        if (expected !== actual) {
          conflict = lineAround(text.raw, loc.start, loc.end);
          break;
        }
      }
      planned.push({ start, end: Math.max(start, end), text: op.text, bias: insertion && op.start > 0 ? 'backward' : 'forward' });
    }
    if (conflict !== undefined && decision !== 'apply') {
      changes.push({ ...base, ...found, status: 'conflict', message: `The page says it differently (“${shorten(conflict, 50)}”): not changed` });
      continue;
    }
    edits.push(...planned);
    changes.push({ ...base, ...found, status: 'applied', message: loc.how === 'exact' ? 'Changed' : loc.how === 'moved' ? 'Changed (found elsewhere in the page)' : `Changed (found ${Math.round(loc.confidence * 100)}% sure)` });
  }

  applyTextEdits(index, edits, warnings);
  removeElements(tree, removeBlocks);

  const found = located.filter(Boolean).length;
  if (a.units.length >= 5 && found / a.units.length < 0.3) {
    warnings.push(`Only ${found} of the original’s ${a.units.length} pieces of text were found in the page: is it the page made from this document?`);
  }
  const recognised: Selection = {
    kind: 'selection',
    document: page,
    matches: located
      .filter((l): l is Location => !!l)
      .sort((x, y) => x.start - y.start)
      .map((l) => ({ match: { kind: 'text' as const, start: l.start, end: l.end }, text: text.raw.slice(l.start, l.end), status: l.how === 'fuzzy' ? 'fuzzy' : l.how === 'moved' ? 'moved' : 'exact', confidence: round(l.confidence) })),
    warnings: [],
  };
  return {
    document: copy,
    changes,
    recognised,
    found,
    units: a.units.length,
    unchanged: diff.unchanged,
    warnings,
    problems: problemsOf(changes),
  };
}

/** The page's whole line (block) around a range. */
function lineAround(raw: string, start: number, end: number): string {
  const from = raw.lastIndexOf('\n', start - 1) + 1;
  const to = raw.indexOf('\n', end);
  return raw.slice(from, to < 0 ? raw.length : to);
}

const round = (n: number) => Math.round(n * 100) / 100;

function describe(change: Change): Omit<UpdateChange, 'status' | 'message'> {
  const unit = change.kind === 'added' ? change.new : change.old;
  return {
    key: change.key,
    kind: change.kind,
    ...(unit.slide && { slide: unit.slide }),
    ...(change.kind !== 'added' && { old: change.old.text }),
    ...(change.kind !== 'removed' && { new: change.new.text }),
    ...(((change.kind === 'added' && change.slideAdded) || (change.kind === 'removed' && change.slideRemoved)) && { wholeSlide: true }),
  };
}

/** The text around a change (one word each side), so a close match is only changed where the words agree. */
function withContext(s: string, start: number, end: number, lo: number, hi: number): string {
  const before = /(\S+\s*)$/.exec(s.slice(Math.max(lo, start - 40), start))?.[1] ?? '';
  const after = /^(\s*\S+)/.exec(s.slice(end, Math.min(hi, end + 40)))?.[1] ?? '';
  return before + s.slice(start, end) + after;
}

/** For each slide removed as a whole and found completely in the page: the element holding exactly its text. */
function removedSlideBlocks(
  ix: ReturnType<typeof indexDocument>,
  text: PageText,
  changes: Change[],
  where: Map<Unit, Location>,
  minConfidence: number,
  decisions: Record<string, UpdateDecision>,
): Map<Change, Element> {
  const out = new Map<Change, Element>();
  const bySlide = new Map<number, Extract<Change, { kind: 'removed' }>[]>();
  for (const c of changes) {
    if (c.kind !== 'removed' || !c.slideRemoved || !c.old.slide) continue;
    const list = bySlide.get(c.old.slide.number) ?? [];
    list.push(c);
    bySlide.set(c.old.slide.number, list);
  }
  for (const list of bySlide.values()) {
    const locs = list.map((c) => where.get(c.old));
    if (locs.some((l) => !l || l.confidence < minConfidence) || list.some((c) => decisions[c.key])) continue;
    const found = locs as Location[];
    const start = Math.min(...found.map((l) => l.start));
    const end = Math.max(...found.map((l) => l.end));
    // The smallest element holding all of them…
    const first = enclosingBlock(ix, start);
    if (!first) continue;
    let path = [...first.parent, first.start];
    const covers = (p: number[]) => {
      const r = ix.ranges.get(p.join('.'));
      return !!r && r.start <= start && r.end >= end;
    };
    while (path.length > 1 && !covers(path)) path = path.slice(0, -1);
    if (!covers(path)) continue;
    // …and nothing else: its text is the slide's text, in any spacing.
    const r = ix.ranges.get(path.join('.'))!;
    const own = normalizeText(text.raw.slice(r.start, r.end)).text.replace(/ /g, '');
    const slide = found.map((l) => normalizeText(text.raw.slice(l.start, l.end)).text).join('').replace(/ /g, '');
    const el = nodeAtPath(ix.doc.tree, path);
    if (own !== slide || el?.type !== 'element' || NEVER_REMOVE.has(el.tagName) || hasKeptContent(el)) continue;
    for (const c of list) out.set(c, el);
  }
  return out;
}

/** The block to remove with a unit's text: the largest element around it that holds nothing else. */
function removableBlock(ix: ReturnType<typeof indexDocument>, text: PageText, loc: Location): Element | undefined {
  const block = enclosingBlock(ix, loc.start);
  if (!block) return undefined;
  let path = [...block.parent, block.start];
  const unitNorm = loc.unit.norm.text;
  const holdsOnly = (p: number[]) => {
    const node = nodeAtPath(ix.doc.tree, p);
    if (node?.type !== 'element' || NEVER_REMOVE.has(node.tagName) || hasKeptContent(node)) return false;
    const r = ix.ranges.get(p.join('.'));
    if (!r || r.start > loc.start || r.end < loc.end) return false;
    const own = normalizeText(text.raw.slice(r.start, r.end)).text;
    return own === unitNorm || (loc.how === 'fuzzy' && own === normalizeText(text.raw.slice(loc.start, loc.end)).text);
  };
  if (!holdsOnly(path)) return undefined;
  while (path.length > 1 && holdsOnly(path.slice(0, -1))) path = path.slice(0, -1);
  return nodeAtPath(ix.doc.tree, path) as Element;
}

function hasKeptContent(node: Nodes): boolean {
  if (node.type !== 'element' && node.type !== 'root') return false;
  return node.children.some((c) => c.type === 'element' && (KEEP_TAGS.has(c.tagName) || hasKeptContent(c)));
}

/** Remove a unit's text from inside a block, with one space next to it. */
function removalEdit(raw: string, loc: Location): TextEdit {
  let { start, end } = loc;
  if (raw[end] === ' ') end++;
  else if (raw[start - 1] === ' ') start--;
  return { start, end, text: '', bias: 'forward' };
}

/** Apply text edits to the text nodes (from the end backwards, so earlier offsets stay valid). */
function applyTextEdits(index: TextIndex, edits: TextEdit[], warnings: string[]) {
  const sorted = [...edits].sort((x, y) => y.start - x.start || y.end - x.end);
  let limit = Infinity;
  for (const e of sorted) {
    if (e.end > limit) {
      warnings.push(`Two changes overlap in the page near “${shorten(index.text.slice(e.start, e.end + 20), 30)}”: one was left out`);
      continue;
    }
    limit = e.start;
    replaceRange(index, e);
  }
}

function replaceRange(index: TextIndex, e: TextEdit) {
  const { segments } = index;
  if (e.start === e.end) {
    const at = locate(index, e.start, e.bias);
    if (!at) return;
    const node = at.segment.node;
    node.value = node.value.slice(0, at.offset) + e.text + node.value.slice(at.offset);
    return;
  }
  let inserted = false;
  for (const seg of segments) {
    if (seg.end <= e.start || seg.start >= e.end) continue;
    const from = Math.max(e.start, seg.start) - seg.start;
    const to = Math.min(e.end, seg.end) - seg.start;
    const node: Text = seg.node;
    node.value = node.value.slice(0, from) + (inserted ? '' : e.text) + node.value.slice(to);
    inserted = true;
  }
}

/** Remove elements from the tree (by reference). */
function removeElements(tree: Root, elements: Element[]) {
  if (!elements.length) return;
  const gone = new Set<Nodes>(elements);
  const walk = (node: Root | Element) => {
    node.children = (node.children as ElementContent[]).filter((c) => !gone.has(c)) as typeof node.children;
    for (const c of node.children) if (c.type === 'element') walk(c);
  };
  walk(tree);
}

/** One problem per change the page did not get (an added slide is one problem). */
function problemsOf(changes: UpdateChange[]): string[] {
  const out: string[] = [];
  const addedSlides = new Map<string, { slide: UpdateChange['slide']; count: number }>();
  for (const c of changes) {
    const where = c.slide ? `${capital(slideName(c.slide))}: ` : '';
    const what = shorten(c.old ?? c.new ?? '', 50);
    if (c.status === 'not-placed' && c.wholeSlide) {
      const k = `${c.slide?.number}`;
      const entry = addedSlides.get(k) ?? { slide: c.slide, count: 0 };
      entry.count++;
      addedSlides.set(k, entry);
      continue;
    }
    if (c.status === 'not-found') out.push(`${where}“${what}” changed, but it was not found in the page`);
    else if (c.status === 'low-confidence') out.push(`${where}“${what}” changed, but it was found only roughly (${Math.round((c.confidence ?? 0) * 100)}% sure)`);
    else if (c.status === 'conflict') out.push(`${where}“${what}” changed, but the page’s wording differs there`);
    else if (c.status === 'not-placed') out.push(`${where}new text “${what}” was not added to the page`);
  }
  for (const { slide, count } of addedSlides.values()) {
    out.push(`${capital(slideName(slide))} is new: its ${count} piece${count === 1 ? '' : 's'} of text ${count === 1 ? 'was' : 'were'} not added to the page`);
  }
  return out;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
