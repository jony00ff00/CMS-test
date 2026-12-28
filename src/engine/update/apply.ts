// Apply the differences between two versions of a document to a page made from the first one by hand.
import type { Element, ElementContent, Nodes, Root, Text } from 'hast';
import { buildTextIndex, locate, nodeAtPath, type TextIndex } from '../document';
import { resolveAnchor } from '../anchors';
import { elementMatch, enclosingBlock, indexDocument, rangeOf, type DocIndex } from '../doc-index';
import type { InsertionPoint } from '../insert';
import type { CmsDocument, Selection } from '../types';
import { clearOtherText, copyElement, fillText, hasKeptContent, insertNextTo, NEVER_REMOVE, ownBlock, slideContainer } from './add';
import { diffVersions, type Change, type VersionDiff } from './diff';
import { applyCodeEdits, codeEdit, codeStrings, locateInCode, type CodeEdit, type CodeLocation, type CodeString } from './code-text';
import { locateRelative } from './relative';
import { locateUnits, pageOffset, pageText, type Location, type PageText } from './locate';
import { normalizeText, normalizedOffset } from './normalize';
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
  /** Found in the page's code: a string in one of its scripts, which writes the text when the page runs. */
  inCode?: boolean;
  /** Why the text is thought to be where it is (a guess from its neighbours or a table, or picked by hand). */
  reason?: string;
}

/**
 * A place in the page picked for a piece of the original (by hand, or a suggestion accepted): the piece is changed
 * there, whatever the page's text is.
 */
export interface UpdatePinTarget {
  /** The original's text it stands for (its slide narrows it down). */
  original: { text: string; slide?: number };
  /** A range of the page's text index, or a string in the page's code (its text; `occurrence` among the same strings). */
  target: { kind: 'range'; start: number; end: number } | { kind: 'code'; text: string; occurrence?: number };
  /** Said in the report ("Picked by hand", "Suggested by Claude: …"). */
  label?: string;
  /** What the picked text becomes (the page's own words with the change made), in place of the new version's text. */
  replacement?: string;
}

export interface UpdateDecision {
  /** skip: leave the page alone; apply: change it even at low confidence; place: add new text at `point`. */
  action: 'skip' | 'apply' | 'place';
  /** For `place`: where the new text goes (picked in the preview, next to a block of the page). */
  point?: InsertionPoint;
}

export interface UpdateOptions {
  /** Compare speaker notes too (default false). */
  includeNotes?: boolean;
  /** Lowest confidence a place is changed at without asking (default 0.8). */
  minConfidence?: number;
  /** remove (default): text removed from the deck goes from the page; report: only list it. */
  removed?: 'remove' | 'report';
  decisions?: Record<string, UpdateDecision>;
  /**
   * Only these parts of the page (text index ranges, e.g. what a Selector picked) are changed; the rest of the page stays
   * as it is. Changes whose text is found only outside them are reported as outside the selection, not as problems.
   */
  scope?: { start: number; end: number }[];
  /** Places picked for pieces of the original: they win over where the text was found (or not found). */
  pins?: UpdatePinTarget[];
}

export interface UpdateResult {
  document: CmsDocument;
  changes: UpdateChange[];
  /** The original's units found in the page, as a selection of the page (for the "Recognised" view). */
  recognised: Selection;
  /** The new text the page got (changed and added), as a selection of the result (for the "Changes" view). */
  changed: Selection;
  /** How many of the original's units were found in the page (as text, or in its scripts' strings). */
  found: number;
  /** Of those, how many only in its scripts' strings. */
  foundInCode: number;
  /** Where each of the original's units was found (by unit index): a range of the page's text, or a string of its code. */
  places: ({ start: number; end: number; how: Location['how'] } | { code: string } | undefined)[];
  units: number;
  unchanged: number;
  warnings: string[];
  problems: string[];
}

export const DEFAULT_MIN_CONFIDENCE = 0.8;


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
  const warnings = [...diff.warnings];
  // The scripts' strings, read once (for picked places in the code and for text not found).
  let pieces: CodeString[] | undefined;
  const scriptStrings = () => (pieces ??= codeStrings(copy, tree));
  const codePins = new Map<Unit, CodeLocation>();
  const replacements = new Map<Unit, string>();
  const pinned = new Set<number>();
  for (const pin of options.pins ?? []) {
    const want = normalizeText(pin.original.text).text;
    const k = a.units.findIndex((u, i) => !pinned.has(i) && u.norm.text === want && (pin.original.slide === undefined || u.slide?.number === pin.original.slide));
    const label = pin.label ?? 'Picked by hand';
    if (k < 0) {
      warnings.push(`“${shorten(pin.original.text, 40)}” (${label.toLowerCase()}) is not in the original version`);
      continue;
    }
    if (pin.target.kind === 'range') {
      const { start, end } = pin.target;
      if (!(start >= 0 && end > start && end <= text.raw.length)) {
        warnings.push(`The place picked for “${shorten(pin.original.text, 40)}” is outside the page`);
        continue;
      }
      // Whatever else was thought to be there is not.
      located.forEach((l, i) => {
        if (l && l.start < end && start < l.end) located[i] = undefined;
      });
      located[k] = { unit: a.units[k], start, end, normStart: normalizedOffset(text.norm, start), normEnd: normalizedOffset(text.norm, end), how: 'picked', confidence: 1, reason: label };
    } else {
      const want = normalizeText(pin.target.text).text;
      const piece = scriptStrings().filter((p) => normalizeText(p.text).text === want)[pin.target.occurrence ?? 0];
      if (!piece) {
        warnings.push(`The string picked in the page’s code for “${shorten(pin.original.text, 40)}” is gone`);
        continue;
      }
      located[k] = undefined;
      codePins.set(a.units[k], { unit: a.units[k], piece, start: 0, end: piece.text.length, confidence: 1, reason: label });
    }
    pinned.add(k);
    if (pin.replacement !== undefined) replacements.set(a.units[k], pin.replacement);
  }
  const where = new Map<Unit, Location>();
  // Found, but outside the part of the page to change: left alone.
  const outside = new Set<Unit>();
  const inScope = (l: Location) => !options.scope || options.scope.some((r) => l.start >= r.start && l.end <= r.end);
  located.forEach((l, k) => {
    if (!l) return;
    if (inScope(l) || l.how === 'picked') where.set(a.units[k], l);
    else {
      outside.add(a.units[k]);
      located[k] = undefined;
    }
  });
  const OUTSIDE = 'Outside the selected part of the page: left as it is';
  // Text the page's scripts write when it runs is not in its text: look for the rest in their strings (not when only a
  // selected part of the page is changed: scripts are outside any selection).
  const inCode = options.scope ? new Map<Unit, CodeLocation>() : locateInCode(scriptStrings(), a.units.filter((u, k) => !located[k] && !codePins.has(u)));
  for (const [u, l] of codePins) inCode.set(u, l);
  const codeEdits: CodeEdit[] = [];
  const CODE = 'in the page’s code (a script writes it)';

  const edits: TextEdit[] = [];
  const fills: { el: Element; text: string }[] = [];
  const removeBlocks: Element[] = [];
  const added: { change: Extract<Change, { kind: 'added' }>; report: UpdateChange }[] = [];
  const removedUnits = new Set<Unit>();
  const changes: UpdateChange[] = [];
  const ix = indexDocument(copy);
  // Still not found: where it sits next to text that was found (between two neighbours, the same cell of a table).
  if (!options.scope) {
    const guesses = locateRelative({ ix, text }, a.ix, a.units, located, new Set(inCode.keys()));
    for (const [k, l] of guesses) {
      located[k] = l;
      where.set(a.units[k], l);
    }
  }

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
      // Next to text outside the selected part: it belongs there, so it is left out too.
      const near = [change.after, change.before].filter((u): u is Unit => !!u);
      if (near.length && near.every((u) => outside.has(u))) {
        changes.push({ ...base, status: 'not-in-page', message: OUTSIDE });
        continue;
      }
      // Placed below, once every removal is known (a new bullet never goes next to one that is going).
      changes.push({ ...base, status: 'not-placed', message: 'New text: not added to the page' });
      added.push({ change, report: changes[changes.length - 1] });
      continue;
    }
    const loc = where.get(change.old);
    if (!loc && outside.has(change.old)) {
      changes.push({ ...base, status: 'not-in-page', message: OUTSIDE });
      continue;
    }
    const code = loc ? undefined : inCode.get(change.old);
    if (code) {
      const found = { confidence: round(code.confidence), how: code.reason ? ('picked' as const) : ('exact' as const), inCode: true, ...(code.reason && { reason: code.reason }) };
      if (code.confidence < minConfidence && decision !== 'apply') {
        changes.push({ ...base, ...found, status: 'low-confidence', message: `Found only ${code.ambiguous ? 'in several places ' : 'roughly '}${CODE}: not changed` });
      } else if (change.kind === 'removed') {
        if (options.removed === 'report') {
          changes.push({ ...base, ...found, status: 'skipped', message: 'Removed in the new version: left in the page (the node only reports removals)' });
        } else if (decision === 'apply') {
          codeEdits.push(codeEdit(code.piece, code.start, code.end, ''));
          changes.push({ ...base, ...found, status: 'applied', message: `Emptied ${CODE}` });
        } else {
          changes.push({ ...base, ...found, status: 'conflict', message: `Removed, but it is ${CODE}: take it out there by hand, or apply to leave the text empty` });
        }
      } else {
        codeEdits.push(codeEdit(code.piece, code.start, code.end, replacements.get(change.old) ?? change.new.text));
        changes.push({ ...base, ...found, status: 'applied', message: code.reason ? `Changed ${CODE}, at the string picked (${code.reason.toLowerCase()})` : `Changed ${CODE}` });
      }
      continue;
    }
    if (!loc) {
      if (change.kind === 'removed') changes.push({ ...base, status: 'not-in-page', message: 'Removed; the page does not have it' });
      else changes.push({ ...base, status: 'not-found', message: 'Not found in the page' });
      continue;
    }
    const found = { confidence: round(loc.confidence), how: loc.how, ...(loc.reason && { reason: loc.reason }) };
    const sure = `${Math.round(loc.confidence * 100)}% sure`;
    if (loc.confidence < minConfidence && decision !== 'apply') {
      const message = loc.reason ? `Probably here: ${lowerFirst(loc.reason)} (${sure}): not changed` : `Found only roughly (${sure}): not changed`;
      changes.push({ ...base, ...found, status: 'low-confidence', message });
      continue;
    }
    if (change.kind === 'removed') {
      if (options.removed === 'report') {
        changes.push({ ...base, ...found, status: 'skipped', message: 'Removed in the new version: left in the page (the node only reports removals)' });
        continue;
      }
      removedUnits.add(change.old);
      const block = slideBlocks.get(change) ?? removableBlock(ix, text, loc);
      if (block) removeBlocks.push(block);
      else edits.push(removalEdit(text.raw, loc));
      changes.push({ ...base, ...found, status: 'applied', message: slideBlocks.has(change) ? `Removed with its slide (its ${block!.tagName})` : block ? `Removed (its ${block.tagName})` : 'Removed' });
      continue;
    }
    // Found by where it is (or picked), with other words: the page's text there becomes the new text.
    const byPlace = loc.how === 'position' || loc.how === 'table' || loc.how === 'picked';
    const replacement = replacements.get(change.old);
    if (byPlace && (replacement !== undefined || normalizeText(text.raw.slice(loc.start, loc.end)).text !== change.old.norm.text)) {
      const value = replacement ?? change.new.text;
      // A whole block: its text becomes the new text (formatting of its first words kept, emptied inline elements go).
      const block = wholeBlock(ix, text, loc);
      if (block) fills.push({ el: block, text: value });
      else edits.push({ start: loc.start, end: loc.end, text: value, bias: 'forward' });
      const message = loc.how === 'picked' ? `Replaced the text picked (${lowerFirst(loc.reason ?? 'by hand')}) with the new version` : `Replaced with the new version (${lowerFirst(loc.reason ?? '')})`;
      changes.push({ ...base, ...found, status: 'applied', message });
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
    const how =
      loc.how === 'exact' ? 'Changed' : loc.how === 'moved' ? 'Changed (found elsewhere in the page)' : loc.reason ? `Changed (${lowerFirst(loc.reason)})` : `Changed (found ${sure})`;
    changes.push({ ...base, ...found, status: 'applied', message: how });
  }

  // New text right after (or, first in its group, before) text the page's scripts write belongs in the script too: it is
  // not copied into the page's own text, unless a place was picked for it.
  const toPlace = added.filter(({ change, report }) => {
    const near = change.after ?? change.before;
    if (!near || !inCode.has(near) || decisions[change.key]?.action === 'place') return true;
    report.message = `New text next to text ${CODE}: add it there by hand`;
    return false;
  });
  // New text: where it goes is worked out on the page as it was (paths and offsets), then added last.
  let insertions = planAdditions({ ix, text, diff, units: a.units, where, removedUnits, minConfidence, decisions, added: toPlace });
  // Only a part of the page is changed: new text goes only inside it (next to the selected element itself is outside).
  if (options.scope) {
    const scope = options.scope;
    const paths = elementPaths(tree);
    insertions = insertions.filter((ins) => {
      const path = paths.get(ins.target);
      const r = path && rangeOf(ix, elementMatch(path));
      const inside = !!r && scope.some((s) => s.start <= r.start && r.end <= s.end && !(s.start === r.start && s.end === r.end));
      if (!inside) for (const { report } of ins.reports) Object.assign(report, { status: 'not-in-page', message: OUTSIDE });
      return inside;
    });
  }
  // Text first (by offsets), then new elements (next to elements, maybe one that goes: new text in its place), then removals.
  applyTextEdits(index, edits, warnings);
  for (const f of fills) {
    fillText(f.el, f.text);
    // Space that stood between the old words and an inline element now gone.
    const last = f.el.children[f.el.children.length - 1];
    if (last?.type === 'text') last.value = last.value.trimEnd();
  }
  for (const ins of insertions) {
    if (insertNextTo(tree, ins.target, ins.side, ins.nodes)) {
      for (const { report, message } of ins.reports) Object.assign(report, { status: 'applied', message });
    }
  }
  removeElements(tree, removeBlocks);
  if (codeEdits.length) {
    const assets = applyCodeEdits(copy, codeEdits);
    if (codeEdits.some((e) => e.owner.kind === 'asset')) copy.meta = { ...copy.meta, snippetAssets: assets };
  }

  // Guesses from neighbours alone are not recognised text.
  const found = located.filter((l) => l && l.how !== 'position').length + inCode.size;
  if (options.scope && !found) {
    warnings.push('None of the original’s text was found in the selected part of the page');
  } else if (!options.scope && a.units.length >= 5 && found / a.units.length < 0.3) {
    warnings.push(`Only ${found} of the original’s ${a.units.length} pieces of text were found in the page: is it the page made from this document?`);
  }
  const recognised: Selection = {
    kind: 'selection',
    document: page,
    matches: located
      .filter((l): l is Location => !!l)
      .sort((x, y) => x.start - y.start)
      .map((l) => ({ match: { kind: 'text' as const, start: l.start, end: l.end }, text: text.raw.slice(l.start, l.end), status: l.how === 'fuzzy' || l.how === 'position' || l.how === 'table' ? 'fuzzy' : l.how === 'moved' ? 'moved' : 'exact', confidence: round(l.confidence) })),
    warnings: [],
  };
  // Where the new text ended up, for the preview.
  const newUnits = diff.changes
    .filter((c, i): c is Extract<Change, { kind: 'changed' | 'added' }> => c.kind !== 'removed' && changes[i].status === 'applied')
    .map((c) => c.new)
    .sort((x, y) => x.index - y.index);
  const after = pageText(buildTextIndex(tree).text);
  const changed: Selection = {
    kind: 'selection',
    document: copy,
    matches: locateUnits(after, newUnits)
      .filter((l): l is Location => !!l)
      .sort((x, y) => x.start - y.start)
      .map((l) => ({ match: { kind: 'text' as const, start: l.start, end: l.end }, text: after.raw.slice(l.start, l.end), status: 'exact' as const })),
    warnings: [],
  };
  return {
    document: copy,
    changes,
    recognised,
    changed,
    found,
    foundInCode: inCode.size,
    places: a.units.map((u, k) => {
      const l = located[k];
      if (l) return { start: l.start, end: l.end, how: l.how };
      const c = inCode.get(u);
      return c ? { code: c.piece.text } : undefined;
    }),
    units: a.units.length,
    unchanged: diff.unchanged,
    warnings,
    problems: problemsOf(changes),
  };
}

/** Every element of a tree with its path (child indexes from the root). */
function elementPaths(root: Root): Map<Element, number[]> {
  const out = new Map<Element, number[]>();
  const walk = (node: Root | Element, path: number[]) =>
    node.children.forEach((child, i) => {
      if (child.type !== 'element') return;
      const p = [...path, i];
      out.set(child, p);
      walk(child, p);
    });
  walk(root, []);
  return out;
}

/** The block element whose text is exactly the range (trimmed), if there is one. */
function wholeBlock(ix: DocIndex, text: PageText, loc: Location): Element | undefined {
  const block = enclosingBlock(ix, loc.start);
  const el = block && nodeAtPath(ix.doc.tree, [...block.parent, block.start]);
  if (!block || el?.type !== 'element') return undefined;
  const r = rangeOf(ix, block);
  if (!r) return undefined;
  const t = text.raw.slice(r.start, r.end);
  const lead = t.length - t.trimStart().length;
  const trail = t.length - t.trimEnd().length;
  return r.start + lead === loc.start && r.end - trail === loc.end ? el : undefined;
}

/** The page's whole line (block) around a range. */
function lineAround(raw: string, start: number, end: number): string {
  const from = raw.lastIndexOf('\n', start - 1) + 1;
  const to = raw.indexOf('\n', end);
  return raw.slice(from, to < 0 ? raw.length : to);
}

const round = (n: number) => Math.round(n * 100) / 100;
const lowerFirst = (s: string) => (s ? s[0].toLowerCase() + s.slice(1) : s);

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

interface Insertion {
  target: Element;
  side: 'before' | 'after';
  nodes: ElementContent[];
  reports: { report: UpdateChange; message: string }[];
}

/**
 * Where each piece of new text goes, and the element it becomes: a picked place; a copy of the page's element for the
 * nearest piece of the same kind on its slide; for a new slide, a copy of a neighbouring slide's element.
 */
function planAdditions(ctx: {
  ix: DocIndex;
  text: PageText;
  diff: VersionDiff;
  units: Unit[];
  where: Map<Unit, Location>;
  removedUnits: Set<Unit>;
  minConfidence: number;
  decisions: Record<string, UpdateDecision>;
  added: { change: Extract<Change, { kind: 'added' }>; report: UpdateChange }[];
}): Insertion[] {
  const { ix, text, units, where, removedUnits, minConfidence, decisions } = ctx;
  const out: Insertion[] = [];
  const group = (target: Element, side: 'before' | 'after') => {
    let g = out.find((x) => x.target === target && x.side === side);
    if (!g) out.push((g = { target, side, nodes: [], reports: [] }));
    return g;
  };
  const kept = (u: Unit) => {
    const l = where.get(u);
    return l && l.confidence >= minConfidence && !removedUnits.has(u) ? l : undefined;
  };
  // Next to a piece that goes is fine too: the new text then takes its place.
  const usable = (u: Unit) => {
    const l = where.get(u);
    return l && l.confidence >= minConfidence ? l : undefined;
  };
  const sameSlide = (u: Unit, n: number | undefined) => u.slide?.number === n;
  const quote = (u: Unit) => `“${shorten(u.text, 30)}”`;

  const newSlides = new Map<number, typeof ctx.added>();
  for (const item of ctx.added) {
    const { change, report } = item;
    const unit = change.new;
    const decision = decisions[change.key];
    // A place picked by hand: a copy of the block there.
    if (decision?.action === 'place' && decision.point) {
      const r = resolveAnchor(ix, decision.point.anchor);
      // A point inside text (at the cursor) means after the block it is in.
      const block = r.match?.kind === 'text' ? enclosingBlock(ix, r.match.end > r.match.start ? r.match.end - 1 : r.match.start) : r.match;
      const el = block ? nodeAtPath(ix.doc.tree, [...block.parent, block.start]) : undefined;
      if (el?.type === 'element' && r.status !== 'failed') {
        const node = copyElement(el);
        fillText(node, unit.text);
        const side = r.match?.kind === 'nodes' && (decision.point.place === 'before' || decision.point.place === 'start') ? 'before' : 'after';
        const g = group(el, side);
        g.nodes.push(node);
        g.reports.push({ report, message: `Added where you picked (${side} a ${el.tagName})` });
      } else report.message = 'The place you picked is gone: pick it again';
      continue;
    }
    if (change.slideAdded && unit.slide) {
      const list = newSlides.get(unit.slide.number) ?? [];
      list.push(item);
      newSlides.set(unit.slide.number, list);
      continue;
    }
    // Next to the nearest piece of the same kind on the slide: the one before it, else the one after it.
    const slideNo = (change.after ?? change.before)?.slide?.number;
    const like = (u: Unit) => u.tag === unit.tag && u.part === unit.part;
    const from = change.after ? change.after.index : change.before ? change.before.index - 1 : -1;
    let anchor: { unit: Unit; side: 'before' | 'after' } | undefined;
    for (let i = from; i >= 0 && sameSlide(units[i], slideNo); i--) {
      if (usable(units[i])) {
        if (like(units[i])) anchor = { unit: units[i], side: 'after' };
        break;
      }
    }
    if (!anchor) {
      for (let i = from + 1; i < units.length && sameSlide(units[i], slideNo); i++) {
        if (usable(units[i])) {
          if (like(units[i])) anchor = { unit: units[i], side: 'before' };
          break;
        }
      }
    }
    if (!anchor) {
      // The nearest piece of the same kind on the slide (or close by, in a document without slides).
      let best: { unit: Unit; d: number } | undefined;
      for (const u of units) {
        if (!sameSlide(u, slideNo) || !like(u) || !kept(u)) continue;
        const d = Math.abs(u.index - from - 0.5);
        if (slideNo === undefined && d > 3) continue;
        if (!best || d < best.d) best = { unit: u, d };
      }
      if (best) anchor = { unit: best.unit, side: best.unit.index <= from ? 'after' : 'before' };
    }
    const path = anchor && ownBlock(ix, text, usable(anchor.unit)!, true);
    const el = path && nodeAtPath(ix.doc.tree, path);
    if (!anchor || el?.type !== 'element') {
      report.message = anchor
        ? `New text: the page has no element of its own for ${quote(anchor.unit)} to copy`
        : 'New text: no piece of the same kind was found next to it in the page';
      continue;
    }
    const node = copyElement(el);
    fillText(node, unit.text);
    const g = group(el, anchor.side);
    // Several new pieces before the same element keep their order; after it, each goes after the last one.
    g.nodes.push(node);
    const replaces = removedUnits.has(anchor.unit);
    g.reports.push({ report, message: `Added (a copy of the page’s ${el.tagName} ${replaces ? 'in place of' : anchor.side} ${quote(anchor.unit)})` });
  }

  // New slides: a copy of a neighbouring slide's element, its pieces filled in order by kind.
  if (newSlides.size) {
    const bySlide = new Map<number, Location[]>();
    for (const u of units) {
      const l = where.get(u);
      if (l && u.slide) bySlide.set(u.slide.number, [...(bySlide.get(u.slide.number) ?? []), l]);
    }
    const allLocs = [...where.values()];
    const containers = new Map<number, number[] | undefined>();
    const containerOf = (n: number) => {
      if (!containers.has(n)) {
        const locs = bySlide.get(n) ?? [];
        containers.set(n, slideContainer(ix, text, locs, allLocs.filter((l) => !locs.includes(l))));
      }
      return containers.get(n);
    };
    const pairs = ctx.diff.slides.filter((p) => p.new).sort((x, y) => x.new!.number - y.new!.number);
    for (const [number, items] of newSlides) {
      const at = pairs.findIndex((p) => p.new!.number === number);
      let template: { old: number; side: 'before' | 'after' } | undefined;
      for (let i = at - 1; i >= 0 && !template; i--) if (pairs[i].old && containerOf(pairs[i].old!.number)) template = { old: pairs[i].old!.number, side: 'after' };
      for (let i = at + 1; i < pairs.length && !template; i++) if (pairs[i].old && containerOf(pairs[i].old!.number)) template = { old: pairs[i].old!.number, side: 'before' };
      const made = template && copySlide(ix, text, containerOf(template.old)!, units.filter((u) => u.slide?.number === template!.old && kept(u)), where, items.map((x) => x.change.new));
      if (!template || !made) {
        for (const { report } of items) report.message = 'New slide: no neighbouring slide was found in the page to copy';
        continue;
      }
      const g = group(made.target, template.side);
      g.nodes.push(made.node);
      for (const { change, report } of items) {
        if (made.filled.has(change.new)) g.reports.push({ report, message: `Added with its slide (a copy of slide ${template.old}’s ${made.target.tagName})` });
        else report.message = 'New slide: the copied slide had no element for this kind of text';
      }
    }
  }
  return out;
}

/** A copy of a slide's element in the page, its pieces' elements refilled with a new slide's text. */
function copySlide(ix: DocIndex, text: PageText, container: number[], templateUnits: Unit[], where: Map<Unit, Location>, fresh: Unit[]) {
  const target = nodeAtPath(ix.doc.tree, container);
  if (target?.type !== 'element') return undefined;
  const node = copyElement(target);
  const at = (path: number[]) => {
    let n: Element | undefined = node;
    for (const i of path) n = n?.children[i]?.type === 'element' ? (n.children[i] as Element) : undefined;
    return n;
  };
  // The copy's element for each piece of the template slide (found before anything in the copy changes).
  const slots: { unit: Unit; el: Element; used: boolean }[] = [];
  for (const u of templateUnits) {
    const p = ownBlock(ix, text, where.get(u)!, true);
    if (!p || p.length <= container.length || !container.every((v, i) => p[i] === v)) continue;
    const el = at(p.slice(container.length));
    if (el && !slots.some((s) => s.el === el)) slots.push({ unit: u, el, used: false });
  }
  if (!slots.length) return undefined;
  const filled = new Map<Unit, Element>();
  const lastOfKind = new Map<string, Element>();
  for (const u of fresh) {
    const kind = `${u.part}:${u.tag}`;
    const slot = slots.find((s) => !s.used && `${s.unit.part}:${s.unit.tag}` === kind) ?? slots.find((s) => !s.used && s.unit.part === u.part && u.part !== 'title');
    if (slot) {
      slot.used = true;
      fillText(slot.el, u.text);
      filled.set(u, slot.el);
      lastOfKind.set(kind, slot.el);
      continue;
    }
    // More pieces of a kind than the template slide had: a copy of the last one.
    const last = lastOfKind.get(kind);
    if (!last) continue;
    const extra = copyElement(last);
    fillText(extra, u.text);
    insertNextTo({ type: 'root', children: [node] }, last, 'after', [extra]);
    filled.set(u, extra);
    lastOfKind.set(kind, extra);
  }
  const keep = new Set(filled.values());
  for (const s of slots) if (!s.used) s.el.children = [];
  clearOtherText(node, keep);
  return filled.size ? { node, target, filled: new Set(filled.keys()) } : undefined;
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
function removableBlock(ix: DocIndex, text: PageText, loc: Location): Element | undefined {
  const path = ownBlock(ix, text, loc);
  const el = path && nodeAtPath(ix.doc.tree, path);
  return el?.type === 'element' ? el : undefined;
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
