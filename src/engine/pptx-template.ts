// New decks from a slide template (PowerPoint L6): any document (Word, HTML, JSON, a deck) becomes the slides of a
// template .pptx / .potx. The document is split into slides as for the slide deck Output (its `section.slide`s, else
// a slide at each top-level h1 / h2); each slide gets one of the template's layouts (title, section, title and
// content, picture with caption: by the layout's type, or by name when the slide came from a deck), its title and
// text go into the layout's placeholders, pictures and tables are placed in the content area, and speaker notes go
// on a notes page. The template's own slides are left out; its masters, layouts, theme and notes master are kept.
import type { Element as HastElement, ElementContent } from 'hast';
import { addNotesPage, addRel, ContentTypes, CONTENT_TYPES, escapeXml, freePart, openPackage, PKG_NS, PPTX_MIME, relList, removePart, root, XMLNS, type Package } from './pptx-package';
import { segmentsOf, type Segment } from './pptx-export';
import { attr, boxOf, descendants, fromBase64, kid, kids, path, relsPathOf, type Box, type XmlElement } from './pptx-xml';
import { toSlideDeck } from './slide-deck';
import type { CmsDocument } from './types';

type XmlDocument = Document;

export interface TemplateDeckResult {
  data: Uint8Array;
  warnings: string[];
  slides: number;
  /** How many slides use each layout, by the layout's name. */
  layouts: Record<string, number>;
  /** Pictures and tables placed. */
  pictures: number;
  tables: number;
}

// ---------------------------------------------------------------------------------------------
// The document side: what each slide holds

interface Para {
  segs: Segment[];
  level: number;
  bullet: 'none' | 'bullet' | 'number';
  bold?: boolean;
}
interface Picture {
  kind: 'picture';
  bytes: Uint8Array;
  ext: string;
  contentType: string;
  width: number;
  height: number;
  alt: string;
}
interface TableCell {
  paras: Segment[][];
  header: boolean;
  colspan: number;
  rowspan: number;
}
interface Table {
  kind: 'table';
  rows: TableCell[][];
}
type Block = Picture | Table;

export interface SlideModel {
  title?: Segment[];
  titleTag?: string;
  body: Para[];
  blocks: Block[];
  notes: Para[];
  /** The layout the slide had in the deck it came from (matched by name first). */
  layoutName?: string;
}

const classes = (el: HastElement) => (Array.isArray(el.properties.className) ? el.properties.className.map(String) : []);
const BLOCKS = new Set(['p', 'div', 'ul', 'ol', 'table', 'figure', 'section', 'article', 'aside', 'header', 'footer', 'main', 'nav', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'dl', 'details', 'summary', 'figcaption', 'hr', 'video', 'audio', 'iframe', 'object', 'embed', 'svg', 'canvas', 'script', 'style', 'template', 'noscript', 'form']);
const SKIP = new Set(['script', 'style', 'template', 'noscript', 'svg', 'canvas', 'hr', 'br', 'form', 'button', 'input', 'select', 'textarea']);
const MEDIA = new Set(['video', 'audio', 'iframe', 'object', 'embed']);
const PICTURE_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/jpg': 'jpeg', 'image/gif': 'gif', 'image/bmp': 'bmp' };

/** Width and height of a PNG, JPEG, GIF or BMP picture (undefined when the bytes are not one). */
export function imageSize(b: Uint8Array): { width: number; height: number } | undefined {
  const be16 = (i: number) => (b[i] << 8) | b[i + 1];
  const be32 = (i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { width: be32(16), height: be32(20) };
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return { width: b[6] | (b[7] << 8), height: b[8] | (b[9] << 8) };
  if (b[0] === 0x42 && b[1] === 0x4d) return { width: b[18] | (b[19] << 8), height: Math.abs((b[22] | (b[23] << 8) | (b[24] << 16) | (b[25] << 24)) >> 0) };
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return undefined;
      const marker = b[i + 1];
      // SOF0..SOF15, except DHT (C4), JPG (C8) and DAC (CC).
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: be16(i + 7), height: be16(i + 5) };
      i += 2 + be16(i + 2);
    }
  }
  return undefined;
}

function pictureOf(img: HastElement, doc: CmsDocument, warn: (m: string) => void): Picture | undefined {
  const src = typeof img.properties.src === 'string' ? img.properties.src : '';
  const alt = typeof img.properties.alt === 'string' ? img.properties.alt : '';
  let contentType = '';
  let bytes: Uint8Array | undefined;
  if (src.startsWith('asset:')) {
    const asset = doc.assets[src.slice(6)];
    if (asset) {
      contentType = asset.contentType;
      bytes = fromBase64(asset.base64);
    }
  } else {
    const m = /^data:([^;,]+);base64,(.*)$/s.exec(src);
    if (m) {
      contentType = m[1];
      bytes = fromBase64(m[2]);
    } else if (/^https?:/i.test(src)) {
      warn('a picture from the web was left out (only pictures in the project go into a .pptx)');
      return undefined;
    }
  }
  if (!bytes) {
    warn('a picture without its image data was left out');
    return undefined;
  }
  const ext = PICTURE_EXT[contentType.toLowerCase()];
  if (!ext) {
    warn(`a ${contentType.split('/')[1]?.toUpperCase() ?? 'picture'} picture was left out (PowerPoint takes PNG, JPEG, GIF and BMP)`);
    return undefined;
  }
  const size = imageSize(bytes) ?? { width: Number(img.properties.width) || 800, height: Number(img.properties.height) || 600 };
  return { kind: 'picture', bytes, ext, contentType, ...size, alt };
}

function tableOf(el: HastElement): Table {
  const rows: TableCell[][] = [];
  const walk = (n: ElementContent, head: boolean) => {
    if (n.type !== 'element') return;
    if (n.tagName === 'tr') {
      rows.push(
        n.children
          .filter((c): c is HastElement => c.type === 'element' && (c.tagName === 'td' || c.tagName === 'th'))
          .map((c) => ({
            paras: cellParas(c),
            header: head || c.tagName === 'th',
            colspan: Math.max(1, Number(c.properties.colSpan) || 1),
            rowspan: Math.max(1, Number(c.properties.rowSpan) || 1),
          })),
      );
      return;
    }
    if (n.tagName === 'table' && n !== el) return;
    n.children.forEach((c) => walk(c, head || n.tagName === 'thead'));
  };
  el.children.forEach((c) => walk(c, false));
  return { kind: 'table', rows: rows.filter((r) => r.length) };
}

function cellParas(cell: HastElement): Segment[][] {
  const out: Segment[][] = [];
  let inline: ElementContent[] = [];
  const flush = () => {
    const segs = segmentsOf(inline);
    if (segs.length) out.push(segs);
    inline = [];
  };
  const walk = (nodes: ElementContent[]) => {
    for (const n of nodes) {
      if (n.type === 'element' && BLOCKS.has(n.tagName)) {
        flush();
        walk(n.children);
        flush();
      } else inline.push(n);
    }
  };
  walk(cell.children);
  flush();
  return out;
}

/** What one slide (a `section.slide`) holds, in the shape a slide needs. */
export function readSlide(section: HastElement, doc: CmsDocument, warn: (m: string) => void): SlideModel {
  const m: SlideModel = { body: [], blocks: [], notes: [], ...(typeof section.properties.dataLayout === 'string' && { layoutName: section.properties.dataLayout }) };
  const target = (notes: boolean) => (notes ? m.notes : m.body);
  const para = (nodes: ElementContent[], notes: boolean, extra: Partial<Para> = {}) => {
    const segs = segmentsOf(nodes);
    if (segs.length) target(notes).push({ segs, level: 0, bullet: 'none', ...extra });
  };
  const pictures = (n: ElementContent, notes: boolean) => {
    if (notes || n.type !== 'element') return;
    if (n.tagName === 'img') {
      const pic = pictureOf(n, doc, warn);
      if (pic) m.blocks.push(pic);
      return;
    }
    n.children.forEach((c) => pictures(c, notes));
  };
  const list = (el: HastElement, level: number, notes: boolean) => {
    for (const li of el.children) {
      if (li.type !== 'element' || li.tagName !== 'li') continue;
      const nested = li.children.filter((c): c is HastElement => c.type === 'element' && (c.tagName === 'ul' || c.tagName === 'ol'));
      const inline = li.children.filter((c) => !nested.includes(c as HastElement)).flatMap((c) => (c.type === 'element' && c.tagName === 'p' ? c.children : [c]));
      const segs = segmentsOf(inline);
      if (segs.length) target(notes).push({ segs, level: Math.min(level, 8), bullet: el.tagName === 'ol' ? 'number' : 'bullet' });
      inline.forEach((c) => pictures(c, notes));
      nested.forEach((c) => list(c, level + 1, notes));
    }
  };
  const children = (nodes: ElementContent[], notes: boolean) => {
    let inline: ElementContent[] = [];
    const flush = () => {
      if (inline.length) para(inline, notes);
      inline.forEach((c) => pictures(c, notes));
      inline = [];
    };
    for (const n of nodes) {
      if (n.type === 'element' && (BLOCKS.has(n.tagName) || n.tagName === 'img')) {
        flush();
        block(n, notes);
      } else if (n.type === 'text' || n.type === 'element') inline.push(n);
    }
    flush();
  };
  const block = (n: HastElement, notes: boolean) => {
    const cls = classes(n);
    if (cls.includes('pptx-deco') || 'dataCmsPreview' in n.properties || SKIP.has(n.tagName)) return;
    const tag = n.tagName;
    if (tag === 'aside' && cls.includes('speaker-notes')) return children(n.children, true);
    if (!notes && !m.title && (tag === 'h1' || tag === 'h2')) {
      m.title = segmentsOf(n.children);
      m.titleTag = tag;
      return;
    }
    if (MEDIA.has(tag)) return warn(`a ${tag === 'audio' ? 'sound' : tag === 'video' ? 'video' : 'web page or object'} was left out`);
    if (/^h[1-6]$/.test(tag)) return para(n.children, notes, { bold: true });
    if (tag === 'ul' || tag === 'ol') return list(n, 0, notes);
    if (tag === 'table') {
      if (!notes) m.blocks.push(tableOf(n));
      return;
    }
    if (tag === 'img') return pictures(n, notes);
    if (tag === 'pre') {
      for (const line of textOf(n).split('\n')) if (line.trim()) target(notes).push({ segs: [{ text: line }], level: 0, bullet: 'none' });
      return;
    }
    if (tag === 'dl') {
      for (const c of n.children) if (c.type === 'element') para(c.children, notes, c.tagName === 'dt' ? { bold: true } : { level: 1 });
      return;
    }
    if (tag === 'p' || tag === 'figcaption' || tag === 'summary') {
      para(n.children, notes);
      n.children.forEach((c) => pictures(c, notes));
      return;
    }
    children(n.children, notes);
  };
  children(section.children, false);
  return m;
}

const textOf = (n: ElementContent): string => (n.type === 'text' ? n.value : n.type === 'element' ? n.children.map(textOf).join('') : '');

// ---------------------------------------------------------------------------------------------
// The template side: its layouts and their placeholders

interface Placeholder {
  type: string;
  idx?: string;
  box?: Box;
}
interface Layout {
  part: string;
  name: string;
  type: string;
  phs: Placeholder[];
}

const TITLES = new Set(['title', 'ctrTitle']);
const CONTENT = new Set(['obj', 'body', 'tx']);
const FURNITURE = new Set(['dt', 'ftr', 'sldNum', 'hdr']);

function placeholders(spTree: XmlElement | undefined, defaultType: string): Placeholder[] {
  const out: Placeholder[] = [];
  for (const sp of [...kids(spTree, 'sp'), ...kids(spTree, 'pic'), ...kids(spTree, 'graphicFrame')]) {
    const nv = kids(sp).find((k) => k.localName.startsWith('nv'));
    const ph = kid(kid(nv, 'nvPr'), 'ph');
    if (!ph) continue;
    const xfrm = kid(kid(sp, 'spPr'), 'xfrm') ?? kid(sp, 'xfrm');
    out.push({ type: attr(ph, 'type') ?? defaultType, idx: attr(ph, 'idx'), ...(xfrm && kid(xfrm, 'ext') && { box: boxOf(xfrm) }) });
  }
  return out;
}

async function readLayouts(pkg: Package, presPart: string, presRels: XmlDocument, pres: XmlElement): Promise<Layout[]> {
  const layouts: Layout[] = [];
  const presRelList = relList(presRels, presPart);
  for (const mid of kids(kid(pres, 'sldMasterIdLst'), 'sldMasterId')) {
    const masterPart = presRelList.find((r) => r.id === (mid.getAttributeNS(PKG_NS.r, 'id') || attr(mid, 'r:id')))?.target;
    if (!masterPart) continue;
    const master = root(await pkg.read(masterPart));
    const masterPhs = placeholders(path(master, 'cSld', 'spTree'), 'body');
    const masterBox = (type: string) => masterPhs.find((p) => p.type === (TITLES.has(type) ? 'title' : type === 'pic' || CONTENT.has(type) || type === 'subTitle' ? 'body' : type))?.box;
    for (const r of relList(await pkg.rels(masterPart), masterPart).filter((x) => x.type === 'slideLayout')) {
      const layout = root(await pkg.read(r.target));
      if (!layout) continue;
      const phs = placeholders(path(layout, 'cSld', 'spTree'), 'obj')
        .filter((p) => !FURNITURE.has(p.type))
        .map((p) => ({ ...p, box: p.box ?? masterBox(p.type) }));
      layouts.push({ part: r.target, name: attr(kid(layout, 'cSld'), 'name') ?? '', type: attr(layout, 'type') ?? 'cust', phs });
    }
  }
  return layouts;
}

const titlePh = (l: Layout) => l.phs.find((p) => TITLES.has(p.type));
const contentPhs = (l: Layout) => l.phs.filter((p) => CONTENT.has(p.type));
const picPh = (l: Layout) => l.phs.find((p) => p.type === 'pic');

/** The layout for a slide: by its name in the deck it came from, else by what it holds. */
export function pickLayout(layouts: Layout[], m: SlideModel, index: number): Layout {
  if (m.layoutName) {
    const named = layouts.find((l) => l.name.toLowerCase() === m.layoutName!.toLowerCase());
    if (named) return named;
  }
  const pictures = m.blocks.filter((b) => b.kind === 'picture').length;
  const plain = m.body.every((p) => p.bullet === 'none');
  const want: string[] = [];
  if (!m.body.length && !m.blocks.length) want.push(index === 0 || m.titleTag === 'h1' ? 'title' : 'secHead', 'titleOnly', 'title');
  else if (index === 0 && m.titleTag === 'h1' && !m.blocks.length && m.body.length <= 2 && plain) want.push('title');
  if (pictures === 1 && m.blocks.length === 1 && m.body.length) want.push('picTx');
  want.push('obj', 'tx', 'twoObj', 'titleOnly');
  const usable = (l: Layout, type: string) =>
    type === 'title' ? !!titlePh(l) : type === 'picTx' ? !!picPh(l) && contentPhs(l).length > 0 : type === 'titleOnly' || type === 'secHead' ? !!titlePh(l) : contentPhs(l).length > 0;
  for (const type of want) {
    const found = layouts.find((l) => l.type === type && usable(l, type));
    if (found) return found;
  }
  return layouts.find((l) => titlePh(l) && contentPhs(l).length) ?? layouts.find((l) => titlePh(l)) ?? layouts[0];
}

// ---------------------------------------------------------------------------------------------
// Writing slides

const EMU_PT = 12700;

interface Writer {
  part: string;
  rels: XmlDocument;
  /** Hyperlink relationships, one per address. */
  links: Map<string, string>;
}

function runs(segs: Segment[], w: Writer, extra: { b?: boolean; sz?: number } = {}): string {
  return segs
    .map((s) => {
      if ('br' in s) return '<a:br><a:rPr lang="en-US"/></a:br>';
      const a = [
        'lang="en-US"',
        extra.sz ? `sz="${extra.sz}"` : '',
        s.b || extra.b ? 'b="1"' : '',
        s.i ? 'i="1"' : '',
        s.u ? 'u="sng"' : '',
        s.s ? 'strike="sngStrike"' : '',
        s.sup ? 'baseline="30000"' : s.sub ? 'baseline="-25000"' : '',
        'dirty="0"',
      ].filter(Boolean);
      let link = '';
      if (s.href) {
        let id = w.links.get(s.href);
        if (!id) w.links.set(s.href, (id = addRel(w.rels, w.part, 'hyperlink', s.href, true)));
        link = `<a:hlinkClick r:id="${id}"/>`;
      }
      return `<a:r><a:rPr ${a.join(' ')}>${link}</a:rPr><a:t>${escapeXml(s.text)}</a:t></a:r>`;
    })
    .join('');
}

/** A paragraph. In a placeholder the layout gives bullets and indents; in a text box they are set here. */
function paraXml(p: Para, w: Writer, where: 'placeholder' | 'box' | 'plain', sz?: number): string {
  const lvl = p.level ? ` lvl="${p.level}"` : '';
  let pPr = '';
  if (where === 'plain') pPr = lvl ? `<a:pPr${lvl}/>` : '';
  else if (p.bullet === 'none') pPr = `<a:pPr marL="0" indent="0"${lvl}><a:buNone/></a:pPr>`;
  else if (where === 'placeholder') pPr = p.bullet === 'number' ? `<a:pPr${lvl}><a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod"/></a:pPr>` : lvl ? `<a:pPr${lvl}/>` : '';
  else {
    const marL = 342900 * (p.level + 1);
    pPr = `<a:pPr marL="${marL}" indent="-342900"${lvl}>${p.bullet === 'number' ? '<a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod"/>' : '<a:buFont typeface="Arial"/><a:buChar char="•"/>'}</a:pPr>`;
  }
  return `<a:p>${pPr}${runs(p.segs, w, { b: p.bold, sz })}</a:p>`;
}

const xfrm = (b: Box) => `<a:xfrm><a:off x="${Math.round(b.x)}" y="${Math.round(b.y)}"/><a:ext cx="${Math.round(b.cx)}" cy="${Math.round(b.cy)}"/></a:xfrm>`;

function placeholderShape(id: number, name: string, ph: Placeholder, paragraphs: string[], box?: Box): string {
  const phAttrs = `${ph.type === 'obj' ? '' : ` type="${ph.type}"`}${ph.idx !== undefined ? ` idx="${ph.idx}"` : ''}`;
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${escapeXml(name)} ${id - 1}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph${phAttrs}/></p:nvPr></p:nvSpPr><p:spPr>${box ? xfrm(box) : ''}</p:spPr><p:txBody><a:bodyPr><a:normAutofit/></a:bodyPr><a:lstStyle/>${paragraphs.join('') || '<a:p/>'}</p:txBody></p:sp>`;
}

function textBox(id: number, name: string, box: Box, paragraphs: string[]): string {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${escapeXml(name)} ${id - 1}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square"><a:normAutofit/></a:bodyPr><a:lstStyle/>${paragraphs.join('')}</p:txBody></p:sp>`;
}

/** The picture fitted inside `cell` (contain), or filling it (cover: cropped by `srcRect`). */
function pictureShape(id: number, pic: Picture, rid: string, cell: Box, mode: 'contain' | 'cover', ph?: Placeholder): string {
  const ratio = pic.width / pic.height;
  let box = cell;
  let crop = '';
  if (mode === 'contain') {
    const cx = Math.min(cell.cx, cell.cy * ratio);
    const cy = cx / ratio;
    box = { x: cell.x + (cell.cx - cx) / 2, y: cell.y + (cell.cy - cy) / 2, cx, cy };
  } else {
    const cellRatio = cell.cx / cell.cy;
    if (ratio > cellRatio) {
      const cut = Math.round(((1 - cellRatio / ratio) / 2) * 100000);
      crop = `<a:srcRect l="${cut}" r="${cut}"/>`;
    } else if (ratio < cellRatio) {
      const cut = Math.round(((1 - ratio / cellRatio) / 2) * 100000);
      crop = `<a:srcRect t="${cut}" b="${cut}"/>`;
    }
  }
  const phXml = ph ? `<p:ph type="pic"${ph.idx !== undefined ? ` idx="${ph.idx}"` : ''}/>` : '';
  return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id - 1}" descr="${escapeXml(pic.alt)}"/><p:cNvPicPr><a:picLocks noGrp="1" noChangeAspect="1"/></p:cNvPicPr><p:nvPr>${phXml}</p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/>${crop}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
}

function tableShape(id: number, table: Table, cell: Box, styleId: string, w: Writer): string {
  // Lay the cells out on a grid, so spans and merged cells line up.
  const grid: ({ cell: TableCell; origin: boolean; h: boolean; v: boolean } | undefined)[][] = [];
  table.rows.forEach((row, r) => {
    grid[r] ??= [];
    let c = 0;
    for (const tc of row) {
      while (grid[r][c]) c++;
      for (let dr = 0; dr < tc.rowspan && r + dr < table.rows.length; dr++) {
        grid[r + dr] ??= [];
        for (let dc = 0; dc < tc.colspan; dc++) grid[r + dr][c + dc] = { cell: tc, origin: dr === 0 && dc === 0, h: dc > 0, v: dr > 0 };
      }
      c += tc.colspan;
    }
  });
  const cols = Math.max(1, ...grid.map((r) => r.length));
  const rows = grid.length;
  const header = table.rows[0]?.every((c) => c.header) ?? false;
  const rowH = Math.min(cell.cy / Math.max(1, rows), 0.5 * 914400);
  const sz = Math.round(Math.max(9, Math.min(18, rowH / EMU_PT / 1.9))) * 100;
  const colW = Math.floor(cell.cx / cols);
  const tr = grid
    .map((row) => {
      const tcs = Array.from({ length: cols }, (_, c) => {
        const g = row[c];
        const body = (paras: Segment[][]) =>
          `<a:txBody><a:bodyPr/><a:lstStyle/>${paras.map((segs) => `<a:p>${runs(segs, w, { sz })}</a:p>`).join('') || `<a:p><a:endParaRPr lang="en-US" sz="${sz}"/></a:p>`}</a:txBody><a:tcPr/>`;
        if (!g) return `<a:tc>${body([])}</a:tc>`;
        if (!g.origin) return `<a:tc${g.h ? ' hMerge="1"' : ''}${g.v ? ' vMerge="1"' : ''}>${body([])}</a:tc>`;
        const span = `${g.cell.colspan > 1 ? ` gridSpan="${g.cell.colspan}"` : ''}${g.cell.rowspan > 1 ? ` rowSpan="${g.cell.rowspan}"` : ''}`;
        return `<a:tc${span}>${body(g.cell.paras)}</a:tc>`;
      });
      return `<a:tr h="${Math.round(rowH)}">${tcs.join('')}</a:tr>`;
    })
    .join('');
  const box = { ...cell, cy: rowH * rows };
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id - 1}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${Math.round(box.x)}" y="${Math.round(box.y)}"/><a:ext cx="${colW * cols}" cy="${Math.round(box.cy)}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr${header ? ' firstRow="1"' : ''} bandRow="1"><a:tableStyleId>${styleId}</a:tableStyleId></a:tblPr><a:tblGrid>${Array.from({ length: cols }, () => `<a:gridCol w="${colW}"/>`).join('')}</a:tblGrid>${tr}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

/** A rough height for some paragraphs in a box this wide (no fonts here: about half an em per character). */
function textHeight(paras: Para[], width: number): number {
  const size = 20 * EMU_PT;
  const perLine = Math.max(8, Math.floor(width / (size * 0.5)));
  const lines = paras.reduce((n, p) => {
    const chars = p.segs.reduce((k, s) => k + ('br' in s ? perLine : s.text.length), 0) + p.level * 4;
    return n + Math.max(1, Math.ceil(chars / perLine));
  }, 0);
  return lines * size * 1.35 + 0.2 * 914400;
}

// ---------------------------------------------------------------------------------------------

/** A new deck: `doc`'s slides in the template's design. */
export async function buildFromTemplate(doc: CmsDocument, template: Uint8Array, templateName = 'the template'): Promise<TemplateDeckResult> {
  const warnings: string[] = [];
  const pkg = await openPackage(template, templateName);
  const presPart = 'ppt/presentation.xml';
  const presDoc = await pkg.read(presPart);
  const pres = root(presDoc);
  if (!presDoc || !pres) throw new Error(`${templateName} is not a PowerPoint deck or template`);
  const presRels = await pkg.rels(presPart);
  const types = await ContentTypes.of(pkg);
  // A template (.potx) becomes a deck.
  const main = types.typeOf(presPart) ?? '';
  if (main.includes('template.main')) {
    types.remove(presPart);
    types.override(presPart, 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml');
  }
  const layouts = await readLayouts(pkg, presPart, presRels, pres);
  if (!layouts.length) throw new Error(`${templateName} has no slide layouts to make slides from`);
  const sldSz = kid(pres, 'sldSz');
  const size = { cx: Number(attr(sldSz, 'cx') ?? 12192000), cy: Number(attr(sldSz, 'cy') ?? 6858000) };
  const tableStyles = root(await pkg.read('ppt/tableStyles.xml'));
  const styleId = attr(tableStyles, 'def') ?? '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}';

  // The template's own slides go (with their notes pages); its sections would list them, so they go too.
  let sldIdLst = kid(pres, 'sldIdLst');
  const presRelList = relList(presRels, presPart);
  for (const s of kids(sldIdLst, 'sldId')) {
    const rid = s.getAttributeNS(PKG_NS.r, 'id') || attr(s, 'r:id');
    const rel = presRelList.find((r) => r.id === rid);
    if (rel) {
      const notes = relList(await pkg.rels(rel.target), rel.target).find((r) => r.type === 'notesSlide');
      if (notes) removePart(pkg, types, notes.target);
      removePart(pkg, types, rel.target);
      rel.el.parentNode?.removeChild(rel.el);
    }
    sldIdLst!.removeChild(s);
  }
  for (const ext of kids(kid(pres, 'extLst'), 'ext')) if (descendants(ext, 'sectionLst').length) ext.parentNode?.removeChild(ext);
  if (!sldIdLst) {
    sldIdLst = presDoc.createElementNS(PKG_NS.p, 'p:sldIdLst');
    const after = kid(pres, 'handoutMasterIdLst') ?? kid(pres, 'notesMasterIdLst') ?? kid(pres, 'sldMasterIdLst');
    pres.insertBefore(sldIdLst, after?.nextSibling ?? null);
  }

  // The document's slides.
  const deck = toSlideDeck(doc);
  for (const w of deck.warnings) if (!/no slides|is one slide/.test(w)) warnings.push(w);
  const sections = deck.document.tree.children.flatMap(function find(n): HastElement[] {
    if (n.type !== 'element') return [];
    if (n.tagName === 'section' && classes(n).includes('slide')) return [n];
    return n.children.flatMap(find);
  });
  const used: Record<string, number> = {};
  const media = new Map<Uint8Array, string>();
  const takenParts = new Set<string>();
  let nextId = 256;
  let pictures = 0;
  let tables = 0;
  let notesLost = 0;

  for (const [index, section] of sections.entries()) {
    const number = index + 1;
    const warnedFor = new Set<string>();
    const m = readSlide(section, doc, (msg) => {
      if (!warnedFor.has(msg)) warnings.push(`Slide ${number}: ${msg}`);
      warnedFor.add(msg);
    });
    const layout = pickLayout(layouts, m, index);
    used[layout.name || layout.type] = (used[layout.name || layout.type] ?? 0) + 1;
    const part = freePart(pkg, 'ppt/slides/slide#.xml', takenParts);
    const rels = pkg.parse(`<Relationships xmlns="${PKG_NS.rels}"/>`);
    addRel(rels, part, 'slideLayout', layout.part);
    const w: Writer = { part, rels, links: new Map() };
    const shapes: string[] = [];
    let id = 2;

    const tPh = titlePh(layout);
    const content = contentPhs(layout);
    const subPh = layout.phs.find((p) => p.type === 'subTitle');
    const titleBox = tPh?.box ?? { x: size.cx * 0.05, y: size.cy * 0.04, cx: size.cx * 0.9, cy: size.cy * 0.16 };
    let area: Box = content[0]?.box ?? picPh(layout)?.box ?? { x: size.cx * 0.05, y: titleBox.y + titleBox.cy + size.cy * 0.03, cx: size.cx * 0.9, cy: size.cy * 0.92 - (titleBox.y + titleBox.cy) };
    if (m.title) {
      const p = paraXml({ segs: m.title, level: 0, bullet: 'none' }, w, 'plain');
      shapes.push(tPh ? placeholderShape(id++, 'Title', tPh, [p]) : textBox(id++, 'Title', titleBox, [p]));
    }
    let body = m.body;
    if (subPh && !content.length && body.length) {
      shapes.push(placeholderShape(id++, 'Subtitle', subPh, body.map((p) => paraXml({ ...p, bullet: 'none', level: 0 }, w, 'placeholder'))));
      body = [];
    }
    let blocks = m.blocks;
    // A picture with a caption layout: the picture fills its placeholder.
    const pPh = picPh(layout);
    if (pPh?.box && blocks[0]?.kind === 'picture') {
      const pic = blocks[0];
      shapes.push(pictureShape(id++, pic, mediaRel(pic), pPh.box, 'cover', pPh));
      pictures++;
      blocks = blocks.slice(1);
    }
    if (!content.length && body.length && !subPh) {
      // No place for text in this layout: a text box in the content area.
      const h = blocks.length ? Math.min(textHeight(body, area.cx), area.cy * 0.6) : area.cy;
      shapes.push(textBox(id++, 'Text', { ...area, cy: h }, body.map((p) => paraXml(p, w, 'box'))));
      if (blocks.length) area = { ...area, y: area.y + h, cy: area.cy - h };
      body = [];
    }
    if (body.length && content[0]) {
      let box: Box | undefined;
      if (blocks.length && content[0].box) {
        const onePicture = blocks.length === 1 && blocks[0].kind === 'picture';
        if (content[1]?.box && onePicture) {
          // Two content placeholders: text in the first, the picture in the second.
          area = content[1].box;
        } else if (onePicture) {
          box = { ...area, cx: area.cx * 0.55 };
          area = { ...area, x: area.x + area.cx * 0.58, cx: area.cx * 0.42 };
        } else {
          const h = Math.max(area.cy * 0.25, Math.min(textHeight(body, area.cx), area.cy * 0.55));
          box = { ...area, cy: h };
          area = { ...area, y: area.y + h, cy: area.cy - h };
        }
      }
      shapes.push(placeholderShape(id++, 'Content', content[0], body.map((p) => paraXml(p, w, 'placeholder')), box));
    }
    // Pictures and tables share what is left: pictures side by side, tables one below the other.
    if (blocks.length) {
      const pics = blocks.filter((b): b is Picture => b.kind === 'picture');
      const tbls = blocks.filter((b): b is Table => b.kind === 'table');
      const gap = size.cx * 0.015;
      const picShare = pics.length ? (tbls.length ? 0.5 : 1) : 0;
      const picArea = { ...area, cy: area.cy * picShare };
      pics.forEach((pic, i) => {
        const cw = (picArea.cx - gap * (pics.length - 1)) / pics.length;
        shapes.push(pictureShape(id++, pic, mediaRel(pic), { x: picArea.x + i * (cw + gap), y: picArea.y, cx: cw, cy: picArea.cy }, 'contain'));
        pictures++;
      });
      const tblTop = area.y + picArea.cy + (pics.length ? gap : 0);
      const tblH = (area.y + area.cy - tblTop - gap * (tbls.length - 1)) / Math.max(1, tbls.length);
      tbls.forEach((t, i) => {
        shapes.push(tableShape(id++, t, { x: area.x, y: tblTop + i * (tblH + gap), cx: area.cx, cy: tblH }, styleId, w));
        tables++;
      });
    }
    const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld ${XMLNS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes.join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
    pkg.zip.file(part, xml);
    types.override(part, CONTENT_TYPES.slide);
    if (m.notes.length) {
      const notesWriter: Writer = { part: '', rels: pkg.parse(`<Relationships xmlns="${PKG_NS.rels}"/>`), links: new Map() };
      // (Links in notes are left as text: a notes page's relationships are written by addNotesPage.)
      const paragraphs = m.notes.map((p) => paraXml({ ...p, segs: p.segs.map((s) => ('br' in s ? s : { ...s, href: undefined })) }, notesWriter, 'plain'));
      if (!(await addNotesPage(pkg, types, part, rels, paragraphs))) notesLost++;
    }
    pkg.save(relsPathOf(part), rels);
    const rid = addRel(presRels, presPart, 'slide', part);
    const sldId = presDoc.createElementNS(PKG_NS.p, 'p:sldId');
    sldId.setAttribute('id', String(nextId++));
    sldId.setAttributeNS(PKG_NS.r, 'r:id', rid);
    sldIdLst.appendChild(sldId);

    function mediaRel(pic: Picture): string {
      let target = media.get(pic.bytes);
      if (!target) {
        target = freePart(pkg, `ppt/media/image-cms-#.${pic.ext}`, takenParts);
        pkg.zip.file(target, pic.bytes);
        types.extension(pic.ext, pic.contentType === 'image/jpg' ? 'image/jpeg' : pic.contentType);
        media.set(pic.bytes, target);
      }
      return addRel(rels, part, 'image', target);
    }
  }
  if (!sections.length) warnings.push('The document is empty, so the deck has no slides');
  if (notesLost) warnings.push(`${templateName} has no notes page design, so the speaker notes of ${notesLost} slide${notesLost === 1 ? '' : 's'} were left out`);
  pkg.save(presPart, presDoc);
  pkg.save(relsPathOf(presPart), presRels);
  types.save();
  // docProps/app.xml lists the template's slide titles; PowerPoint rewrites it on save, a stale one does no harm.
  const data = await pkg.zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', mimeType: PPTX_MIME });
  return { data, warnings, slides: sections.length, layouts: used, pictures, tables };
}
