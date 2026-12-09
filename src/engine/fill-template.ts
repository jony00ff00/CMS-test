// Filling a template (e.g. a page's code) with content (e.g. a Word file), slot by slot.
//
// Each row names a slot in the template (CSS) and where its content comes from in the content document (any
// Selector mode). A repeat row clones a template element once per item of the content (e.g. one step card per
// "Step" heading section), and fills each clone from its own item with the rows inside it. So the template follows
// the content: a writer who adds a step gets another card. Item i fills template element i when there is one (so
// each keeps its own attributes); extra items copy the last one; template elements without an item are removed.
//
// A row can also take its slots, or its content, from a Selector connected to the node's Selections input (named
// by its node id): the slots are that Selector's matches in the template, the content its matches wherever they are.
import type { ElementContent, Nodes, Root } from 'hast';
import { documentFromSelection } from './convert';
import { indexDocument, rangeOf } from './doc-index';
import { hashValue } from './hash';
import { replaceSelection } from './insert';
import { runSelector, type SelectorConfig } from './selectors';
import { applySnippet } from './snippets';
import type { CmsDocument, Selection, SelectionMatch, Snippet } from './types';

export interface FillSlotRow {
  id: string;
  /** CSS for the slot(s) in the template (inside the repeated element, for rows of a repeat). */
  slot: string;
  /** Instead of `slot`: the matches of this connected Selector (node id) in the template are the slots. */
  slotInput?: string;
  /** Where the content comes from (in the content document, or in the item for rows of a repeat). */
  from: SelectorConfig;
  /**
   * Instead of `from`: this connected Selector's (node id) matches are the content, from whichever document it
   * selected in. In a repeat, only its matches inside the item (when it selected in the items' document).
   */
  fromInput?: string;
  /** "inside" (default): the slot keeps its tag and attributes, its content is replaced. "element": the slot itself is. */
  target?: 'inside' | 'element';
  /** The page is wrong without it: a missing slot or no content is a problem, not just a warning. */
  required?: boolean;
}

export interface FillRepeatRow {
  id: string;
  /** CSS for the template element to repeat (e.g. ".step"). */
  repeat: string;
  /** Instead of `repeat`: the matches of this connected Selector (node id) in the template are the elements to repeat. */
  repeatInput?: string;
  /** What makes one item in the content (each match is an item, e.g. each "Step" heading section). */
  items: SelectorConfig;
  /** Instead of `items`: each match of this connected Selector (node id) is an item. */
  itemsInput?: string;
  /** How each clone is filled from its item. */
  rows: FillRow[];
  /** Expected number of items (inclusive): fewer or more is a problem. */
  min?: number;
  max?: number;
}

export type FillRow = FillSlotRow | FillRepeatRow;

export const isRepeatRow = (row: FillRow): row is FillRepeatRow => 'repeat' in row;

export interface FillTemplateOptions {
  rows: FillRow[];
  /** Add the content document's own CSS to the page (default false: the template has its own look). */
  styles?: boolean;
}

/** What happened to one row (for the inspector), with the rows of a repeat for its first item. */
/** What the node got besides its documents: the Selections input, by the id of the node behind each. */
export interface FillInputs {
  selections?: Record<string, Selection>;
  /** How to name a connected node in messages (default: its id). */
  nameOf?: (nodeId: string) => string;
}

export interface FillReport {
  id: string;
  /** How many slots (or template elements, for a repeat) were found. */
  slots: number;
  /** How many content matches (or items, for a repeat) were found. */
  matches: number;
  filled: number;
  problem?: string;
  warning?: string;
  rows?: FillReport[];
}

export interface FillResult {
  document: CmsDocument;
  warnings: string[];
  /** Things that make the page wrong (required rows, item counts): see FillSlotRow.required. */
  problems: string[];
  report: FillReport[];
}

/** Rows that take their slots, content or items from a connected Selector name it like this in messages. */
const inputName = (ctx: RowContext, id: string) => `the selection from “${ctx.nameOf(id)}”`;

const describeRow = (row: FillRow, ctx: RowContext) =>
  isRepeatRow(row)
    ? `Repeat ${row.repeatInput ? inputName(ctx, row.repeatInput) : `“${row.repeat}”`}`
    : `Slot ${row.slotInput ? inputName(ctx, row.slotInput) : `“${row.slot}”`}`;

/** Every connected Selector a row (or a row inside a repeat) uses. */
export function fillInputsUsed(rows: FillRow[]): string[] {
  const ids = new Set<string>();
  const walk = (rs: FillRow[]) => {
    for (const r of rs) {
      if (isRepeatRow(r)) {
        if (r.repeatInput) ids.add(r.repeatInput);
        if (r.itemsInput) ids.add(r.itemsInput);
        walk(r.rows);
      } else {
        if (r.slotInput) ids.add(r.slotInput);
        if (r.fromInput) ids.add(r.fromInput);
      }
    }
  };
  walk(rows);
  return [...ids];
}

/** Does any row read the Content input (a row whose content or items do not come from a connected Selector)? */
export function fillUsesContent(rows: FillRow[]): boolean {
  return rows.some((r) => (isRepeatRow(r) ? !r.itemsInput || fillUsesContent(r.rows) : !r.fromInput));
}

interface RowContext {
  selections: Record<string, Selection>;
  nameOf: (id: string) => string;
  /** Class marking each template-side selection's matches in the template (see `markSlots`). */
  marks: Map<string, string>;
  /** Why a template-side selection could not be used (not connected, or of another document). */
  unusable: Map<string, string>;
  /** Inside a repeat: the item's place in its document, to keep only a content selection's matches within it. */
  within?: { document: CmsDocument; start: number; end: number };
}

const MARK_PREFIX = 'cms-fill-';

export async function fillTemplate(template: CmsDocument, content: CmsDocument, options: FillTemplateOptions, inputs: FillInputs = {}): Promise<FillResult> {
  const selections = inputs.selections ?? {};
  const ctx: RowContext = { selections, nameOf: inputs.nameOf ?? ((id) => id), marks: new Map(), unusable: new Map() };
  const marked = await markSlots(template, options.rows, ctx);
  const r = await fillRows(marked, content, options, ctx);
  return { ...r, document: ctx.marks.size ? unmark(r.document) : r.document };
}

async function fillRows(template: CmsDocument, content: CmsDocument, options: FillTemplateOptions, ctx: RowContext): Promise<FillResult> {
  const warnings: string[] = [];
  const problems: string[] = [];
  const report: FillReport[] = [];
  let doc = template;
  for (const row of options.rows) {
    const r = isRepeatRow(row) ? await fillRepeat(doc, content, row, options, ctx) : await fillSlot(doc, content, row, options, ctx);
    doc = r.document;
    report.push(r.report);
    warnings.push(...r.warnings.filter((w) => !warnings.includes(w)));
    problems.push(...r.problems);
  }
  return { document: doc, warnings, problems, report };
}

/** The same document (the same object, or an equal tree: e.g. a Selector after another copy of the source). */
function sameDocument(a: CmsDocument, b: CmsDocument): boolean {
  return a === b || a.tree === b.tree || hashValue(a.tree) === hashValue(b.tree);
}

/**
 * Marks the matches of every Selector the rows use for slots (or elements to repeat) with a class of its own, in
 * one pass (so the matches of one cannot move those of another), so the rows can find them by CSS while the
 * template changes, and inside the copies of a repeat. The marks go again at the end (`unmark`).
 */
async function markSlots(template: CmsDocument, rows: FillRow[], ctx: RowContext): Promise<CmsDocument> {
  const ids = new Set<string>();
  const walk = (rs: FillRow[]) => {
    for (const r of rs) {
      if (isRepeatRow(r)) {
        if (r.repeatInput) ids.add(r.repeatInput);
        walk(r.rows);
      } else if (r.slotInput) ids.add(r.slotInput);
    }
  };
  walk(rows);
  const matches: SelectionMatch[] = [];
  const classes: string[] = [];
  for (const id of ids) {
    const sel = ctx.selections[id];
    if (!sel) {
      ctx.unusable.set(id, `${inputName(ctx, id)} is not connected to Selections`);
      continue;
    }
    if (!sameDocument(sel.document, template)) {
      ctx.unusable.set(id, `${inputName(ctx, id)} is of another document, not the template`);
      continue;
    }
    const cls = `${MARK_PREFIX}${ctx.marks.size + 1}`;
    ctx.marks.set(id, cls);
    for (const m of sel.matches) {
      matches.push(m);
      classes.push(cls);
    }
  }
  if (!matches.length) return template;
  const mark: Snippet = { kind: 'snippet', id: 'cms-fill-mark', name: 'Mark slots', version: 1, mode: 'attributes', template: 'class="{{match.cls}}"', params: [] };
  const r = await applySnippet({ kind: 'selection', document: template, matches, warnings: [] }, mark, { matchData: (i) => ({ cls: classes[i] }) });
  return r.document;
}

/** Takes the slot marks out again; a <span> that only held a mark (a selected piece of text) goes, its text stays. */
function unmark(doc: CmsDocument): CmsDocument {
  const tree = structuredClone(doc.tree);
  const walk = (children: Nodes[]): Nodes[] =>
    children.flatMap((n): Nodes[] => {
      if (n.type !== 'element') return [n];
      const el = n;
      el.children = walk(el.children) as ElementContent[];
      const cls = el.properties?.className;
      if (!Array.isArray(cls) || !cls.some((c) => String(c).startsWith(MARK_PREFIX))) return [n];
      const rest = cls.filter((c) => !String(c).startsWith(MARK_PREFIX));
      if (rest.length) el.properties.className = rest;
      else delete el.properties.className;
      return el.tagName === 'span' && !Object.keys(el.properties).length ? el.children : [n];
    });
  tree.children = walk(tree.children) as Root['children'];
  return { ...doc, tree };
}

/** A connected Selector's matches as content: inside a repeat, only those within the item (when it selected in the items' document). */
function contentSelection(id: string, ctx: RowContext): Selection | string {
  const sel = ctx.selections[id];
  if (!sel) return `${inputName(ctx, id)} is not connected to Selections`;
  const w = ctx.within;
  if (!w || !sameDocument(sel.document, w.document)) return sel;
  const ix = indexDocument(sel.document);
  return {
    ...sel,
    matches: sel.matches.filter((m) => {
      const r = rangeOf(ix, m.match);
      return !!r && r.start >= w.start && r.end <= w.end;
    }),
  };
}

interface RowResult {
  document: CmsDocument;
  warnings: string[];
  problems: string[];
  report: FillReport;
}

async function fillSlot(doc: CmsDocument, content: CmsDocument, row: FillSlotRow, options: FillTemplateOptions, ctx: RowContext): Promise<RowResult> {
  const name = describeRow(row, ctx);
  const result = (report: Omit<FillReport, 'id'>, document = doc, warnings: string[] = []): RowResult => {
    const msg = report.problem ?? report.warning;
    const isProblem = !!report.problem;
    return {
      document,
      warnings: [...warnings, ...(!isProblem && msg ? [`${name}: ${msg}`] : [])],
      problems: isProblem ? [`${name}: ${report.problem}`] : [],
      report: { id: row.id, ...report },
    };
  };
  const missing = (what: string) => (row.required ? { problem: what } : { warning: what });
  const slotCss = row.slotInput ? ctx.marks.get(row.slotInput) && `.${ctx.marks.get(row.slotInput)}` : row.slot.trim();
  if (row.slotInput && !slotCss) return result({ slots: 0, matches: 0, filled: 0, ...missing(ctx.unusable.get(row.slotInput) ?? 'no slots') });
  if (!slotCss) return result({ slots: 0, matches: 0, filled: 0, warning: 'no slot given' });
  const slots = runSelector(doc, { mode: 'css', selector: slotCss });
  const source = row.fromInput ? contentSelection(row.fromInput, ctx) : runSelector(content, row.from);
  if (typeof source === 'string') return result({ slots: slots.matches.length, matches: 0, filled: 0, ...missing(source) });
  if (!slots.matches.length) {
    const none = row.slotInput ? `${inputName(ctx, row.slotInput)} has no matches here` : 'no such slot in the template';
    return result({ slots: 0, matches: source.matches.length, filled: 0, ...missing(none) });
  }
  if (!source.matches.length) {
    return result({ slots: slots.matches.length, matches: 0, filled: 0, ...missing('nothing in the content matches, so the slot keeps the template’s text') });
  }
  // One slot takes everything; several slots take one match each, in order.
  const pairs = slots.matches.length > 1;
  const r = await replaceSelection(slots, source, { target: row.target ?? 'inside', pairs, styles: options.styles ?? false });
  const mismatch = pairs && slots.matches.length !== source.matches.length
    ? `${slots.matches.length} slots for ${source.matches.length} matches`
    : undefined;
  return result(
    { slots: slots.matches.length, matches: source.matches.length, filled: r.replaced, ...(mismatch && (row.required ? { problem: mismatch } : { warning: mismatch })) },
    r.document,
    r.warnings.filter((w) => !/^The content has \d+ part/.test(w)),
  );
}

async function fillRepeat(doc: CmsDocument, content: CmsDocument, row: FillRepeatRow, options: FillTemplateOptions, ctx: RowContext): Promise<RowResult> {
  const name = describeRow(row, ctx);
  const warnings: string[] = [];
  const problems: string[] = [];
  const out = (report: Omit<FillReport, 'id'>, document = doc): RowResult => ({ document, warnings, problems, report: { id: row.id, ...report } });
  const fail = (problem: string, matches = 0) => {
    problems.push(`${name}: ${problem}`);
    return out({ slots: 0, matches, filled: 0, problem });
  };
  const repeatCss = row.repeatInput ? ctx.marks.get(row.repeatInput) && `.${ctx.marks.get(row.repeatInput)}` : row.repeat.trim();
  if (row.repeatInput && !repeatCss) return fail(ctx.unusable.get(row.repeatInput) ?? 'nothing to repeat');
  const templates = repeatCss
    ? runSelector(doc, { mode: 'css', selector: repeatCss }).matches.flatMap((m) =>
        m.match.kind === 'nodes' && m.match.end - m.match.start === 1 ? [{ parent: m.match.parent, index: m.match.start }] : [],
      )
    : [];
  const items = row.itemsInput ? contentSelection(row.itemsInput, ctx) : runSelector(content, row.items);
  if (typeof items === 'string') return fail(items);
  const count = items.matches.length;
  if (!templates.length) return fail(row.repeatInput ? `${inputName(ctx, row.repeatInput)} has no elements here` : 'no such element in the template', count);
  const expected = expectation(count, row.min, row.max, 'item');
  if (expected) problems.push(`${name}: ${expected}`);
  if (!count) warnings.push(`${name}: nothing in the content matches, so the repeated elements are removed`);

  const tree = structuredClone(doc.tree);
  const elements = templates.map((t) => childAt(tree, t.parent)?.[t.index]).filter((n): n is ElementContent => !!n && n.type === 'element');
  let meta = doc.meta;
  let assets = doc.assets;
  const clones: ElementContent[] = [];
  let firstReport: FillReport[] | undefined;
  const itemsIx = count ? indexDocument(items.document) : undefined;
  for (let i = 0; i < count; i++) {
    const base = structuredClone(elements[Math.min(i, elements.length - 1)]);
    const item = await documentFromSelection({ ...items, matches: [items.matches[i]], warnings: [] });
    // The clone as a document of its own, filled from its item.
    const piece: CmsDocument = { ...doc, meta, assets, tree: { type: 'root', children: [base] } };
    const range = itemsIx && rangeOf(itemsIx, items.matches[i].match);
    const filled = await fillRows(piece, item.document, { ...options, rows: row.rows }, { ...ctx, within: range && { document: items.document, ...range } });
    clones.push(...(filled.document.tree.children as ElementContent[]));
    meta = { ...filled.document.meta };
    assets = filled.document.assets;
    for (const w of filled.warnings) {
      const msg = `${name}, item ${i + 1}: ${w}`;
      if (!warnings.includes(msg)) warnings.push(msg);
    }
    problems.push(...filled.problems.map((p) => `${name}, item ${i + 1}: ${p}`));
    firstReport ??= filled.report;
  }

  // The clones take the first template element's place; the other template elements go.
  const [first, ...rest] = templates;
  for (const t of [...rest].reverse()) childAt(tree, t.parent)?.splice(t.index, 1);
  childAt(tree, first.parent)?.splice(first.index, 1, ...clones);
  if (rest.some((t) => t.parent.join() !== first.parent.join())) {
    warnings.push(`${name}: the repeated elements were in different places; all items now follow the first one`);
  }
  const document: CmsDocument = { ...doc, tree, meta, assets };
  return out({ slots: templates.length, matches: count, filled: count, ...(expected && { problem: expected }), ...(firstReport && { rows: firstReport }) }, document);
}

/** A message when `count` is outside min..max. */
export function expectation(count: number, min: number | undefined, max: number | undefined, noun: string): string | undefined {
  const s = (n: number) => `${n} ${noun}${n === 1 ? '' : /(s|sh|ch|x)$/.test(noun) ? 'es' : 's'}`;
  if (min !== undefined && count < min) return `found ${s(count)}, expected at least ${min}`;
  if (max !== undefined && count > max) return `found ${s(count)}, expected at most ${max}`;
  return undefined;
}

/** The children array at a path (the root's for []). Paths come from the same tree's index. */
function childAt(tree: Root, path: number[]): Nodes[] | undefined {
  let node: Nodes = tree;
  for (const i of path) {
    if (!('children' in node)) return undefined;
    node = node.children[i];
  }
  return node && 'children' in node ? (node.children as Nodes[]) : undefined;
}

/**
 * Rows suggested by name: a template element whose class is a content class, or ends with "-<class>" (gs-kicker ←
 * kicker), or whose `data-slot` names a content class. Each content class once; slots already in `existing` are skipped.
 */
export function suggestFillRows(template: CmsDocument, content: CmsDocument, existing: FillRow[] = []): FillSlotRow[] {
  const contentClasses = classesIn(content.tree);
  const used = new Set(existing.flatMap((r) => (isRepeatRow(r) ? [] : [r.slot])));
  const out: FillSlotRow[] = [];
  const visit = (node: Nodes) => {
    if (node.type === 'element') {
      const own = classList(node.properties?.className);
      const slotName = node.properties?.dataSlot;
      for (const c of contentClasses) {
        const tplClass = own.find((k) => k === c || k.endsWith(`-${c}`));
        const slot = tplClass ? `.${tplClass}` : slotName === c ? `[data-slot="${c}"]` : undefined;
        if (!slot || used.has(slot) || out.some((r) => r.from.mode === 'css' && r.from.selector === `.${c}`)) continue;
        used.add(slot);
        out.push({ id: `row-${c}`, slot, from: { mode: 'css', selector: `.${c}` } });
      }
    }
    if ('children' in node) for (const c of node.children) visit(c as Nodes);
  };
  visit(template.tree);
  return out;
}

function classList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : typeof value === 'string' ? value.split(/\s+/).filter(Boolean) : [];
}

function classesIn(tree: Root): string[] {
  const out = new Set<string>();
  const visit = (node: Nodes) => {
    if (node.type === 'element') for (const c of classList(node.properties?.className)) out.add(c);
    if ('children' in node) for (const c of node.children) visit(c as Nodes);
  };
  visit(tree);
  return [...out];
}

/** A selection of everything in a document (for rows whose content is the whole item). */
export const everything: SelectorConfig = { mode: 'all', scope: 'document' };
