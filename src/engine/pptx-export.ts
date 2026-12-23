// Write a document brought in from a .pptx (as full slides) back into that deck.
//
// The importer marks every paragraph it brings in with `data-pptx` = "<slide>/<shape id>[/<row>,<cell>]/<paragraph>"
// ("<slide>/n<shape id>/…" for speaker notes; a title's lines are listed in one attribute, one key per line) and
// every picture, table, chart and SmartArt with `data-pptx-shape` = "<slide>/<shape id>". Writing back opens the
// original deck and, slide by slide, compares what the page holds now with what was brought in:
// - a paragraph whose text or formatting changed gets new runs (the old run's look is kept where it can be);
// - a paragraph that is gone is removed (a shape left without text is removed, a placeholder is emptied);
// - a paragraph with a key seen before (e.g. a list item copied by "Update from new version"), or new text without a
//   key, becomes a new paragraph after the last one written, copying that paragraph's settings (level, bullet);
// - a picture, table, chart or SmartArt that is gone is removed from its slide;
// - a slide that is gone is removed from the deck, a slide that appears twice is copied, and slides follow the
//   page's order. Slides that were not brought in (hidden, or outside the chosen range) stay as they are.
// Everything else in the deck (layouts, themes, positions, other shapes) stays exactly as it was.
import type { Element as HastElement, ElementContent, Root, RootContent } from 'hast';
import { copySlide, type CopyState } from './pptx-merge';
import { addNotesPage, ContentTypes, escapeXml, openPackage, type Package } from './pptx-package';
import { importPptx } from './pptx';
import { deckId } from './pptx-xml';
import type { CmsDocument, PptxSlideInfo } from './types';

const NS = {
  p: 'http://schemas.openxmlformats.org/presentationml/2006/main',
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  rels: 'http://schemas.openxmlformats.org/package/2006/relationships',
  ct: 'http://schemas.openxmlformats.org/package/2006/content-types',
};
const REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const SLIDE_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml';
export const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

export interface PptxExportResult {
  data: Uint8Array;
  warnings: string[];
  /** Paragraphs changed, added and removed; slides in the written deck, removed and copied. */
  changed: number;
  added: number;
  removed: number;
  slides: number;
  slidesRemoved: number;
  slidesCopied: number;
  /** Slides copied in from other decks. */
  slidesFromOtherDecks: number;
  /** Notes pages added for slides that had none. */
  notesAdded: number;
}

export interface PptxExportOptions {
  /** Other decks the page's slides may come from (`data-pptx-deck`), by content hash. */
  decks?: Record<string, { name: string; data: Uint8Array }>;
}

export { deckId };

/** Why a document cannot be written back as a .pptx (undefined: it can). */
export function pptxExportBlocker(doc: CmsDocument): string | undefined {
  const meta = doc.meta.pptx;
  if (!meta) return 'Only a document made from a PowerPoint file (.pptx) can be exported as .pptx';
  if (meta.mode && meta.mode !== 'slides') return 'Needs a deck brought in as full slides: choose “Full slides with layout” in its Document Source';
  if (!meta.source) return 'This deck was brought in by an older version of the app: choose its file again in the Document Source';
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Small XML helpers (xmldom; localName so prefixes do not matter)

type XmlElement = Element;
type XmlDocument = Document;

const kids = (el: XmlElement | null | undefined, name?: string): XmlElement[] => {
  const out: XmlElement[] = [];
  if (!el) return out;
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && (!name || (n as XmlElement).localName === name)) out.push(n as XmlElement);
  }
  return out;
};
const kid = (el: XmlElement | null | undefined, name: string) => kids(el, name)[0];
const attr = (el: XmlElement | null | undefined, name: string): string | undefined => (el?.hasAttribute(name) ? el.getAttribute(name)! : undefined);
const relId = (el: XmlElement | null | undefined, name = 'id'): string | undefined =>
  el?.hasAttributeNS(NS.r, name) ? el.getAttributeNS(NS.r, name)! : attr(el, `r:${name}`);
const path = (el: XmlElement | null | undefined, ...names: string[]) => names.reduce<XmlElement | undefined>((e, n) => kid(e, n), el ?? undefined);

function descendants(el: XmlElement | undefined, name: string): XmlElement[] {
  if (!el) return [];
  const out: XmlElement[] = [];
  const walk = (e: XmlElement) => {
    for (const c of kids(e)) {
      if (c.localName === name) out.push(c);
      walk(c);
    }
  };
  walk(el);
  return out;
}

function resolveTarget(fromPart: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = fromPart.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}
const relsPathOf = (part: string) => {
  const i = part.lastIndexOf('/');
  return `${part.slice(0, i)}/_rels/${part.slice(i + 1)}.rels`;
};

/** A new element in the same namespace and with the same prefix as `like`. */
const make = (doc: XmlDocument, like: XmlElement, name: string) => doc.createElementNS(like.namespaceURI ?? NS.a, like.prefix ? `${like.prefix}:${name}` : name);

// ---------------------------------------------------------------------------------------------
// The page side: what each key holds now

interface Flags {
  b?: boolean;
  i?: boolean;
  u?: boolean;
  s?: boolean;
  sup?: boolean;
  sub?: boolean;
  href?: string;
}
export type Segment = ({ text: string } & Flags) | { br: true };

const INLINE_FLAGS: Record<string, keyof Flags> = { strong: 'b', b: 'b', em: 'i', i: 'i', u: 'u', s: 's', del: 's', strike: 's', sup: 'sup', sub: 'sub' };
const BLOCK_CHILDREN = new Set(['ul', 'ol', 'p', 'div', 'table', 'figure', 'section', 'aside', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre']);
const TEXT_BLOCKS = new Set(['p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'dt', 'dd', 'figcaption']);

const sameFlags = (a: Flags, b: Flags) => !!a.b === !!b.b && !!a.i === !!b.i && !!a.u === !!b.u && !!a.s === !!b.s && !!a.sup === !!b.sup && !!a.sub === !!b.sub && (a.href ?? '') === (b.href ?? '');

/** Inline content as runs of text with their formatting; block children (a nested list) are left out. */
export function segmentsOf(nodes: ElementContent[]): Segment[] {
  const out: Segment[] = [];
  const walk = (n: ElementContent, flags: Flags) => {
    if (n.type === 'text') {
      if (n.value) out.push({ text: n.value, ...flags });
    } else if (n.type === 'element') {
      if (n.tagName === 'br') return void out.push({ br: true });
      if (BLOCK_CHILDREN.has(n.tagName)) return;
      const next = { ...flags };
      const flag = INLINE_FLAGS[n.tagName];
      if (flag) (next as Record<string, boolean>)[flag] = true;
      if (n.tagName === 'a' && typeof n.properties.href === 'string' && /^(https?:|mailto:)/i.test(n.properties.href)) next.href = n.properties.href;
      n.children.forEach((c) => walk(c, next));
    }
  };
  nodes.forEach((n) => walk(n, {}));
  return tidy(out);
}

/** Whitespace collapsed (as the page shows it), the ends trimmed, neighbours with the same look joined. */
function tidy(segments: Segment[]): Segment[] {
  const out: Segment[] = [];
  for (const seg of segments) {
    if ('br' in seg) {
      out.push(seg);
      continue;
    }
    const text = seg.text.replace(/\s+/g, ' ');
    const last = out[out.length - 1];
    if (last && !('br' in last) && sameFlags(last, seg)) last.text += text;
    else out.push({ ...seg, text });
  }
  // Trim around line breaks and at the ends.
  for (let i = 0; i < out.length; i++) {
    const seg = out[i];
    if ('br' in seg) continue;
    const before = out[i - 1];
    const after = out[i + 1];
    if (!before || 'br' in before) seg.text = seg.text.replace(/^ /, '');
    if (!after || 'br' in after) seg.text = seg.text.replace(/ $/, '');
  }
  return out.filter((s) => 'br' in s || s.text);
}

const segmentsKey = (segs: Segment[]) =>
  JSON.stringify(segs.map((s) => ('br' in s ? '\n' : [s.text, !!s.b, !!s.i, !!s.u, !!s.s, !!s.sup, !!s.sub, s.href ?? ''])));

/** The inline content of a page element that holds a paragraph (for a list item: without its nested lists). */
const contentOf = (el: HastElement): ElementContent[] => el.children;

/** A title's lines: its content split at line breaks. */
function splitLines(nodes: ElementContent[]): ElementContent[][] {
  const lines: ElementContent[][] = [[]];
  for (const n of nodes) {
    if (n.type === 'element' && n.tagName === 'br') lines.push([]);
    else lines[lines.length - 1].push(n);
  }
  return lines;
}

const hasText = (el: HastElement): boolean =>
  el.children.some((c) => (c.type === 'text' ? !!c.value.trim() : c.type === 'element' && !BLOCK_CHILDREN.has(c.tagName) && hasText(c)));

const classes = (el: HastElement) => (Array.isArray(el.properties.className) ? el.properties.className.map(String) : []);

interface PageSlide {
  number: number;
  section: HastElement;
  /** The deck it came from (`data-pptx-deck`), when it says. */
  deck?: string;
}

function pageSlides(tree: Root): PageSlide[] {
  const out: PageSlide[] = [];
  const walk = (n: Root | RootContent) => {
    if (n.type === 'element' && n.tagName === 'section' && classes(n).includes('slide') && n.properties.dataSlide !== undefined) {
      const number = Number(n.properties.dataSlide);
      const deck = typeof n.properties.dataPptxDeck === 'string' ? n.properties.dataPptxDeck : undefined;
      if (Number.isInteger(number)) return void out.push({ number, section: n, ...(deck && { deck }) });
    }
    if ('children' in n) (n.children as RootContent[]).forEach(walk);
  };
  walk(tree);
  return out;
}

/** What a slide on the page holds, in reading order: keyed paragraphs, new text blocks, and the blocks still there. */
interface SlideContent {
  /** `body`: the text body of the nearest element around it that names one (`data-pptx-body`). */
  entries: { keys?: string[]; el: HastElement; body?: string; notes?: boolean }[];
  shapes: Set<string>;
}

function slideContent(section: HastElement): SlideContent {
  const entries: SlideContent['entries'] = [];
  const shapes = new Set<string>();
  // `inBlock`: inside a picture, table, chart or SmartArt, text without a key is the block's own (a chart's data, a
  // caption), not new text.
  const walk = (n: ElementContent, inBlock: boolean, body?: string, notes = false) => {
    if (n.type !== 'element') return;
    if (typeof n.properties.dataPptxBody === 'string') body = n.properties.dataPptxBody;
    if (n.tagName === 'aside' && classes(n).includes('speaker-notes')) notes = true;
    if (typeof n.properties.dataPptxShape === 'string') {
      shapes.add(n.properties.dataPptxShape);
      inBlock = true;
    }
    const keys = typeof n.properties.dataPptx === 'string' ? n.properties.dataPptx.split(/\s+/).filter(Boolean) : undefined;
    const nested = () => n.children.forEach((c) => c.type === 'element' && (c.tagName === 'ul' || c.tagName === 'ol') && walk(c, inBlock, body, notes));
    if (keys?.length) {
      entries.push({ keys, el: n, body, notes });
      // A list item's nested list holds paragraphs of its own.
      if (n.tagName === 'li') nested();
      return;
    }
    if (!inBlock && TEXT_BLOCKS.has(n.tagName) && hasText(n)) {
      entries.push({ el: n, body, notes });
      if (n.tagName === 'li') nested();
      return;
    }
    n.children.forEach((c) => walk(c, inBlock, body, notes));
  };
  section.children.forEach((c) => walk(c, false));
  return { entries, shapes };
}

// ---------------------------------------------------------------------------------------------
// The deck side

const readXml = (pkg: Package, part: string): Promise<XmlDocument | undefined> => pkg.read(part);

/** A slide part being written: its XML, its relationships and its notes. */
interface SlidePart {
  part: string;
  doc: XmlDocument;
  rels: XmlDocument;
  notes?: { part: string; doc: XmlDocument; rels: XmlDocument };
}

/** Adds an external hyperlink relationship to a part (once per address) and returns its id. */
function linkRel(rels: XmlDocument, href: string): string {
  const root = rels.documentElement as unknown as XmlElement;
  const all = kids(root, 'Relationship');
  const found = all.find((r) => attr(r, 'TargetMode') === 'External' && attr(r, 'Target') === href && (attr(r, 'Type') ?? '').endsWith('/hyperlink'));
  if (found) return attr(found, 'Id')!;
  const taken = new Set(all.map((r) => attr(r, 'Id')));
  let n = all.length + 1;
  while (taken.has(`rId${n}`)) n++;
  const rel = rels.createElementNS(NS.rels, 'Relationship');
  rel.setAttribute('Id', `rId${n}`);
  rel.setAttribute('Type', `${REL_TYPE}/hyperlink`);
  rel.setAttribute('Target', href);
  rel.setAttribute('TargetMode', 'External');
  root.appendChild(rel);
  return `rId${n}`;
}

function relTargets(rels: XmlDocument | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of kids(rels?.documentElement as unknown as XmlElement, 'Relationship')) out.set(attr(r, 'Id') ?? '', attr(r, 'Target') ?? '');
  return out;
}

/** The runs of a deck paragraph, as segments (to compare with the page). */
function deckSegments(p: XmlElement, links: Map<string, string>): { segments: Segment[]; runs: XmlElement[] } {
  const raw: Segment[] = [];
  const runs: XmlElement[] = [];
  for (const r of kids(p)) {
    if (r.localName === 'br') raw.push({ br: true });
    else if (r.localName === 'r' || r.localName === 'fld') {
      const text = kids(r, 't').map((t) => t.textContent ?? '').join('');
      runs.push(r);
      raw.push({ text, ...flagsOf(kid(r, 'rPr'), links) });
    }
  }
  return { segments: raw, runs };
}

function flagsOf(rPr: XmlElement | undefined, links: Map<string, string>): Flags {
  const on = (name: string) => ['1', 'true'].includes(attr(rPr, name) ?? '');
  const baseline = Number(attr(rPr, 'baseline') ?? 0);
  const link = links.get(relId(kid(rPr, 'hlinkClick')) ?? '');
  return {
    ...(on('b') && { b: true }),
    ...(on('i') && { i: true }),
    ...(attr(rPr, 'u') && attr(rPr, 'u') !== 'none' && !link && { u: true }),
    ...(attr(rPr, 'strike') && attr(rPr, 'strike') !== 'noStrike' && { s: true }),
    ...(baseline > 0 && { sup: true }),
    ...(baseline < 0 && { sub: true }),
    ...(link && /^(https?:|mailto:)/i.test(link) && { href: link }),
  };
}

/** Elements of `a:rPr` that come after `a:hlinkClick` (schema order). */
const AFTER_HLINK = new Set(['hlinkMouseOver', 'rtl', 'extLst']);

/** Write `segments` into a deck paragraph. Returns whether it changed. */
function writeParagraph(p: XmlElement, segments: Segment[], part: SlidePart | { doc: XmlDocument; rels: XmlDocument }): boolean {
  const doc = part.doc;
  const links = relTargets(part.rels);
  const old = deckSegments(p, links);
  if (segmentsKey(tidy(old.segments.map((s) => ('br' in s ? s : { ...s })))) === segmentsKey(segments)) return false;

  // The same runs with new words: change only the text, so every detail of each run's look stays.
  const texts = segments.filter((s): s is { text: string } & Flags => !('br' in s));
  const oldTexts = old.segments.filter((s): s is { text: string } & Flags => !('br' in s));
  const sameShape =
    texts.length === segments.length &&
    old.segments.length === oldTexts.length &&
    texts.length === oldTexts.length &&
    texts.every((s, i) => sameFlags(s, oldTexts[i])) &&
    old.runs.every((r) => r.localName === 'r');
  if (sameShape) {
    old.runs.forEach((r, i) => {
      const ts = kids(r, 't');
      ts[0].textContent = texts[i].text;
      ts.slice(1).forEach((t) => r.removeChild(t));
    });
    return true;
  }

  // Otherwise new runs, each with the look of an old run with the same formatting (else the first run's).
  const templates = old.runs.map((r) => ({ rPr: kid(r, 'rPr'), flags: flagsOf(kid(r, 'rPr'), links) }));
  const end = kid(p, 'endParaRPr');
  for (const c of kids(p)) if (c.localName === 'r' || c.localName === 'fld' || c.localName === 'br') p.removeChild(c);
  for (const seg of segments) {
    if ('br' in seg) {
      const br = make(doc, p, 'br');
      const like = templates[0]?.rPr;
      if (like) br.appendChild(like.cloneNode(true));
      p.insertBefore(br, end ?? null);
      continue;
    }
    const r = make(doc, p, 'r');
    const like = templates.find((t) => sameFlags(t.flags, seg))?.rPr ?? templates[0]?.rPr ?? end;
    const rPr = like ? (like.cloneNode(true) as XmlElement) : make(doc, p, 'rPr');
    if (like === end && rPr.localName !== 'rPr') {
      // endParaRPr has the same attributes and children as rPr.
      const renamed = make(doc, p, 'rPr');
      for (let i = 0; i < rPr.attributes.length; i++) renamed.setAttribute(rPr.attributes[i].name, rPr.attributes[i].value);
      for (const c of kids(rPr)) renamed.appendChild(c.cloneNode(true));
      setFlags(renamed, seg, part);
      r.appendChild(renamed);
    } else {
      setFlags(rPr, seg, part);
      r.appendChild(rPr);
    }
    const t = make(doc, p, 't');
    t.textContent = seg.text;
    r.appendChild(t);
    p.insertBefore(r, end ?? null);
  }
  return true;
}

function setFlags(rPr: XmlElement, flags: Flags, part: { rels: XmlDocument; doc: XmlDocument }) {
  const set = (name: string, value: string | undefined) => (value === undefined ? rPr.removeAttribute(name) : rPr.setAttribute(name, value));
  set('b', flags.b ? '1' : rPr.hasAttribute('b') ? '0' : undefined);
  set('i', flags.i ? '1' : rPr.hasAttribute('i') ? '0' : undefined);
  if (flags.u) {
    if (!attr(rPr, 'u') || attr(rPr, 'u') === 'none') rPr.setAttribute('u', 'sng');
  } else if (attr(rPr, 'u') && !flags.href) rPr.removeAttribute('u');
  if (flags.s) {
    if (!attr(rPr, 'strike') || attr(rPr, 'strike') === 'noStrike') rPr.setAttribute('strike', 'sngStrike');
  } else rPr.removeAttribute('strike');
  set('baseline', flags.sup ? '30000' : flags.sub ? '-25000' : undefined);
  for (const h of kids(rPr, 'hlinkClick')) rPr.removeChild(h);
  if (flags.href) {
    const link = make(part.doc, rPr, 'hlinkClick');
    link.setAttributeNS(NS.r, 'r:id', linkRel(part.rels, flags.href));
    const after = kids(rPr).find((c) => AFTER_HLINK.has(c.localName));
    rPr.insertBefore(link, after ?? null);
  }
}

/** The shape with this id in a slide's shape tree (also inside groups). */
function shapeById(tree: XmlElement | undefined, id: string): XmlElement | undefined {
  for (const el of descendants(tree, 'cNvPr')) {
    if (attr(el, 'id') === id) return el.parentNode?.parentNode as XmlElement | undefined;
  }
  return undefined;
}

const isPlaceholder = (shape: XmlElement) => !!kid(path(kids(shape).find((k) => k.localName.startsWith('nv')), 'nvPr'), 'ph');

// ---------------------------------------------------------------------------------------------

export async function exportPptx(page: CmsDocument, original: Uint8Array, options: PptxExportOptions = {}): Promise<PptxExportResult> {
  const blocker = pptxExportBlocker(page);
  if (blocker) throw new Error(blocker);
  const meta = page.meta.pptx!;
  const pkg = await openPackage(original, meta.source?.name ?? 'the deck');
  const zip = pkg.zip;
  const warnings: string[] = [];
  const counts = { changed: 0, added: 0, removed: 0 };
  const baseDeck = deckId(meta.source?.hash ?? '');

  const presPart = 'ppt/presentation.xml';
  const pres = await readXml(pkg, presPart);
  const presRels = await readXml(pkg, relsPathOf(presPart));
  const types = await readXml(pkg, '[Content_Types].xml');
  if (!pres || !presRels || !types) throw new Error(`${meta.source?.name ?? 'The deck'} is missing parts a deck needs`);
  const presRoot = pres.documentElement as unknown as XmlElement;
  const presRelsRoot = presRels.documentElement as unknown as XmlElement;
  const relTarget = relTargets(presRels);
  const sldIdLst = kid(presRoot, 'sldIdLst');
  // The deck's slides, numbered as the importer numbered them.
  const deckSlides = kids(sldIdLst, 'sldId')
    .map((el) => ({ el, rid: relId(el) ?? '', part: resolveTarget(presPart, relTarget.get(relId(el) ?? '') ?? '') }))
    .filter((s) => !!zip.file(s.part));
  const included = new Set(meta.slides.filter((s) => s.included).map((s) => s.number));
  const infoOf = new Map(meta.slides.map((s) => [s.number, s]));

  const page_ = pageSlides(page.tree);
  const foreign = (s: PageSlide) => !!s.deck && s.deck !== baseDeck;
  for (const s of page_) if (!foreign(s) && !deckSlides[s.number - 1]) warnings.push(`Slide ${s.number} is not in the deck: left out`);
  const occurrences = page_.filter((s) => foreign(s) || deckSlides[s.number - 1]);
  const seen = new Set<number>();

  let nextSlideFile = 1 + Math.max(0, ...Object.keys(zip.files).map((f) => Number(/^ppt\/slides\/slide(\d+)\.xml$/.exec(f)?.[1] ?? 0)));
  let nextSldId = 1 + Math.max(255, ...kids(sldIdLst, 'sldId').map((s) => Number(attr(s, 'id') ?? 0)));
  const presRelIds = new Set(kids(presRelsRoot, 'Relationship').map((r) => attr(r, 'Id')));
  const typesRoot = types.documentElement as unknown as XmlElement;
  const contentTypes = new ContentTypes(types, pkg);
  /** The slide id elements, in their new order. */
  const written: { el: XmlElement; number: number; copyOf?: string; foreign?: boolean }[] = [];
  let copied = 0;
  let fromOthers = 0;
  let notesAdded = 0;
  const others = new Map<string, { state: CopyState; slides: string[]; info: PptxSlideInfo[]; size?: { cx: number; cy: number } } | null>();
  const sldSz = kid(presRoot, 'sldSz');
  const baseSize = { cx: Number(attr(sldSz, 'cx') ?? 0), cy: Number(attr(sldSz, 'cy') ?? 0) };
  const sizeWarned = new Set<string>();

  /** A new slide id and presentation relationship for a new slide part. */
  const addSlideEntry = (name: string, like: XmlElement | undefined) => {
    // Ids taken so far, also by relationships added elsewhere (a copied deck's master).
    for (const r of kids(presRelsRoot, 'Relationship')) presRelIds.add(attr(r, 'Id') ?? '');
    let n = presRelIds.size + 1;
    while (presRelIds.has(`rId${n}`)) n++;
    presRelIds.add(`rId${n}`);
    const rel = presRels.createElementNS(NS.rels, 'Relationship');
    rel.setAttribute('Id', `rId${n}`);
    rel.setAttribute('Type', `${REL_TYPE}/slide`);
    rel.setAttribute('Target', name.replace(/^ppt\//, ''));
    presRelsRoot.appendChild(rel);
    const el = like ? make(pres, like, 'sldId') : (pres.createElementNS(NS.p, 'p:sldId') as unknown as XmlElement);
    el.setAttribute('id', String(nextSldId++));
    el.setAttributeNS(NS.r, 'r:id', `rId${n}`);
    return el;
  };

  for (const occurrence of occurrences) {
    if (foreign(occurrence)) {
      // A slide from another deck: copied in with its layout, master and theme, then written like the others.
      const id = occurrence.deck!;
      if (!others.has(id)) {
        const found = Object.entries(options.decks ?? {}).find(([hash]) => deckId(hash) === id);
        if (!found) others.set(id, null);
        else {
          const src = await openPackage(found[1].data, found[1].name);
          const srcPres = await src.read(presPart);
          const srcRels = relTargets(await src.read(relsPathOf(presPart)));
          const srcRoot = srcPres?.documentElement as unknown as XmlElement | undefined;
          const slides = kids(kid(srcRoot, 'sldIdLst'), 'sldId').map((el) => resolveTarget(presPart, srcRels.get(relId(el) ?? '') ?? ''));
          const srcSz = kid(srcRoot, 'sldSz');
          const imported = await importPptx(found[1].data, { fileName: found[1].name, includeHidden: true, slideStyles: false });
          others.set(id, {
            state: { src, srcTypes: await ContentTypes.of(src), dst: pkg, dstTypes: contentTypes, pres, presRels, copied: new Map(), taken: new Set() },
            slides,
            info: imported.meta.pptx?.slides ?? [],
            size: { cx: Number(attr(srcSz, 'cx') ?? 0), cy: Number(attr(srcSz, 'cy') ?? 0) },
          });
          if (baseSize.cx && (Number(attr(srcSz, 'cx')) !== baseSize.cx || Number(attr(srcSz, 'cy')) !== baseSize.cy) && !sizeWarned.has(id)) {
            sizeWarned.add(id);
            warnings.push(`${found[1].name} has another slide size than ${meta.source?.name ?? 'the deck'}: its slides may not fit`);
          }
        }
      }
      const other = others.get(id);
      const srcSlide = other?.slides[occurrence.number - 1];
      if (!other || !srcSlide || !other.state.src.zip.file(srcSlide)) {
        warnings.push(`Slide ${occurrence.number} comes from a deck that is not in the project any more: left out`);
        continue;
      }
      const { part: name, notes } = await copySlide(other.state, srcSlide);
      contentTypes.override(name, SLIDE_CONTENT_TYPE);
      const doc = (await readXml(pkg, name))!;
      const rels = await pkg.rels(name);
      const notesDoc = notes ? await readXml(pkg, notes) : undefined;
      const part: SlidePart = { part: name, doc, rels, ...(notes && notesDoc && { notes: { part: notes, doc: notesDoc, rels: await pkg.rels(notes) } }) };
      const info = other.info[occurrence.number - 1];
      const extra = writeSlide(part, slideContent(occurrence.section), occurrence.number, info?.keys ?? [], info?.shapes ?? [], true, counts, warnings);
      if (extra.length && part.notes) writeNotesBody(pkg, part.notes.doc, extra.map(notesParagraph));
      else if (extra.length && (await addNotesPage(pkg, contentTypes, name, rels, extra.map(notesParagraph)))) notesAdded++;
      pkg.save(name, part.doc);
      pkg.save(relsPathOf(name), part.rels);
      if (part.notes) {
        pkg.save(part.notes.part, part.notes.doc);
        pkg.save(relsPathOf(part.notes.part), part.notes.rels);
      }
      written.push({ el: addSlideEntry(name, kids(sldIdLst, 'sldId')[0]), number: -1, foreign: true });
      fromOthers++;
      continue;
    }
    const deck = deckSlides[occurrence.number - 1];
    const first = !seen.has(occurrence.number);
    seen.add(occurrence.number);
    if (!included.has(occurrence.number)) {
      warnings.push(`Slide ${occurrence.number} was not brought in, so it is written as it is in the deck`);
    }
    const doc = await readXml(pkg, deck.part);
    const rels = (await readXml(pkg, relsPathOf(deck.part))) ?? pkg.parse(`<Relationships xmlns="${NS.rels}"/>`);
    if (!doc) continue;
    let part: SlidePart;
    let el: XmlElement;
    if (first) {
      const notesRel = kids(rels.documentElement as unknown as XmlElement, 'Relationship').find((r) => (attr(r, 'Type') ?? '').endsWith('/notesSlide'));
      const notesPart = notesRel ? resolveTarget(deck.part, attr(notesRel, 'Target') ?? '') : undefined;
      const notesDoc = notesPart ? await readXml(pkg, notesPart) : undefined;
      const notesRels = notesPart ? ((await readXml(pkg, relsPathOf(notesPart))) ?? pkg.parse(`<Relationships xmlns="${NS.rels}"/>`)) : undefined;
      part = { part: deck.part, doc, rels, ...(notesPart && notesDoc && notesRels && { notes: { part: notesPart, doc: notesDoc, rels: notesRels } }) };
      el = deck.el;
    } else {
      // A slide shown twice: a copy of it (without its notes page, which belongs to the original).
      const name = `ppt/slides/slide${nextSlideFile++}.xml`;
      const relsRoot = rels.documentElement as unknown as XmlElement;
      for (const r of kids(relsRoot, 'Relationship')) if ((attr(r, 'Type') ?? '').endsWith('/notesSlide')) relsRoot.removeChild(r);
      part = { part: name, doc, rels };
      contentTypes.override(name, SLIDE_CONTENT_TYPE);
      el = addSlideEntry(name, deck.el);
      copied++;
    }
    written.push({ el, number: occurrence.number, ...(!first && { copyOf: attr(deck.el, 'id') }) });
    if (included.has(occurrence.number)) {
      const extra = writeSlide(part, slideContent(occurrence.section), occurrence.number, infoOf.get(occurrence.number)?.keys ?? [], infoOf.get(occurrence.number)?.shapes ?? [], meta.includeNotes ?? true, counts, warnings);
      // Speaker notes for a slide whose notes page has no text yet: into its notes body, or a notes page of its own.
      if (extra.length && part.notes && writeNotesBody(pkg, part.notes.doc, extra.map(notesParagraph))) counts.added += extra.length;
      else if (extra.length && !part.notes) {
        if (await addNotesPage(pkg, contentTypes, part.part, part.rels, extra.map(notesParagraph))) {
          notesAdded++;
          counts.added += extra.length;
        } else warnings.push(`Slide ${occurrence.number}: its new speaker notes were left out (the deck has no notes page design)`);
      }
    }
    zip.file(part.part, pkg.write(part.doc));
    zip.file(relsPathOf(part.part), pkg.write(part.rels));
    if (part.notes) {
      zip.file(part.notes.part, pkg.write(part.notes.doc));
      zip.file(relsPathOf(part.notes.part), pkg.write(part.notes.rels));
    }
  }

  // The new slide list: slides that were not brought in keep their place; the page's slides fill the places of the
  // slides that were, in the page's order (see the note at the top).
  const order: XmlElement[] = [];
  let next = 0;
  const placed = new Set<XmlElement>();
  const removedSlides: typeof deckSlides = [];
  deckSlides.forEach((deck, i) => {
    const number = i + 1;
    if (!included.has(number)) {
      // Not brought in: it stays, unless the page holds it anyway (then it was written above, in the page's order).
      if (!seen.has(number)) {
        order.push(deck.el);
        placed.add(deck.el);
      }
      return;
    }
    if (!seen.has(number)) {
      removedSlides.push(deck);
      return;
    }
    const at = written.findIndex((w, k) => k >= next && w.number === number && !w.copyOf && !w.foreign);
    if (at < 0) return;
    for (const w of written.slice(next, at + 1)) {
      order.push(w.el);
      placed.add(w.el);
    }
    next = at + 1;
  });
  for (const w of written.slice(next)) if (!placed.has(w.el)) order.push(w.el);
  for (const s of kids(sldIdLst, 'sldId')) sldIdLst!.removeChild(s);
  for (const s of order) sldIdLst!.appendChild(s);

  // Sections (PowerPoint 2010+) list slide ids too: copies go after their original, removed slides go.
  const removedIds = new Set(removedSlides.map((d) => attr(d.el, 'id')));
  for (const ref of descendants(kid(presRoot, 'extLst'), 'sldId')) {
    const id = attr(ref, 'id');
    if (removedIds.has(id)) {
      ref.parentNode?.removeChild(ref);
      continue;
    }
    for (const w of written.filter((x) => x.copyOf === id)) {
      const copy = ref.cloneNode(false) as XmlElement;
      copy.setAttribute('id', attr(w.el, 'id')!);
      ref.parentNode?.insertBefore(copy, ref.nextSibling);
    }
  }
  // Removed slides: their parts, notes pages, relationships and content types go.
  for (const deck of removedSlides) {
    const rels = await readXml(pkg, relsPathOf(deck.part));
    const notesRel = kids(rels?.documentElement as unknown as XmlElement, 'Relationship').find((r) => (attr(r, 'Type') ?? '').endsWith('/notesSlide'));
    const parts = [deck.part, ...(notesRel ? [resolveTarget(deck.part, attr(notesRel, 'Target') ?? '')] : [])];
    for (const part of parts) {
      zip.remove(part);
      zip.remove(relsPathOf(part));
      for (const o of kids(typesRoot, 'Override')) if (attr(o, 'PartName') === `/${part}`) typesRoot.removeChild(o);
    }
    for (const r of kids(presRelsRoot, 'Relationship')) if (attr(r, 'Id') === deck.rid) presRelsRoot.removeChild(r);
  }
  zip.file(presPart, pkg.write(pres));
  zip.file(relsPathOf(presPart), pkg.write(presRels));
  zip.file('[Content_Types].xml', pkg.write(types));

  const data = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', mimeType: PPTX_MIME });
  return { data, warnings, ...counts, slides: order.length, slidesRemoved: removedSlides.length, slidesCopied: copied, slidesFromOtherDecks: fromOthers, notesAdded };
}

/** One paragraph to write: from the page element `nodes`, in place of (or, `copy`, after) deck paragraph `index`. */
interface Planned {
  index: number;
  nodes: ElementContent[];
  copy: boolean;
}

function writeSlide(
  part: SlidePart,
  content: SlideContent,
  number: number,
  keys: string[],
  shapes: { key: string; kind: string }[],
  includeNotes: boolean,
  counts: { changed: number; added: number; removed: number },
  warnings: string[],
): HastElement[] {
  const slideRoot = part.doc.documentElement as unknown as XmlElement;
  /** Speaker notes with no notes body to go in (the slide has no notes page yet). */
  const newNotes: HastElement[] = [];
  const tree = path(slideRoot, 'cSld', 'spTree');
  const notesTree = part.notes ? path(part.notes.doc.documentElement as unknown as XmlElement, 'cSld', 'spTree') : undefined;

  // Plan: per text body ("<slide>/<shape>[/<row>,<cell>]"), what goes where.
  const plans = new Map<string, Planned[]>();
  const used = new Set<string>();
  let last: { body: string; planned: Planned } | undefined;
  const plan = (key: string, nodes: ElementContent[]) => {
    const cut = key.lastIndexOf('/');
    const body = key.slice(0, cut);
    const index = Number(key.slice(cut + 1));
    if (!key.startsWith(`${number}/`) || !Number.isInteger(index)) return;
    const planned: Planned = { index, nodes, copy: used.has(key) };
    used.add(key);
    plans.set(body, [...(plans.get(body) ?? []), planned]);
    last = { body, planned };
  };
  // What each text body brought in (paragraph indexes), to place text that has no key of its own.
  const broughtIn = new Map<string, Set<number>>();
  for (const k of keys) {
    const cut = k.lastIndexOf('/');
    const body = k.slice(0, cut);
    broughtIn.set(body, (broughtIn.get(body) ?? new Set()).add(Number(k.slice(cut + 1))));
  }
  let lost = 0;
  for (const entry of content.entries) {
    if (entry.keys) {
      const own = entry.keys.filter((k) => k.startsWith(`${number}/`));
      if (!own.length) {
        // Copied from another slide: new text after the last paragraph written.
        entry.keys = undefined;
      } else if (own.length === 1) {
        plan(own[0], contentOf(entry.el));
        continue;
      } else {
        // A title's lines: one per key; when the number of lines changed, all of it goes into the first.
        const lines = splitLines(contentOf(entry.el));
        if (lines.length === own.length) own.forEach((k, i) => plan(k, lines[i]));
        else own.forEach((k, i) => (i === 0 ? plan(k, contentOf(entry.el)) : undefined));
        continue;
      }
    }
    // Text without a key in a list or box that names its text body (e.g. bullets filled in by a Fill template node):
    // it goes in that body, in the place of the first of its paragraphs not on the page any more.
    const home = entry.body && entry.body.startsWith(`${number}/`) ? entry.body : undefined;
    // Notes never go into the slide's own shapes.
    if (entry.notes && !home) {
      if (includeNotes) newNotes.push(entry.el);
      continue;
    }
    if (home && last?.body !== home) {
      const free = [...(broughtIn.get(home) ?? [])].sort((a, b) => a - b).find((i) => !used.has(`${home}/${i}`) && !content.entries.some((e) => e.keys?.includes(`${home}/${i}`)));
      const any = [...(broughtIn.get(home) ?? [])].sort((a, b) => a - b);
      if (free !== undefined) {
        plan(`${home}/${free}`, contentOf(entry.el));
        continue;
      }
      if (any.length) {
        const planned: Planned = { index: any[any.length - 1], nodes: contentOf(entry.el), copy: true };
        plans.set(home, [...(plans.get(home) ?? []), planned]);
        last = { body: home, planned };
        continue;
      }
    }
    if (!last) {
      lost++;
      continue;
    }
    const planned: Planned = { index: last.planned.index, nodes: contentOf(entry.el), copy: true };
    plans.set(last.body, [...plans.get(last.body)!, planned]);
    last = { body: last.body, planned };
  }
  if (lost) warnings.push(`Slide ${number}: ${lost} new paragraph${lost === 1 ? ' comes' : 's come'} before any text from the deck, so ${lost === 1 ? 'it has' : 'they have'} no shape to go in: left out`);

  // Every text body that was brought in or is written to.
  const bodies = new Set([...keys.map((k) => k.slice(0, k.lastIndexOf('/'))), ...plans.keys()]);
  const gone = new Set<string>();
  for (const body of bodies) {
    const [, shapeId, cell] = body.split('/');
    const notes = shapeId.startsWith('n');
    if (notes && !includeNotes) continue;
    const shape = notes ? shapeById(notesTree, shapeId.slice(1)) : shapeById(tree, shapeId);
    if (!shape) {
      warnings.push(`Slide ${number}: a ${notes ? 'notes' : ''} shape the page refers to is not in the deck any more`);
      continue;
    }
    let txBody: XmlElement | undefined;
    if (cell) {
      const [r, c] = cell.split(',').map(Number);
      const tbl = descendants(shape, 'tbl')[0];
      txBody = kid(kids(kids(tbl, 'tr')[r], 'tc')[c], 'txBody');
    } else txBody = kid(shape, 'txBody');
    if (!txBody) continue;
    const target = notes ? part.notes! : part;
    const result = writeBody(txBody, plans.get(body) ?? [], broughtIn.get(body) ?? new Set(), target, counts);
    // A text box left without text goes; a placeholder stays, empty (it then shows its prompt only while editing).
    if (result.empty && !cell && !notes && !isPlaceholder(shape) && broughtIn.has(body)) gone.add(shapeId);
  }
  // Pictures, tables, charts and SmartArt that are no longer on the page.
  for (const shape of shapes) {
    if (!['picture', 'media', 'table', 'chart', 'smartart'].includes(shape.kind) || content.shapes.has(shape.key)) continue;
    // (Only blocks that were brought in are listed: a picture left out with a warning never was.)
    gone.add(shape.key.split('/')[1]);
  }
  for (const id of gone) {
    const shape = shapeById(tree, id);
    if (shape?.parentNode) {
      shape.parentNode.removeChild(shape);
      counts.removed++;
    }
  }
  return newNotes;
}

/** New notes paragraphs at the end of a notes page's body (its empty paragraphs go). False when it has no body. */
function writeNotesBody(pkg: Package, notes: XmlDocument, paragraphs: string[]): boolean {
  const body = Array.from(notes.getElementsByTagNameNS(NS.p, 'sp')).find((sp) => {
    const ph = Array.from(sp.getElementsByTagNameNS(NS.p, 'ph'))[0];
    return ph && (ph.getAttribute('type') === 'body' || (!ph.getAttribute('type') && ph.getAttribute('idx') === '1'));
  });
  const txBody = body && Array.from(body.getElementsByTagNameNS(NS.p, 'txBody'))[0];
  if (!txBody) return false;
  for (const p of Array.from(txBody.childNodes)) {
    if (p.nodeType === 1 && (p as XmlElement).localName === 'p' && !(p.textContent ?? '').trim()) txBody.removeChild(p);
  }
  const fragment = pkg.parse(`<x xmlns:a="${NS.a}">${paragraphs.join('')}</x>`);
  for (const p of Array.from(fragment.documentElement!.childNodes)) txBody.appendChild(notes.importNode(p, true));
  return true;
}

/** A page paragraph as a notes paragraph (DrawingML), for a new notes page. */
function notesParagraph(el: HastElement): string {
  const runs = segmentsOf(contentOf(el)).map((s) => {
    if ('br' in s) return '<a:br><a:rPr lang="en-US"/></a:br>';
    const a = ['lang="en-US"', s.b && 'b="1"', s.i && 'i="1"', s.u && 'u="sng"', s.s && 'strike="sngStrike"', s.sup ? 'baseline="30000"' : s.sub ? 'baseline="-25000"' : '', 'dirty="0"'].filter(Boolean);
    return `<a:r><a:rPr ${a.join(' ')}/><a:t>${escapeXml(s.text)}</a:t></a:r>`;
  });
  return `<a:p>${runs.join('')}</a:p>`;
}

function writeBody(
  txBody: XmlElement,
  planned: Planned[],
  broughtIn: Set<number>,
  part: { doc: XmlDocument; rels: XmlDocument },
  counts: { changed: number; added: number; removed: number },
): { empty: boolean } {
  const paragraphs = kids(txBody, 'p');
  const own = new Map<number, Planned>();
  const after = new Map<number, Planned[]>();
  for (const p of planned) {
    if (!paragraphs[p.index]) continue;
    if (!p.copy && !own.has(p.index)) own.set(p.index, p);
    else after.set(p.index, [...(after.get(p.index) ?? []), p]);
  }
  // The paragraphs in their new order (they are the last children of a text body, after its settings).
  const sequence: XmlElement[] = [];
  paragraphs.forEach((p, i) => {
    const original = p.cloneNode(true) as XmlElement;
    const mine = own.get(i);
    if (mine) {
      if (writeParagraph(p, segmentsOf(mine.nodes), part)) counts.changed++;
      sequence.push(p);
    } else if (broughtIn.has(i)) counts.removed++;
    else sequence.push(p); // never on the page (an empty line): kept
    for (const extra of after.get(i) ?? []) {
      const copy = original.cloneNode(true) as XmlElement;
      writeParagraph(copy, segmentsOf(extra.nodes), part);
      sequence.push(copy);
      counts.added++;
    }
  });
  for (const p of paragraphs) txBody.removeChild(p);
  // A text body needs at least one paragraph.
  if (!sequence.length) sequence.push(txBody.ownerDocument.createElementNS(NS.a, paragraphs[0]?.prefix ? `${paragraphs[0].prefix}:p` : 'a:p'));
  for (const p of sequence) txBody.appendChild(p);
  return { empty: !sequence.some((p) => descendants(p, 't').some((t) => t.textContent?.trim())) };
}

// ---------------------------------------------------------------------------------------------

/** The document without the deck keys (`data-pptx`, `data-pptx-shape`, `data-pptx-body`), for pages: they only matter for write-back. */
export function withoutDeckKeys(doc: CmsDocument): CmsDocument {
  let found = false;
  const strip = <T extends Root | ElementContent>(n: T): T => {
    if (n.type !== 'element' && n.type !== 'root') return n;
    if (n.type === 'element' && ('dataPptx' in n.properties || 'dataPptxShape' in n.properties || 'dataPptxBody' in n.properties || 'dataPptxDeck' in n.properties)) {
      found = true;
      const { dataPptx: _a, dataPptxShape: _b, dataPptxBody: _c, dataPptxDeck: _d, ...properties } = n.properties;
      return { ...n, properties, children: n.children.map(strip) } as T;
    }
    const children = (n.children as ElementContent[]).map(strip);
    return children.some((c, i) => c !== n.children[i]) ? ({ ...n, children } as T) : n;
  };
  const tree = strip(doc.tree);
  return found ? { ...doc, tree } : doc;
}
