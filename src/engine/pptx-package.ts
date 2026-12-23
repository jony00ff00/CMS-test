// Writing the parts of a .pptx (a zip of XML parts tied together by relationships and content types), shared by the
// write-back (pptx-export.ts), new decks from a template (pptx-template.ts) and slides copied from another deck.
// JSZip and xmldom are loaded on demand, like the importer's.
import type { default as JSZipType } from 'jszip';
import { attr, kids, relsPathOf, resolveTarget, type XmlElement } from './pptx-xml';

type XmlDocument = Document;

export const PKG_NS = {
  p: 'http://schemas.openxmlformats.org/presentationml/2006/main',
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  rels: 'http://schemas.openxmlformats.org/package/2006/relationships',
  ct: 'http://schemas.openxmlformats.org/package/2006/content-types',
};
export const REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const CONTENT_TYPES = {
  slide: 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml',
  notesSlide: 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml',
};
export const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
/** The XML namespaces a new slide or notes page declares. */
export const XMLNS = `xmlns:a="${PKG_NS.a}" xmlns:r="${PKG_NS.r}" xmlns:p="${PKG_NS.p}"`;

export interface Package {
  zip: JSZipType;
  parse: (text: string) => XmlDocument;
  write: (doc: XmlDocument) => string;
  read: (part: string) => Promise<XmlDocument | undefined>;
  /** A part's relationships (an empty list when it has none). */
  rels: (part: string) => Promise<XmlDocument>;
  save: (part: string, doc: XmlDocument) => void;
}

export async function openPackage(bytes: Uint8Array, name: string): Promise<Package> {
  const [{ default: JSZip }, { DOMParser, XMLSerializer }] = await Promise.all([import('jszip'), import('@xmldom/xmldom')]);
  let zip: JSZipType;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new Error(`Could not read ${name}: it is not a valid .pptx file`);
  }
  const parser = new DOMParser({ errorHandler: { warning: () => {} } });
  const serializer = new XMLSerializer();
  const parse = (text: string) => parser.parseFromString(text, 'application/xml') as unknown as XmlDocument;
  const write = (doc: XmlDocument) => {
    const text = serializer.serializeToString(doc as never);
    return text.startsWith('<?xml') ? text : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${text}`;
  };
  const read = async (part: string) => {
    const file = zip.file(part);
    return file ? parse(await file.async('string')) : undefined;
  };
  return {
    zip,
    parse,
    write,
    read,
    rels: async (part) => (await read(relsPathOf(part))) ?? parse(`<Relationships xmlns="${PKG_NS.rels}"/>`),
    save: (part, doc) => void zip.file(part, write(doc)),
  };
}

export const root = (doc: XmlDocument | undefined) => doc?.documentElement as unknown as XmlElement | undefined;

/** The relationships of a part as { id, type (last path segment), target (resolved part, or the URL), external }. */
export function relList(rels: XmlDocument, fromPart: string) {
  return kids(root(rels), 'Relationship').map((r) => {
    const external = attr(r, 'TargetMode') === 'External';
    const target = attr(r, 'Target') ?? '';
    return { el: r, id: attr(r, 'Id') ?? '', type: (attr(r, 'Type') ?? '').split('/').pop() ?? '', target: external ? target : resolveTarget(fromPart, target), external };
  });
}

/** Add a relationship from `fromPart` (relative target) and return its id. */
export function addRel(rels: XmlDocument, fromPart: string, type: string, target: string, external = false): string {
  const r = root(rels)!;
  const taken = new Set(kids(r, 'Relationship').map((e) => attr(e, 'Id')));
  let n = taken.size + 1;
  while (taken.has(`rId${n}`)) n++;
  const el = rels.createElementNS(PKG_NS.rels, 'Relationship');
  el.setAttribute('Id', `rId${n}`);
  el.setAttribute('Type', type.includes('/') ? type : `${REL_TYPE}/${type}`);
  el.setAttribute('Target', external ? target : relativeTarget(fromPart, target));
  if (external) el.setAttribute('TargetMode', 'External');
  r.appendChild(el);
  return `rId${n}`;
}

/** The path of part `to` relative to the folder of part `from` (both from the package root). */
export function relativeTarget(from: string, to: string): string {
  const a = from.split('/').slice(0, -1);
  const b = to.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
}

/** A free part name like "ppt/slides/slide7.xml" for the pattern "ppt/slides/slide#.xml". */
export function freePart(pkg: Package, pattern: string, taken: Set<string> = new Set()): string {
  for (let n = 1; ; n++) {
    const name = pattern.replace('#', String(n));
    if (!pkg.zip.file(name) && !taken.has(name)) {
      taken.add(name);
      return name;
    }
  }
}

/** The content types file, to add parts to. */
export class ContentTypes {
  constructor(
    readonly doc: XmlDocument,
    private readonly pkg: Package,
  ) {}

  static async of(pkg: Package): Promise<ContentTypes> {
    const doc = await pkg.read('[Content_Types].xml');
    if (!doc) throw new Error('The deck has no content types: it is not a valid .pptx file');
    return new ContentTypes(doc, pkg);
  }

  /** The content type a part has (by its override, else its extension's default). */
  typeOf(part: string): string | undefined {
    const r = root(this.doc);
    const override = kids(r, 'Override').find((o) => attr(o, 'PartName') === `/${part}`);
    if (override) return attr(override, 'ContentType');
    const ext = part.split('.').pop()?.toLowerCase();
    return attr(
      kids(r, 'Default').find((d) => attr(d, 'Extension')?.toLowerCase() === ext),
      'ContentType',
    );
  }

  override(part: string, type: string) {
    const r = root(this.doc)!;
    if (kids(r, 'Override').some((o) => attr(o, 'PartName') === `/${part}`)) return;
    const el = this.doc.createElementNS(PKG_NS.ct, 'Override');
    el.setAttribute('PartName', `/${part}`);
    el.setAttribute('ContentType', type);
    r.appendChild(el);
  }

  /** Make sure files with this extension have a content type (pictures, media). */
  extension(ext: string, type: string) {
    const r = root(this.doc)!;
    if (kids(r, 'Default').some((d) => attr(d, 'Extension')?.toLowerCase() === ext.toLowerCase())) return;
    const el = this.doc.createElementNS(PKG_NS.ct, 'Default');
    el.setAttribute('Extension', ext);
    el.setAttribute('ContentType', type);
    r.insertBefore(el, kids(r, 'Override')[0] ?? null);
  }

  /** A part copied in from another package gets the type it had there. */
  copyFrom(other: ContentTypes, fromPart: string, toPart: string) {
    const type = other.typeOf(fromPart);
    if (!type) return;
    const ext = toPart.split('.').pop()!;
    const own = this.typeOf(toPart);
    if (own === type) return;
    // Media and other binary parts go by extension; XML parts by override.
    if (!/\.xml$|\.rels$/i.test(toPart) && !own) this.extension(ext, type);
    else this.override(toPart, type);
  }

  remove(part: string) {
    const r = root(this.doc)!;
    for (const o of kids(r, 'Override')) if (attr(o, 'PartName') === `/${part}`) r.removeChild(o);
  }

  save() {
    this.pkg.save('[Content_Types].xml', this.doc);
  }
}

/** Remove a part with its relationships and content type. */
export function removePart(pkg: Package, types: ContentTypes, part: string) {
  pkg.zip.remove(part);
  pkg.zip.remove(relsPathOf(part));
  types.remove(part);
}

export const escapeXml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // Characters XML 1.0 does not allow.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

/**
 * A notes page for `slidePart`, holding `paragraphs` (DrawingML `<a:p>` XML), when the deck has a notes master.
 * Returns the notes part, or undefined when the deck has no notes master (PowerPoint would need one).
 */
export async function addNotesPage(pkg: Package, types: ContentTypes, slidePart: string, slideRels: XmlDocument, paragraphs: string[]): Promise<string | undefined> {
  const presRels = await pkg.rels('ppt/presentation.xml');
  const master = relList(presRels, 'ppt/presentation.xml').find((r) => r.type === 'notesMaster');
  if (!master || !pkg.zip.file(master.target)) return undefined;
  const part = freePart(pkg, 'ppt/notesSlides/notesSlide#.xml');
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes ${XMLNS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${paragraphs.join('') || '<a:p/>'}</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;
  pkg.zip.file(part, xml);
  const rels = pkg.parse(`<Relationships xmlns="${PKG_NS.rels}"/>`);
  addRel(rels, part, 'notesMaster', master.target);
  addRel(rels, part, 'slide', slidePart);
  pkg.save(relsPathOf(part), rels);
  addRel(slideRels, slidePart, 'notesSlide', part);
  types.override(part, CONTENT_TYPES.notesSlide);
  return part;
}
