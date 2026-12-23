// Small helpers for reading the XML parts of a .pptx with xmldom (shared by the importer and its look: styles,
// shapes, backgrounds). Elements are matched by localName, so namespace prefixes do not matter.

export type XmlElement = Element;

export const NS = {
  p: 'http://schemas.openxmlformats.org/presentationml/2006/main',
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
};

export const kids = (el: XmlElement | null | undefined, name?: string): XmlElement[] => {
  const out: XmlElement[] = [];
  if (!el) return out;
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && (!name || (n as XmlElement).localName === name)) out.push(n as XmlElement);
  }
  return out;
};
export const kid = (el: XmlElement | null | undefined, name: string) => kids(el, name)[0];
/** An attribute's value, or undefined when it is missing (xmldom returns "" for missing attributes). */
export const attr = (el: XmlElement | null | undefined, name: string): string | undefined => (el?.hasAttribute(name) ? el.getAttribute(name)! : undefined);
/** An attribute as a number, or undefined. */
export const num = (el: XmlElement | null | undefined, name: string): number | undefined => {
  const v = attr(el, name);
  return v === undefined || v === '' || Number.isNaN(Number(v)) ? undefined : Number(v);
};
/** A relationship id (r:id), whatever prefix the file uses for the relationships namespace. */
export const relId = (el: XmlElement | null | undefined, name = 'id'): string | undefined =>
  el?.hasAttributeNS(NS.r, name) ? el.getAttributeNS(NS.r, name)! : attr(el, `r:${name}`);
export const path = (el: XmlElement | null | undefined, ...names: string[]) => names.reduce<XmlElement | undefined>((e, n) => kid(e, n), el ?? undefined);

export function descendants(el: XmlElement | undefined, name: string): XmlElement[] {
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

export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Resolve a relationship target ("../slides/slide1.xml") against the part that refers to it. */
export function resolveTarget(fromPart: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = fromPart.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

export const relsPathOf = (part: string) => {
  const i = part.lastIndexOf('/');
  return `${part.slice(0, i)}/_rels/${part.slice(i + 1)}.rels`;
};

export interface Rel {
  type: string;
  target: string;
  external: boolean;
}

/** A shape's place and size on its slide, in EMU. */
export interface Box {
  x: number;
  y: number;
  cx: number;
  cy: number;
}

export const boxOf = (xfrm: XmlElement | undefined): Box => {
  const off = kid(xfrm, 'off');
  const ext = kid(xfrm, 'ext');
  return { x: Number(attr(off, 'x') ?? 0), y: Number(attr(off, 'y') ?? 0), cx: Number(attr(ext, 'cx') ?? 0), cy: Number(attr(ext, 'cy') ?? 0) };
};

/** A group's mapping from its own coordinates (chOff / chExt) to its parent's. */
export function groupPlace(grpSp: XmlElement, place: (b: Box) => Box): (b: Box) => Box {
  const xfrm = path(grpSp, 'grpSpPr', 'xfrm');
  const outer = boxOf(xfrm);
  const chOff = kid(xfrm, 'chOff');
  const chExt = kid(xfrm, 'chExt');
  const ch = { x: Number(attr(chOff, 'x') ?? outer.x), y: Number(attr(chOff, 'y') ?? outer.y), cx: Number(attr(chExt, 'cx') ?? outer.cx), cy: Number(attr(chExt, 'cy') ?? outer.cy) };
  const sx = ch.cx ? outer.cx / ch.cx : 1;
  const sy = ch.cy ? outer.cy / ch.cy : 1;
  return (b) => place({ x: outer.x + (b.x - ch.x) * sx, y: outer.y + (b.y - ch.y) * sy, cx: b.cx * sx, cy: b.cy * sy });
}

/** Picture types browsers show, by file extension. */
export const PICTURE_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml',
};

export function toBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 8192) parts.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  return btoa(parts.join(''));
}

export function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** The short deck id slides carry in `data-pptx-deck` (the start of the deck's content hash). */
export const deckId = (hash: string) => hash.replace(/[^a-z0-9]/gi, '').slice(0, 12).toLowerCase();
