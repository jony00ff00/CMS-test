// Import PowerPoint (.pptx) files: each slide becomes a <section class="slide">, in the deck's order.
//
// A .pptx is a zip of XML parts. The deck's slide list (ppt/presentation.xml) and its relationships give the
// order; each slide's shapes give titles, text, bullets and lists; notes pages give speaker notes. Placeholders
// that do not say what they are (title, body, ...) are looked up in the slide's layout.
// JSZip and xmldom are loaded on demand (mammoth uses them too, so .docx and .pptx share them).
import type { Element as HastElement, ElementContent, Root } from 'hast';
import type JSZipType from 'jszip';
import { parseHtml } from './document';
import { hashBytes } from './hash';
import { chartSvg, readChart, svgDataUri } from './pptx-chart';
import { DeckLook, FIT_TEXT, flipsOf, SlideLook, type LookMode, type ShapeLook, type Styler } from './pptx-deck-look';
import type { ParaStyle } from './pptx-look';
import { attr, boxOf, deckId, descendants, escapeHtml, groupPlace, kid, kids, path, PICTURE_TYPES, relId, relsPathOf, resolveTarget, toBase64, type Box, type Rel, type XmlElement } from './pptx-xml';
import type { Asset, CmsDocument, PptxContentMode, PptxLayout, PptxShapeInfo, PptxSlideInfo } from './types';

export interface PptxOptions {
  fileName?: string;
  /** Speaker notes as <aside class="speaker-notes"> at the end of each slide. Default true. */
  includeNotes?: boolean;
  /** Slides hidden in the deck. Default false. */
  includeHidden?: boolean;
  /** Which slides, by their number in the deck, e.g. "1-5, 8". Empty: all. */
  slides?: string;
  /** Add `SLIDE_CSS`, so slides look like slides (cards with a number), in the preview and the exported page. Default true. */
  slideStyles?: boolean;
  /**
   * What to bring in. "slides" (default): full slides with their layout data (headings, lists, tables, pictures, and
   * `data-pptx` keys that tie each paragraph to its place in the deck, so the deck can be written back, see
   * pptx-export.ts). "text": plain paragraphs in reading order. "textImages": the same with the pictures.
   */
  content?: PptxContentMode;
  /** Text modes only: each slide's text in a plain `<section class="slide">` with its title as a heading. Default true. */
  slideBreaks?: boolean;
  /**
   * Full slides only. "flow" (default): in reading order. "slide": as on the slide, every shape at its place and size
   * with its fill, outline, fonts and colours, the background and the master's and layout's own shapes (L3–L5).
   */
  layout?: PptxLayout;
  /** Full slides in reading order: keep the deck's fonts, colours and alignment (L3). Default false. */
  deckStyles?: boolean;
  /** As on the slide: a small script in the page shrinks text that does not fit its box. Default true. */
  fitText?: boolean;
}

export const PPTX_LAYOUTS: { value: PptxLayout; label: string; hint: string }[] = [
  { value: 'flow', label: 'In reading order', hint: 'Headings, lists and pictures one after another, like a web page.' },
  { value: 'slide', label: 'As on the slide', hint: 'Every shape at its place, with the deck’s fonts, colours, shapes and backgrounds.' },
];

export const PPTX_CONTENT_MODES: { value: PptxContentMode; label: string; hint: string }[] = [
  { value: 'slides', label: 'Full slides with layout', hint: 'Headings, lists, tables, pictures and charts, slide by slide. Needed to export a changed .pptx.' },
  { value: 'text', label: 'Text only', hint: 'Plain paragraphs in reading order: no formatting, lists, tables or pictures.' },
  { value: 'textImages', label: 'Text and pictures', hint: 'Plain paragraphs and the pictures, in reading order.' },
];

/**
 * Slides as cards with their number, notes in a muted box, simple table and picture styles. The labels come from
 * CSS (`::before`), so they are not part of the text: selections and offsets are the same with or without them.
 */
export const SLIDE_CSS = [
  'section.slide{position:relative;box-sizing:border-box;max-width:960px;margin:1.25rem auto;padding:2.4rem 2rem 1.5rem;border:1px solid #d8dbe2;border-radius:10px;background:#fff;box-shadow:0 1px 3px rgb(15 23 42/.08)}',
  'section.slide::before{content:"Slide " attr(data-slide);position:absolute;top:.75rem;left:2rem;font:600 .7rem/1 system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#7a7f8a}',
  'section.slide[data-hidden]::before{content:"Slide " attr(data-slide) " \\00b7  hidden"}',
  'section.slide>h1:first-child,section.slide>h2:first-child{margin-top:0}',
  'section.slide .subtitle{font-size:1.15em;color:#555}',
  '.speaker-notes{margin-top:1.25rem;padding:.6rem .8rem;border-radius:6px;background:#f6f7f9;color:#555;font-size:.9em}',
  '.speaker-notes::before{content:"Notes";display:block;margin-bottom:.25rem;font:600 .7rem/1.2 system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#7a7f8a}',
  '.speaker-notes p{margin:.25rem 0}',
  'section.slide table{border-collapse:collapse;margin:.75rem 0}',
  'section.slide th,section.slide td{border:1px solid #d8dbe2;padding:.35rem .6rem;text-align:left;vertical-align:top}',
  'section.slide th{background:#f6f7f9}',
  'section.slide figure{margin:.75rem 0}section.slide img{max-width:100%;height:auto}',
  '.slide-chart figcaption{margin-top:.3rem;font-size:.85em;color:#555}',
].join('\n');

/** Placeholder types that are not content (they repeat on every slide). */
const SKIPPED_PLACEHOLDERS = new Set(['sldNum', 'dt', 'ftr', 'hdr', 'sldImg']);

/** "1-5, 8" → the slide numbers, or a warning. Numbers outside 1..count are ignored with a warning. */
export function parseSlideRange(
  input: string | undefined,
  count: number,
  words: { item: string; whole: string } = { item: 'slide', whole: 'The deck' },
): { slides?: Set<number>; warnings: string[] } {
  const warnings: string[] = [];
  if (!input?.trim()) return { warnings };
  const slides = new Set<number>();
  for (const part of input.split(/[,;\s]+/).filter(Boolean)) {
    const m = /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(part);
    if (!m) {
      warnings.push(`"${part}" is not a${/^[aeiou]/.test(words.item) ? 'n' : ''} ${words.item} number or range (e.g. 2-5)`);
      continue;
    }
    let [from, to] = [Number(m[1]), Number(m[2] ?? m[1])];
    if (from > to) [from, to] = [to, from];
    for (let n = from; n <= to; n++) {
      if (n >= 1 && n <= count) slides.add(n);
    }
    if (from < 1 || to > count) warnings.push(`${words.whole} has ${count} ${words.item}${count === 1 ? '' : 's'}: "${part}" goes beyond that`);
  }
  if (slides.size === 0 && warnings.length === 0) warnings.push(`No ${words.item}s chosen`);
  return { slides, warnings };
}

/** The other way round: [1, 2, 3, 5, 7, 8] → "1-3, 5, 7-8". */
export function formatSlideRange(numbers: number[]): string {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(j > i ? `${sorted[i]}-${sorted[j]}` : `${sorted[i]}`);
    i = j;
  }
  return parts.join(', ');
}

// ---------------------------------------------------------------------------------------------

interface Paragraph {
  level: number;
  list: 'bullet' | 'number' | 'none';
  html: string;
  /** Where it is in the deck: "<slide>/<shape id>[/<row>,<cell>]/<paragraph>" (see pptx-export.ts). */
  key?: string;
  /** Its look (styles brought in). */
  style?: ParaStyle;
}

interface Shape {
  /** "block": already rendered (a table, picture, chart, SmartArt); "deco": a drawn shape without content. */
  kind: 'title' | 'subtitle' | 'body' | 'text' | 'block' | 'deco';
  /** For "title": a centred title (title slides). */
  centred?: boolean;
  /** In a placeholder (comes right after the title in reading order). */
  placeholder?: boolean;
  y: number;
  x: number;
  paragraphs: Paragraph[];
  html?: string;
  /** Its place and size on the slide, for the layout model (not for decorations). */
  info?: PptxShapeInfo;
  /** Its classes and text styles, when the deck's look is brought in. */
  look?: ShapeLook;
}

/** What reading a slide needs from the package. */
interface SlideContext {
  slide: number;
  layoutTypes: Map<string, string>;
  rels: Map<string, Rel>;
  warnings: string[];
  xml: (part: string) => Promise<XmlElement | undefined>;
  partRels: (part: string) => Promise<Map<string, Rel>>;
  bytes: (part: string) => Promise<Uint8Array | undefined>;
  assets: Record<string, Asset>;
  look: SlideLook;
}

/** 1 px = 9525 EMU (English Metric Units, PowerPoint's unit). */
const EMU_PER_PX = 9525;

export async function importPptx(data: ArrayBuffer | Uint8Array, options: PptxOptions = {}): Promise<CmsDocument> {
  const name = options.fileName ?? 'the .pptx file';
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  // Old .ppt files and password-protected .pptx files are OLE compound files, not zips.
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    throw new Error(
      `${name} is an older PowerPoint file (.ppt) or is password protected. Open it in PowerPoint and save it as .pptx without a password.`,
    );
  }
  const [{ default: JSZip }, { DOMParser }] = await Promise.all([import('jszip'), import('@xmldom/xmldom')]);
  let zip: JSZipType;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new Error(`Could not read ${name}: it is not a valid .pptx file`);
  }
  const warnings: string[] = [];
  const assets: Record<string, Asset> = {};
  const bytesOf = async (part: string) => zip.file(part)?.async('uint8array');
  const parser = new DOMParser({ errorHandler: { warning: () => {} } });
  const xmlCache = new Map<string, XmlElement | undefined>();
  const xml = async (part: string): Promise<XmlElement | undefined> => {
    if (xmlCache.has(part)) return xmlCache.get(part);
    const file = zip.file(part);
    const root = file ? (parser.parseFromString(await file.async('string'), 'application/xml').documentElement as unknown as XmlElement) : undefined;
    xmlCache.set(part, root ?? undefined);
    return root ?? undefined;
  };
  const rels = async (part: string): Promise<Map<string, Rel>> => {
    const out = new Map<string, Rel>();
    for (const r of kids(await xml(relsPathOf(part)), 'Relationship')) {
      const external = attr(r, 'TargetMode') === 'External';
      const target = attr(r, 'Target') ?? '';
      out.set(attr(r, 'Id') ?? '', { type: (attr(r, 'Type') ?? '').split('/').pop() ?? '', target: external ? target : resolveTarget(part, target), external });
    }
    return out;
  };

  const presentationPart = 'ppt/presentation.xml';
  const presentation = await xml(presentationPart);
  if (!presentation) throw new Error(`Could not read ${name}: it has no presentation part (is it a PowerPoint file?)`);
  const presRels = await rels(presentationPart);
  const slideParts = kids(kid(presentation, 'sldIdLst'), 'sldId')
    .map((s) => presRels.get(relId(s) ?? ''))
    .filter((r): r is Rel => !!r && r.type === 'slide' && !!zip.file(r.target))
    .map((r) => r.target);

  const sldSz = kid(presentation, 'sldSz');
  const slideSize = { cx: Number(attr(sldSz, 'cx') ?? 12192000), cy: Number(attr(sldSz, 'cy') ?? 6858000) };
  const mode: PptxContentMode = options.content ?? 'slides';
  const range = parseSlideRange(options.slides, slideParts.length);
  warnings.push(...range.warnings);
  const includeNotes = options.includeNotes ?? true;
  const layoutMode: PptxLayout = mode === 'slides' && options.layout === 'slide' ? 'slide' : 'flow';
  const lookMode: LookMode | undefined = mode !== 'slides' ? undefined : layoutMode === 'slide' ? 'slide' : options.deckStyles ? 'colors' : undefined;
  const fitText = options.fitText ?? true;
  const hash = hashBytes(bytes);
  // Fills and backgrounds are read without waiting, so the media files are read first (only when they are used).
  const media = new Map<string, Uint8Array>();
  if (lookMode === 'slide') {
    for (const file of Object.values(zip.files)) if (!file.dir && file.name.startsWith('ppt/media/')) media.set(file.name, await file.async('uint8array'));
  }
  const deckLook = new DeckLook(lookMode, `p${hash.replace(/[^a-z0-9]/gi, '').slice(0, 6).toLowerCase()}`, slideSize, presentation, { xml, rels, media, assets, warnings }, fitText);
  const slidesInfo: PptxSlideInfo[] = [];
  const html: string[] = [];

  // Placeholder types from layouts, by layout part and placeholder idx.
  const layoutTypes = new Map<string, Map<string, string>>();
  const layoutInfo = async (layoutPart: string | undefined) => {
    if (!layoutPart) return { types: new Map<string, string>(), name: undefined as string | undefined };
    if (!layoutTypes.has(layoutPart)) {
      const types = new Map<string, string>();
      for (const sp of descendants(await xml(layoutPart), 'sp')) {
        const ph = path(sp, 'nvSpPr', 'nvPr', 'ph');
        if (attr(ph, 'idx')) types.set(attr(ph, 'idx')!, attr(ph, 'type') ?? 'body');
      }
      layoutTypes.set(layoutPart, types);
    }
    return { types: layoutTypes.get(layoutPart)!, name: attr(kid(await xml(layoutPart), 'cSld'), 'name') };
  };

  for (const [i, part] of slideParts.entries()) {
    const number = i + 1;
    const slide = await xml(part);
    if (!slide) continue;
    const hidden = attr(slide, 'show') === '0';
    const slideRels = await rels(part);
    const layoutPart = [...slideRels.values()].find((r) => r.type === 'slideLayout')?.target;
    const layout = await layoutInfo(layoutPart);
    const look = new SlideLook(deckLook, slide, slideRels, await deckLook.layout(layoutPart), number);
    const shapes = await readShapes(path(slide, 'cSld', 'spTree'), {
      slide: number,
      layoutTypes: layout.types,
      rels: slideRels,
      warnings,
      xml,
      partRels: rels,
      bytes: bytesOf,
      assets,
      look,
    });
    const title = shapes.find((s) => s.kind === 'title');
    const titleText = title ? plain(title.paragraphs.map((p) => p.html).join(' ')) : '';
    const included = (!hidden || !!options.includeHidden) && (!range.slides || range.slides.has(number));
    const info: PptxSlideInfo = { number, title: titleText || undefined, hidden, included, layout: layout.name, shapes: shapes.flatMap((s) => (s.info ? [s.info] : [])) };
    slidesInfo.push(info);
    if (!included) continue;
    const keys: string[] = [];

    const attrs = [`class="${['slide', ...look.sectionClasses()].join(' ')}"`, `data-slide="${number}"`];
    if (layout.name) attrs.push(`data-layout="${escapeHtml(layout.name)}"`);
    // Which deck the slide came from, so a page with slides of several decks can be written into one.
    attrs.push(`data-pptx-deck="${deckId(hash)}"`);
    if (hidden) attrs.push('data-hidden=""');
    const body: string[] = [];
    for (const shape of order(shapes)) body.push(renderShape(shape, keys));
    body.push(look.decorations());
    if (includeNotes) {
      const notesPart = [...slideRels.values()].find((r) => r.type === 'notesSlide')?.target;
      const notes = notesPart ? await readNotes(await xml(notesPart), await rels(notesPart), number) : [];
      const notesKey = notes.find((p) => p.key)?.key;
      if (notes.some((p) => plain(p.html).trim())) body.push(`<aside class="speaker-notes"${notesKey ? ` data-pptx-body="${bodyKey(notesKey)}"` : ''}>${renderParagraphs(notes, 'text', keys)}</aside>`);
    }
    info.keys = keys;
    html.push(`<section ${attrs.join(' ')}>${body.join('')}</section>`);
  }

  if (slideParts.length === 0) warnings.push(`${name} has no slides`);
  else if (html.length === 0) warnings.push('No slides are included (they are hidden or outside the chosen range)');

  const doc = parseHtml(html.join('\n'), { fileName: options.fileName, origin: 'pptx' });
  doc.meta.title = slidesInfo.find((s) => s.included && s.title)?.title ?? doc.meta.title;
  doc.meta.warnings.push(...warnings);
  doc.assets = assets;
  if (mode === 'slides') {
    if (layoutMode === 'flow' && (options.slideStyles ?? true)) doc.meta.styles.push(SLIDE_CSS);
    if (lookMode) doc.meta.styles.push(deckLook.css());
    if (lookMode === 'slide' && fitText) doc.meta.snippetAssets = [...(doc.meta.snippetAssets ?? []), FIT_TEXT];
  } else {
    // Text modes: the same reading order, without the markup (and without the keys: such a deck is not written back).
    doc.tree = flattenSlides(doc.tree, { images: mode === 'textImages', breaks: options.slideBreaks ?? true });
    if (mode === 'text') doc.assets = {};
    else {
      const used = new Set(collectSrcs(doc.tree));
      doc.assets = Object.fromEntries(Object.entries(assets).filter(([id]) => used.has(`asset:${id}`)));
    }
    for (const s of slidesInfo) delete s.keys;
  }
  doc.meta.pptx = { slideCount: slideParts.length, slides: slidesInfo, slideSize, mode, ...(mode === 'slides' && { layout: layoutMode }), includeNotes, source: { name: options.fileName ?? 'deck.pptx', hash } };
  return doc;
}

/** The content on a slide (groups read through), with each shape's position for reading order. */
async function readShapes(tree: XmlElement | undefined, ctx: SlideContext): Promise<Shape[]> {
  const shapes: Shape[] = [];
  const { look } = ctx;
  const drawn = look.mode === 'slide';
  // Shapes in groups have the group's own coordinates: `place` maps them to the slide's.
  type Place = (b: Box) => Box;
  const visit = async (container: XmlElement | undefined, place: Place) => {
    for (const el of kids(container)) {
      const props = kid(kids(el).find((k) => k.localName.startsWith('nv')), 'cNvPr');
      const id = attr(props, 'id') ?? '';
      const key = `${ctx.slide}/${id}`;
      const ownXfrm = el.localName === 'graphicFrame' ? kid(el, 'xfrm') : path(el, 'spPr', 'xfrm');
      const phEl = path(kids(el).find((k) => k.localName.startsWith('nv')), 'nvPr', 'ph');
      const phType = phEl ? (attr(phEl, 'type') ?? ctx.layoutTypes.get(attr(phEl, 'idx') ?? '') ?? 'body') : undefined;
      // A placeholder without a position of its own sits where its layout (or master) puts it.
      const xfrm = ownXfrm ?? (phEl ? look.inheritedXfrm(phEl, phType) : undefined);
      const box = place(boxOf(xfrm));
      const turns = flipsOf(xfrm);
      const info = (kind: PptxShapeInfo['kind'], ph?: XmlElement, type?: string): PptxShapeInfo => ({
        key,
        kind,
        ...(attr(props, 'name') && { name: attr(props, 'name') }),
        ...(ph && { placeholder: { ...(type && { type }), ...(attr(ph, 'idx') && { idx: attr(ph, 'idx') }) } }),
        ...box,
        ...(turns.rot && { rot: turns.rot }),
      });
      const deco = (opts: { text?: boolean } = {}) => {
        if (!drawn) return;
        const html = look.decoration(el, box, look.nextZ(), ctx.rels, { ...turns, ...opts });
        if (html) shapes.push({ kind: 'deco', y: Infinity, x: 0, paragraphs: [], html });
      };
      switch (el.localName) {
        case 'grpSp':
          await visit(el, groupPlace(el, place));
          break;
        case 'cxnSp':
          deco();
          break;
        case 'sp': {
          const ph = phEl;
          const type = phType;
          // Footers, dates and slide numbers are not content: as on the slide, they are drawn (their text by CSS).
          if (type && SKIPPED_PLACEHOLDERS.has(type)) {
            deco();
            break;
          }
          const txBody = kid(el, 'txBody');
          const kind: Shape['kind'] =
            type === 'title' || type === 'ctrTitle' ? 'title' : type === 'subTitle' ? 'subtitle' : type ? 'body' : 'text';
          const hasText = !!txBody && kids(txBody, 'p').some((p) => descendants(p, 't').some((t) => (t.textContent ?? '').trim()));
          if (!hasText) {
            deco({ text: false });
            break;
          }
          const shapeLook = look.textShape(el, ph, type, box, turns);
          const paragraphs = readParagraphs(txBody!, kind === 'body', ctx.rels, key, shapeLook.styler);
          if (!paragraphs.some((p) => plain(p.html).trim())) break;
          if (look.overflows(shapeLook, paragraphs.map((p) => ({ text: plain(p.html), style: p.style })))) {
            ctx.warnings.push(`Slide ${ctx.slide}: the text in “${attr(props, 'name') ?? 'a text box'}” may not fit its box${look.deck.fit ? ' (the page shrinks it to fit)' : ''}`);
          }
          shapes.push({ kind, centred: type === 'ctrTitle', ...position(ownXfrm), paragraphs, info: info(kind, ph, type), look: shapeLook });
          break;
        }
        case 'pic': {
          const html = await readPicture(el, ctx);
          if (html) {
            const media = html.startsWith('<figure class="slide-media"');
            const boxClass = look.blockShape(el, media ? 'media' : 'picture', box, turns);
            shapes.push({ kind: 'block', placeholder: !!phEl, ...position(ownXfrm), paragraphs: [], html: withClass(withShapeKey(html, key), boxClass), info: info(media ? 'media' : 'picture', phEl, attr(phEl, 'type')) });
          }
          break;
        }
        case 'graphicFrame': {
          const html = await readGraphicFrame(el, ctx, key);
          const data = path(el, 'graphic', 'graphicData');
          const uri = attr(data, 'uri') ?? '';
          const kind: PptxShapeInfo['kind'] = kid(data, 'tbl') ? 'table' : uri.endsWith('/chart') ? 'chart' : uri.endsWith('/diagram') ? 'smartart' : 'other';
          if (html) {
            // SmartArt as on the slide: drawn from its saved drawing, when the deck has one.
            const drawing = kind === 'smartart' && look.deck.mode === 'slide' ? await smartArtDrawing(data, ctx) : undefined;
            const boxClass = [look.blockShape(el, kind, box, turns), drawing ? 'pptx-drawn' : undefined].filter(Boolean).join(' ');
            shapes.push({ kind: 'block', placeholder: !!phEl, ...position(ownXfrm), paragraphs: [], html: withClass(withShapeKey(html, key), boxClass), info: info(kind, phEl, attr(phEl, 'type')) });
            if (drawing) shapes.push({ kind: 'deco', y: Infinity, x: 0, paragraphs: [], html: look.smartArtDrawing(drawing.root, box, drawing.rels) });
          } else if (kind === 'smartart') ctx.warnings.push(`Slide ${ctx.slide}: SmartArt has no text and was left out`);
          break;
        }
        default:
          break;
      }
    }
  };
  await visit(tree, (b) => b);
  return shapes;
}

/** Add classes to a block's outer element. */
function withClass(html: string, cls: string | undefined): string {
  if (!cls) return html;
  const m = /^<(\w+)([^>]*)>/.exec(html);
  if (!m) return html;
  const attrs = /\sclass="([^"]*)"/.test(m[2]) ? m[2].replace(/\sclass="([^"]*)"/, (_, c) => ` class="${c} ${cls}"`) : `${m[2]} class="${cls}"`;
  return `<${m[1]}${attrs}>${html.slice(m[0].length)}`;
}

const position = (xfrm: XmlElement | undefined) => {
  const off = kid(xfrm, 'off');
  return { x: Number(attr(off, 'x') ?? 0), y: Number(attr(off, 'y') ?? 0) };
};

/** Mark a block's outer element with the shape it came from. */
const withShapeKey = (html: string, key: string) => html.replace(/^<(\w+)/, `<$1 data-pptx-shape="${key}"`);

/** A picture: stored as an asset (once per image), with its alt text, size and link. */
async function readPicture(pic: XmlElement, ctx: SlideContext): Promise<string | undefined> {
  const props = path(pic, 'nvPicPr', 'cNvPr');
  const nvPr = path(pic, 'nvPicPr', 'nvPr');
  if (kid(nvPr, 'videoFile') || kid(nvPr, 'audioFile') || kid(nvPr, 'quickTimeFile') || descendants(path(nvPr, 'extLst'), 'media').length) return readMedia(pic, nvPr, ctx);
  const rel = ctx.rels.get(relId(path(pic, 'blipFill', 'blip'), 'embed') ?? '');
  if (!rel || rel.external) {
    ctx.warnings.push(`Slide ${ctx.slide}: a picture ${rel?.external ? 'linked from outside the file' : 'without image data'} was left out`);
    return undefined;
  }
  const ext = rel.target.split('.').pop()?.toLowerCase() ?? '';
  const type = PICTURE_TYPES[ext];
  if (!type) {
    ctx.warnings.push(`Slide ${ctx.slide}: a .${ext} picture was left out (browsers cannot show ${ext.toUpperCase()} images)`);
    return undefined;
  }
  const data = await ctx.bytes(rel.target);
  if (!data) {
    ctx.warnings.push(`Slide ${ctx.slide}: a picture's file is missing from the deck`);
    return undefined;
  }
  const id = `pptx-${hashBytes(data)}`;
  ctx.assets[id] ??= { id, contentType: type, base64: toBase64(data) };
  const alt = attr(props, 'descr') ?? attr(props, 'title') ?? '';
  const cx = Number(attr(path(pic, 'spPr', 'xfrm', 'ext'), 'cx') ?? 0);
  const width = cx > 0 ? ` width="${Math.round(cx / EMU_PER_PX)}"` : '';
  let img = `<img src="asset:${id}" alt="${escapeHtml(alt)}"${width}>`;
  const link = ctx.rels.get(relId(kid(props, 'hlinkClick')) ?? '');
  if (link?.external && /^(https?:|mailto:)/i.test(link.target)) img = `<a href="${escapeHtml(link.target)}">${img}</a>`;
  return `<figure class="slide-picture">${img}</figure>`;
}

const MEDIA_TYPES: Record<string, string> = {
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', ogv: 'video/ogg',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', aac: 'audio/aac',
};

/**
 * A video or sound (PowerPoint L7): an HTML `<video>` / `<audio>` with its file as an asset (once per file) and the
 * picture PowerPoint shows before it plays as the poster. Linked from the web: played from its address. The deck keeps
 * it as it is when written back.
 */
async function readMedia(pic: XmlElement, nvPr: XmlElement | undefined, ctx: SlideContext): Promise<string | undefined> {
  const media = descendants(path(nvPr, 'extLst'), 'media')[0];
  const file = kid(nvPr, 'videoFile') ?? kid(nvPr, 'audioFile') ?? kid(nvPr, 'quickTimeFile');
  const rel = ctx.rels.get(relId(media, 'embed') ?? '') ?? ctx.rels.get(relId(file, 'link') ?? '');
  const ext = rel?.target.split(/[?#]/)[0].split('.').pop()?.toLowerCase() ?? '';
  const audio = file?.localName === 'audioFile' || (MEDIA_TYPES[ext] ?? '').startsWith('audio/');
  const what = audio ? 'sound' : 'video';
  let src: string | undefined;
  if (rel?.external) {
    if (/^https?:/i.test(rel.target)) src = rel.target;
    else {
      ctx.warnings.push(`Slide ${ctx.slide}: a ${what} linked from a file on a computer was left out`);
      return undefined;
    }
  } else if (rel) {
    const type = MEDIA_TYPES[ext];
    if (!type) {
      ctx.warnings.push(`Slide ${ctx.slide}: a .${ext} ${what} was left out (browsers cannot play ${ext.toUpperCase()} files)`);
      return undefined;
    }
    const data = await ctx.bytes(rel.target);
    if (!data) {
      ctx.warnings.push(`Slide ${ctx.slide}: a ${what}'s file is missing from the deck`);
      return undefined;
    }
    const id = `pptx-${hashBytes(data)}`;
    ctx.assets[id] ??= { id, contentType: type, base64: toBase64(data) };
    src = `asset:${id}`;
  } else {
    ctx.warnings.push(`Slide ${ctx.slide}: a ${what} without its file was left out`);
    return undefined;
  }
  // The picture shown before it plays.
  let poster = '';
  const blip = ctx.rels.get(relId(path(pic, 'blipFill', 'blip'), 'embed') ?? '');
  const posterType = blip && !blip.external ? PICTURE_TYPES[blip.target.split('.').pop()?.toLowerCase() ?? ''] : undefined;
  const posterData = posterType ? await ctx.bytes(blip!.target) : undefined;
  if (posterType && posterData) {
    const id = `pptx-${hashBytes(posterData)}`;
    ctx.assets[id] ??= { id, contentType: posterType, base64: toBase64(posterData) };
    poster = ` poster="asset:${id}"`;
  }
  const props = path(pic, 'nvPicPr', 'cNvPr');
  const label = attr(props, 'descr') || attr(props, 'title');
  const aria = label ? ` aria-label="${escapeHtml(label)}"` : '';
  return audio
    ? `<figure class="slide-media"><audio src="${escapeHtml(src)}" controls${aria}></audio></figure>`
    : `<figure class="slide-media"><video src="${escapeHtml(src)}" controls playsinline preload="metadata"${poster}${aria}></video></figure>`;
}

/** Tables, charts (as a table of their data), SmartArt (as a list); other objects are reported. */
async function readGraphicFrame(frame: XmlElement, ctx: SlideContext, key: string): Promise<string | undefined> {
  const data = path(frame, 'graphic', 'graphicData');
  const uri = attr(data, 'uri') ?? '';
  if (kid(data, 'tbl')) return renderTable(kid(data, 'tbl')!, ctx.rels, key, ctx.look.table(kid(data, 'tbl')!));
  if (uri.endsWith('/chart')) {
    const part = ctx.rels.get(relId(kid(data, 'chart')) ?? '')?.target;
    const chart = part ? await ctx.xml(part) : undefined;
    const ext = path(frame, 'xfrm', 'ext');
    const size = { cx: Number(attr(ext, 'cx') ?? 0) || 6096000, cy: Number(attr(ext, 'cy') ?? 0) || 3429000 };
    const html = chart ? renderChart(chart, { size, palette: ctx.look.accents(), drawn: ctx.look.deck.mode === 'slide' }) : undefined;
    if (!html) ctx.warnings.push(`Slide ${ctx.slide}: a chart could not be read and was left out`);
    return html;
  }
  if (uri.endsWith('/diagram')) {
    const part = ctx.rels.get(relId(kid(data, 'relIds'), 'dm') ?? '')?.target;
    const model = part ? await ctx.xml(part) : undefined;
    const html = model ? renderSmartArt(model, part ? await ctx.partRels(part) : new Map()) : undefined;
    if (html && ctx.look.deck.mode !== 'slide') ctx.warnings.push(`Slide ${ctx.slide}: SmartArt is shown as a list of its text`);
    return html;
  }
  ctx.warnings.push(`Slide ${ctx.slide}: an embedded object was left out`);
  return undefined;
}

/** SmartArt's saved drawing (the shapes PowerPoint drew last), found from its data part, with its relationships. */
async function smartArtDrawing(data: XmlElement | undefined, ctx: SlideContext): Promise<{ root: XmlElement; rels: Map<string, Rel> } | undefined> {
  const modelPart = ctx.rels.get(relId(kid(data, 'relIds'), 'dm') ?? '')?.target;
  const model = modelPart ? await ctx.xml(modelPart) : undefined;
  const ext = descendants(kid(model, 'extLst'), 'dataModelExt')[0];
  const byId = ctx.rels.get(attr(ext, 'relId') ?? '');
  const drawings = [...ctx.rels.values()].filter((r) => r.type === 'diagramDrawing');
  const part = (byId?.type === 'diagramDrawing' ? byId : drawings.length === 1 ? drawings[0] : undefined)?.target;
  const root = part ? await ctx.xml(part) : undefined;
  if (!part || !root) {
    ctx.warnings.push(`Slide ${ctx.slide}: SmartArt has no saved drawing, so it is shown as a list of its text`);
    return undefined;
  }
  return { root, rels: await ctx.partRels(part) };
}

interface TableLook {
  styler?: Styler;
  cell?: (tc: XmlElement, row: number, header: boolean) => string | undefined;
}

function cellContent(tc: XmlElement, rels: Map<string, Rel>, cellKey: string, look: TableLook, cellClass: string | undefined): { attrs: string; html: string } {
  const paragraphs = readParagraphs(kid(tc, 'txBody') ?? tc, false, rels, cellKey, look.styler).filter((p) => plain(p.html).trim());
  const classAttr = (...cls: (string | undefined)[]) => (cls.some(Boolean) ? ` class="${cls.filter(Boolean).join(' ')}"` : '');
  // One plain paragraph goes straight into the cell (which then holds its key); more keep their paragraphs and lists.
  if (paragraphs.length === 1 && paragraphs[0].list === 'none') {
    return { attrs: `${classAttr(cellClass, look.styler?.paraClass(paragraphs[0].style, { noMargins: true }))} data-pptx="${paragraphs[0].key}"`, html: paragraphs[0].html };
  }
  return { attrs: classAttr(cellClass), html: renderParagraphs(paragraphs, 'text', undefined, look.styler) };
}

/** A table, with merged cells as colspan / rowspan and the first row as headers when the table says so. */
function renderTable(tbl: XmlElement, rels: Map<string, Rel>, key: string, look: TableLook = {}): string {
  const header = attr(kid(tbl, 'tblPr'), 'firstRow') === '1';
  const rows = kids(tbl, 'tr').map((tr, r) => {
    const th = header && r === 0;
    const cells = kids(tr, 'tc')
      .map((tc, c) => ({ tc, c }))
      // Cells covered by a merged cell are listed too, marked hMerge / vMerge: they are not separate cells.
      .filter(({ tc }) => attr(tc, 'hMerge') !== '1' && attr(tc, 'vMerge') !== '1')
      .map(({ tc, c }) => {
        const span = [
          Number(attr(tc, 'gridSpan') ?? 1) > 1 ? ` colspan="${attr(tc, 'gridSpan')}"` : '',
          Number(attr(tc, 'rowSpan') ?? 1) > 1 ? ` rowspan="${attr(tc, 'rowSpan')}"` : '',
        ].join('');
        const tag = th ? 'th' : 'td';
        const cell = cellContent(tc, rels, `${key}/${r},${c}`, look, look.cell?.(tc, r, th));
        return `<${tag}${span}${cell.attrs}>${cell.html}</${tag}>`;
      });
    return `<tr>${cells.join('')}</tr>`;
  });
  const [first, ...rest] = rows;
  return header
    ? `<table><thead>${first ?? ''}</thead><tbody>${rest.join('')}</tbody></table>`
    : `<table><tbody>${rows.join('')}</tbody></table>`;
}

const texts = (el: XmlElement | undefined) => descendants(el, 't').map((t) => t.textContent ?? '').join('');

/** A chart's title and cached data (categories × series) as a table. */
/**
 * A chart: drawn from its cached data (an SVG picture as a CSS background, so its labels are not text), with a table
 * of the data and its title as the caption (the page's text, for selectors and screen readers).
 */
function renderChart(chartSpace: XmlElement, opts: { size: { cx: number; cy: number }; palette: string[]; drawn: boolean }): string | undefined {
  const chart = kid(chartSpace, 'chart');
  const title = texts(kid(chart, 'title')).trim();
  const series = descendants(kid(chart, 'plotArea'), 'ser');
  if (series.length === 0) return title ? `<figure class="slide-chart"><figcaption>${escapeHtml(title)}</figcaption></figure>` : undefined;
  const points = (el: XmlElement | undefined) => {
    const out = new Map<number, string>();
    for (const pt of descendants(el, 'pt')) out.set(Number(attr(pt, 'idx') ?? 0), kid(pt, 'v')?.textContent ?? '');
    return out;
  };
  const names = series.map((ser, i) => descendants(kid(ser, 'tx'), 'v')[0]?.textContent ?? `Series ${i + 1}`);
  const cats = points(kid(series[0], 'cat'));
  const values = series.map((ser) => points(kid(ser, 'val') ?? kid(ser, 'yVal')));
  const count = Math.max(cats.size, ...values.map((v) => (v.size ? Math.max(...v.keys()) + 1 : 0)));
  const rows = Array.from({ length: count }, (_, i) =>
    `<tr><th>${escapeHtml(cats.get(i) ?? String(i + 1))}</th>${values.map((v) => `<td>${escapeHtml(v.get(i) ?? '')}</td>`).join('')}</tr>`,
  );
  const data = readChart(chartSpace);
  let drawing = '';
  if (data) {
    const width = 640;
    const height = Math.round((width * opts.size.cy) / opts.size.cx);
    const palette = opts.palette.length ? opts.palette : ['#4472c4', '#ed7d31', '#a5a5a5', '#ffc000', '#5b9bd5', '#70ad47'];
    const uri = svgDataUri(chartSvg(data, width, height, palette, opts.drawn));
    drawing = `<div class="slide-chart-drawing" role="img" aria-label="${escapeHtml(title ? `Chart: ${title}` : 'Chart')}" style="aspect-ratio:${width} / ${height};max-width:100%;background:url(${uri}) center / contain no-repeat"></div>`;
  }
  return (
    `<figure class="slide-chart">${drawing}<table><thead><tr><th></th>${names.map((n) => `<th>${escapeHtml(n)}</th>`).join('')}</tr></thead>` +
    `<tbody>${rows.join('')}</tbody></table>${title ? `<figcaption>${escapeHtml(title)}</figcaption>` : ''}</figure>`
  );
}

/** SmartArt's text, nested as the diagram's own hierarchy (its "parent of" connections). */
function renderSmartArt(model: XmlElement, rels: Map<string, Rel>): string | undefined {
  const pts = kids(kid(model, 'ptLst'), 'pt');
  const textOf = new Map<string, string>();
  let root: string | undefined;
  for (const pt of pts) {
    const type = attr(pt, 'type') ?? 'node';
    const id = attr(pt, 'modelId') ?? '';
    if (type === 'doc') root = id;
    if (type !== 'node' && type !== 'asst') continue;
    const html = readParagraphs(kid(pt, 't') ?? pt, false, rels)
      .map((p) => p.html)
      .filter((h) => plain(h).trim())
      .join('<br>');
    textOf.set(id, html);
  }
  const children = new Map<string, { id: string; ord: number }[]>();
  for (const cxn of kids(kid(model, 'cxnLst'), 'cxn')) {
    if ((attr(cxn, 'type') ?? 'parOf') !== 'parOf') continue;
    const src = attr(cxn, 'srcId') ?? '';
    children.set(src, [...(children.get(src) ?? []), { id: attr(cxn, 'destId') ?? '', ord: Number(attr(cxn, 'srcOrd') ?? 0) }]);
  }
  const list = (parent: string, depth: number): string => {
    if (depth > 20) return '';
    const items = (children.get(parent) ?? [])
      .sort((a, b) => a.ord - b.ord)
      .filter((c) => textOf.has(c.id))
      .map((c) => {
        const inner = list(c.id, depth + 1);
        return textOf.get(c.id) || inner ? `<li>${textOf.get(c.id) ?? ''}${inner}</li>` : '';
      })
      .filter(Boolean);
    return items.length ? `<ul>${items.join('')}</ul>` : '';
  };
  const html = root ? list(root, 0) : '';
  // No hierarchy to follow: every text in order.
  const flat = [...textOf.values()].filter((h) => plain(h).trim());
  if (html) return `<div class="slide-smartart">${html}</div>`;
  return flat.length ? `<div class="slide-smartart"><ul>${flat.map((h) => `<li>${h}</li>`).join('')}</ul></div>` : undefined;
}

/** Title first, then the other placeholders, then other shapes; each group top to bottom, left to right. */
function order(shapes: Shape[]): Shape[] {
  const rank = (s: Shape) => (s.kind === 'deco' ? 3 : s.kind === 'title' ? 0 : s.kind === 'subtitle' || s.kind === 'body' || s.placeholder ? 1 : 2);
  return [...shapes].sort((a, b) => rank(a) - rank(b) || a.y - b.y || a.x - b.x);
}

function readParagraphs(txBody: XmlElement, bulletsByDefault: boolean, slideRels: Map<string, Rel>, keyPrefix?: string, styler?: Styler): Paragraph[] {
  return kids(txBody, 'p').map((p, index) => {
    const pPr = kid(p, 'pPr');
    const level = Math.min(8, Number(attr(pPr, 'lvl') ?? 0));
    const style = styler?.para(pPr, level);
    const list: Paragraph['list'] = kid(pPr, 'buAutoNum')
      ? 'number'
      : kid(pPr, 'buChar') || kid(pPr, 'buBlip')
        ? 'bullet'
        : kid(pPr, 'buNone')
          ? 'none'
          : bulletsByDefault
            ? 'bullet'
            : 'none';
    const parts: string[] = [];
    for (const r of kids(p)) {
      if (r.localName === 'br') parts.push('<br>');
      else if (r.localName === 'r' || r.localName === 'fld') parts.push(renderRun(r, slideRels, style && styler?.run(kid(r, 'rPr'), style)));
    }
    return { level, list, html: parts.join(''), ...(keyPrefix && { key: `${keyPrefix}/${index}` }), ...(style && { style }) };
  });
}

function renderRun(r: XmlElement, slideRels: Map<string, Rel>, cls?: string): string {
  const text = kids(r, 't').map((t) => t.textContent ?? '').join('');
  if (!text) return '';
  let out = escapeHtml(text);
  const rPr = kid(r, 'rPr');
  const on = (name: string) => {
    const v = attr(rPr, name);
    return v === '1' || v === 'true';
  };
  if (attr(rPr, 'baseline') && Number(attr(rPr, 'baseline')) > 0) out = `<sup>${out}</sup>`;
  else if (attr(rPr, 'baseline') && Number(attr(rPr, 'baseline')) < 0) out = `<sub>${out}</sub>`;
  // Links are underlined anyway (and PowerPoint marks them so); <u> only for other text.
  if (attr(rPr, 'u') && attr(rPr, 'u') !== 'none' && !kid(rPr, 'hlinkClick')) out = `<u>${out}</u>`;
  if (attr(rPr, 'strike') && attr(rPr, 'strike') !== 'noStrike') out = `<s>${out}</s>`;
  if (on('i')) out = `<em>${out}</em>`;
  if (on('b')) out = `<strong>${out}</strong>`;
  // The run's own look (font, size, colour) where it differs from its paragraph's.
  if (cls) out = `<span class="${cls}">${out}</span>`;
  const linkId = relId(kid(rPr, 'hlinkClick'));
  const link = linkId ? slideRels.get(linkId) : undefined;
  // Only links to web pages and e-mail addresses; links to other slides or files are left as text.
  if (link?.external && /^(https?:|mailto:)/i.test(link.target)) out = `<a href="${escapeHtml(link.target)}">${out}</a>`;
  return out;
}

const plain = (html: string) => html.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

function renderShape(shape: Shape, keys: string[]): string {
  if (shape.kind === 'deco') return shape.html ?? '';
  if (shape.kind === 'block') {
    for (const m of (shape.html ?? '').matchAll(/data-pptx="([^"]+)"/g)) keys.push(m[1]);
    return shape.html ?? '';
  }
  if (shape.kind === 'title') {
    const tag = shape.centred ? 'h1' : 'h2';
    const lines = shape.paragraphs.filter((p) => plain(p.html).trim());
    const lineKeys = lines.flatMap((p) => (p.key ? [p.key] : []));
    keys.push(...lineKeys);
    // Each line of the title is a paragraph of its own in the deck: their keys in order, one per line.
    const cls = [shape.look?.box, shape.look?.styler?.paraClass(lines[0]?.style, { noMargins: true })].filter(Boolean).join(' ');
    return `<${tag}${cls ? ` class="${cls}"` : ''}${lineKeys.length ? ` data-pptx="${lineKeys.join(' ')}"` : ''}>${lines.map((p) => p.html).join('<br>')}</${tag}>`;
  }
  const inner = renderParagraphs(shape.paragraphs, shape.kind === 'subtitle' ? 'subtitle' : 'text', keys, shape.look?.styler);
  // As on the slide: the shape's paragraphs in one box.
  const key = shape.paragraphs.find((p) => p.key)?.key;
  return shape.look?.box ? `<div class="${shape.look.box}"${key ? ` data-pptx-body="${bodyKey(key)}"` : ''}>${inner}</div>` : inner;
}

/** The text body a paragraph key belongs to: "3/7/2" → "3/7" (a table cell's "3/7/0,1/2" → "3/7/0,1"). */
const bodyKey = (key: string) => key.slice(0, key.lastIndexOf('/'));

/** Paragraphs as <p>, and runs of list paragraphs as nested <ul> / <ol> by level. */
function renderParagraphs(paragraphs: Paragraph[], kind: 'text' | 'subtitle', keys?: string[], styler?: Styler): string {
  const out: string[] = [];
  const keyAttr = (p: Paragraph) => {
    if (!p.key) return '';
    keys?.push(p.key);
    return ` data-pptx="${p.key}"`;
  };
  const classAttr = (...cls: (string | undefined)[]) => (cls.some(Boolean) ? ` class="${cls.filter(Boolean).join(' ')}"` : '');
  // A list says which text body it belongs to, so text that takes the place of its items (e.g. filled in by a Fill
  // template node, without keys) is written back into the same shape.
  const bodyAttr = (p: Paragraph) => (p.key ? ` data-pptx-body="${bodyKey(p.key)}"` : '');
  // Open lists, innermost last: each has its tag, its level, the indent of the item it is in, and its current item's.
  const open: { tag: 'ul' | 'ol'; level: number; parentMarL: number; marL: number }[] = [];
  const closeTo = (level: number) => {
    while (open.length && open[open.length - 1].level > level) out.push(`</li></${open.pop()!.tag}>`);
  };
  for (const p of paragraphs) {
    if (!plain(p.html).trim()) continue;
    if (p.list === 'none') {
      closeTo(-1);
      const cls = styler?.paraClass(p.style);
      out.push(kind === 'subtitle' ? `<p${classAttr('subtitle', cls)}${keyAttr(p)}>${p.html}</p>` : `<p${classAttr(cls)}${keyAttr(p)}>${p.html}</p>`);
      continue;
    }
    const tag = p.list === 'number' ? 'ol' : 'ul';
    closeTo(p.level);
    const top = open[open.length - 1];
    if (top && top.level === p.level && top.tag !== tag) {
      out.push(`</li></${open.pop()!.tag}>`);
    }
    const current = open[open.length - 1];
    const marL = p.style?.marL ?? 0;
    if (current && current.level === p.level) {
      current.marL = marL;
      out.push(`</li><li${classAttr(styler?.paraClass(p.style, { list: true, parentMarL: current.parentMarL }))}${keyAttr(p)}>${p.html}`);
    } else {
      // A deeper level (or the first item): a new list, inside the open item when there is one.
      const parentMarL = current?.marL ?? 0;
      out.push(`<${tag}${bodyAttr(p)}><li${classAttr(styler?.paraClass(p.style, { list: true, parentMarL }))}${keyAttr(p)}>${p.html}`);
      open.push({ tag, level: p.level, parentMarL, marL });
    }
  }
  closeTo(-1);
  return out.join('');
}

async function readNotes(notes: XmlElement | undefined, notesRels: Map<string, Rel>, slide: number): Promise<Paragraph[]> {
  if (!notes) return [];
  const out: Paragraph[] = [];
  for (const sp of descendants(path(notes, 'cSld', 'spTree'), 'sp')) {
    const type = attr(path(sp, 'nvSpPr', 'nvPr', 'ph'), 'type');
    if (type !== 'body') continue;
    const txBody = kid(sp, 'txBody');
    // Notes paragraphs: "<slide>/n<shape id>/<paragraph>".
    if (txBody) out.push(...readParagraphs(txBody, false, notesRels, `${slide}/n${attr(path(sp, 'nvSpPr', 'cNvPr'), 'id') ?? ''}`));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Text modes: the slides' content without the markup, in the same reading order.

const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const classes = (el: HastElement) => (Array.isArray(el.properties.className) ? el.properties.className.map(String) : []);

/** An element's text, with line breaks as spaces and whitespace collapsed. `skip`: child elements to leave out. */
function lineOf(el: HastElement, skip: (e: HastElement) => boolean = () => false): string {
  const parts: string[] = [];
  const walk = (n: ElementContent) => {
    if (n.type === 'text') parts.push(n.value);
    else if (n.type === 'element') {
      if (n.tagName === 'br') parts.push(' ');
      else if (!skip(n)) n.children.forEach(walk);
    }
  };
  el.children.forEach(walk);
  return parts.join('').replace(/\s+/g, ' ').trim();
}

const element = (tagName: string, properties: HastElement['properties'], children: ElementContent[] = []): HastElement => ({ type: 'element', tagName, properties, children });
const paragraph = (text: string): HastElement[] => (text ? [element('p', {}, [{ type: 'text', value: text }])] : []);

function flattenSlides(tree: Root, opts: { images: boolean; breaks: boolean }): Root {
  const flat = (n: ElementContent): HastElement[] => {
    if (n.type !== 'element') return [];
    const tag = n.tagName;
    const cls = classes(n);
    if (HEADINGS.has(tag)) {
      const text = lineOf(n);
      return text ? [opts.breaks ? element('h2', {}, [{ type: 'text', value: text }]) : element('p', {}, [{ type: 'text', value: text }])] : [];
    }
    if (tag === 'p') return paragraph(lineOf(n));
    if (tag === 'li') return [...paragraph(lineOf(n, (e) => e.tagName === 'ul' || e.tagName === 'ol')), ...n.children.flatMap((c) => (c.type === 'element' && (c.tagName === 'ul' || c.tagName === 'ol') ? flat(c) : []))];
    if (tag === 'tr') {
      const cells = n.children.flatMap((c) => (c.type === 'element' && (c.tagName === 'td' || c.tagName === 'th') ? [lineOf(c)] : [])).filter(Boolean);
      return paragraph(cells.join(' · '));
    }
    if (tag === 'figure' && cls.includes('slide-chart')) {
      const caption = n.children.find((c): c is HastElement => c.type === 'element' && c.tagName === 'figcaption');
      return caption ? paragraph(lineOf(caption)) : [];
    }
    if (tag === 'img') {
      if (!opts.images) return [];
      const { src, alt, width } = n.properties;
      return [element('img', { src, alt: alt ?? '', ...(width !== undefined && { width }) })];
    }
    if (tag === 'aside' && cls.includes('speaker-notes')) {
      const inner = n.children.flatMap(flat);
      return inner.length ? [element('aside', { className: ['speaker-notes'] }, inner)] : [];
    }
    return n.children.flatMap(flat);
  };
  const out: ElementContent[] = [];
  for (const node of tree.children) {
    if (node.type !== 'element') continue;
    if (node.tagName === 'section' && classes(node).includes('slide')) {
      const inner = node.children.flatMap(flat);
      if (opts.breaks) {
        const { dataSlide, dataHidden } = node.properties;
        out.push(element('section', { className: ['slide'], dataSlide, ...(dataHidden !== undefined && { dataHidden }) }, inner), { type: 'text', value: '\n' });
      } else out.push(...inner);
    } else out.push(...flat(node));
  }
  return { type: 'root', children: out };
}

function collectSrcs(tree: Root): string[] {
  const out: string[] = [];
  const walk = (n: Root | ElementContent) => {
    if (n.type === 'element' && n.tagName === 'img' && typeof n.properties.src === 'string') out.push(n.properties.src);
    if ('children' in n) (n.children as ElementContent[]).forEach(walk);
  };
  walk(tree);
  return out;
}
