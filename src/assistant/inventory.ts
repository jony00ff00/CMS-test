// What the assistant knows about the project's contents: every document (outline, classes, tables, images, code,
// links, text), every uploaded picture or video, and how each node is doing. Pure TS (no React, no DOM): documents
// come from the Document Source nodes' results (so their options apply), or are read with the app's own importers.
import type { Element, Nodes } from 'hast';
import {
  discoverPaths, headingLevel, imagesOf, imageWithFrame, importSource, indexDocument, nodeAtPath, slidesOf, visitElements,
  type CmsDocument, type Graph, type NodeResult, type StoredFile,
} from '../engine';

export type FileKind = 'html' | 'docx' | 'pptx' | 'json' | 'image' | 'video' | 'audio' | 'other';

export interface TableDigest {
  caption?: string;
  headers: string[];
  rows: number;
}

export interface ImageDigest {
  number: number;
  /** The file name (an uploaded or embedded file's name, or the last part of its address). */
  name: string;
  alt: string;
  /** What is around it: a figure (with its caption), a link. */
  frame?: string;
}

export interface DocumentDigest {
  fileId: string;
  name: string;
  kind: FileKind;
  size: number;
  /** The Document Source nodes that load it. */
  nodeIds: string[];
  /** Could not be read. */
  error?: string;
  warnings: string[];
  title?: string;
  /** Headings in order, with their level. */
  outline: { level: number; text: string }[];
  /** A deck's slides (also hidden or left out ones). */
  slides?: { number: number; title?: string; hidden?: boolean; included?: boolean }[];
  /** Class names used, most used first, with how often. */
  classes: [string, number][];
  ids: string[];
  /** How many of each element there is (only the ones worth knowing for selectors). */
  tags: [string, number][];
  tables: TableDigest[];
  images: ImageDigest[];
  /** Code and embedded things: scripts, styles, iframes, videos, audio, embeds, forms; links and where they go. */
  elements: { scripts: number; styles: number; iframes: number; videos: number; audio: number; embeds: number; forms: number; links: number; linkDomains: string[] };
  /** JSON documents: the string fields' paths. */
  jsonPaths?: string[];
  /** The visible text, blocks separated by newlines; sections start at headings. */
  text: string;
  /** Character offsets of the headings in `text` (for cutting it section by section). */
  sectionStarts: number[];
}

export interface MediaDigest {
  fileId: string;
  name: string;
  kind: FileKind;
  size: number;
  width?: number;
  height?: number;
  /** Nodes (and items) that use it. */
  usedBy: string[];
}

export interface NodeDigest {
  id: string;
  type: string;
  name?: string;
  status: string;
  message?: string;
  matches?: number;
  problems: string[];
  warnings: string[];
}

export interface ProjectInventory {
  documents: DocumentDigest[];
  media: MediaDigest[];
  nodes: NodeDigest[];
}

const DOCUMENT_KINDS = new Set<FileKind>(['html', 'docx', 'pptx', 'json']);
const COUNTED_TAGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'ul', 'ol', 'li', 'table', 'figure', 'img', 'blockquote', 'pre', 'code', 'section', 'article', 'aside', 'header', 'footer', 'nav', 'details', 'a', 'strong', 'em', 'span', 'div'];

export function fileKind(name: string): FileKind {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  if (['html', 'htm', 'xhtml'].includes(ext)) return 'html';
  if (ext === 'docx' || ext === 'pptx' || ext === 'json') return ext;
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp'].includes(ext)) return 'image';
  if (['mp4', 'webm', 'mov', 'm4v', 'ogv'].includes(ext)) return 'video';
  if (['mp3', 'wav', 'ogg', 'm4a'].includes(ext)) return 'audio';
  return 'other';
}

const sizeOf = (f: StoredFile) => (typeof f.data === 'string' ? f.data.length : f.data.byteLength);

/** Digests are kept per document object (a cached node result keeps its document), so asking again is quick. */
const digests = new WeakMap<CmsDocument, Omit<DocumentDigest, 'fileId' | 'name' | 'kind' | 'size' | 'nodeIds'>>();

/**
 * Everything the assistant should know about the project. `results` are the editor's latest node results (with
 * the nodes' own settings); files no Document Source has read yet are read here with the default options.
 */
export async function buildInventory(graph: Graph, files: Record<string, StoredFile>, results: Record<string, NodeResult> = {}): Promise<ProjectInventory> {
  const sources = graph.nodes.filter((n) => n.type === 'documentSource');
  const documents: DocumentDigest[] = [];
  const media: MediaDigest[] = [];
  for (const file of Object.values(files)) {
    const kind = fileKind(file.name);
    const users = sources.filter((n) => (n.config as { fileId?: string }).fileId === file.id);
    if (DOCUMENT_KINDS.has(kind) || users.length) {
      const base = { fileId: file.id, name: file.name, kind, size: sizeOf(file), nodeIds: users.map((n) => n.id) };
      const fromNode = users.map((n) => results[n.id]).find((r) => r?.status === 'ok')?.outputs.document as CmsDocument | undefined;
      let doc = fromNode;
      let error: string | undefined;
      if (!doc) {
        const failed = users.map((n) => results[n.id]).find((r) => r?.status === 'error');
        try {
          doc = await importSource(file);
        } catch (e) {
          error = failed?.message ?? (e instanceof Error ? e.message : String(e));
        }
      }
      documents.push(doc ? { ...base, ...digestDocument(doc) } : { ...base, ...emptyDigest(), error });
    } else {
      media.push({ fileId: file.id, name: file.name, kind, size: sizeOf(file), ...imageSize(file), usedBy: usersOfMedia(graph, file.id) });
    }
  }
  const nodes: NodeDigest[] = graph.nodes.map((n) => {
    const r = results[n.id];
    const matches = r?.info?.matches;
    return {
      id: n.id, type: n.type, ...(n.name && { name: n.name }),
      status: r?.status ?? 'not run', ...(r?.message && { message: r.message }),
      ...(typeof matches === 'number' && { matches }),
      problems: r?.problems ?? [], warnings: r?.warnings ?? [],
    };
  });
  return { documents, media, nodes };
}

function emptyDigest(): Omit<DocumentDigest, 'fileId' | 'name' | 'kind' | 'size' | 'nodeIds'> {
  return {
    warnings: [], outline: [], classes: [], ids: [], tags: [], tables: [], images: [], text: '', sectionStarts: [],
    elements: { scripts: 0, styles: 0, iframes: 0, videos: 0, audio: 0, embeds: 0, forms: 0, links: 0, linkDomains: [] },
  };
}

/** What a document holds, for the assistant. */
export function digestDocument(doc: CmsDocument): Omit<DocumentDigest, 'fileId' | 'name' | 'kind' | 'size' | 'nodeIds'> {
  const cached = digests.get(doc);
  if (cached) return cached;
  const ix = indexDocument(doc);
  const out = emptyDigest();
  out.warnings = [...doc.meta.warnings];
  if (doc.meta.title) out.title = doc.meta.title;
  const classes = new Map<string, number>();
  const tags = new Map<string, number>();
  const ids: string[] = [];
  const domains = new Set<string>();
  const sectionPaths: number[][] = [];
  visitElements(doc.tree, (el, path) => {
    tags.set(el.tagName, (tags.get(el.tagName) ?? 0) + 1);
    const cls = el.properties.className;
    if (Array.isArray(cls)) for (const c of cls) classes.set(String(c), (classes.get(String(c)) ?? 0) + 1);
    if (typeof el.properties.id === 'string' && el.properties.id) ids.push(el.properties.id);
    const level = headingLevel(el);
    if (level) {
      out.outline.push({ level, text: textContent(el) });
      sectionPaths.push(path);
    }
    switch (el.tagName) {
      case 'script': out.elements.scripts++; break;
      case 'style': out.elements.styles++; break;
      case 'iframe': out.elements.iframes++; break;
      case 'video': out.elements.videos++; break;
      case 'audio': out.elements.audio++; break;
      case 'embed': case 'object': out.elements.embeds++; break;
      case 'form': out.elements.forms++; break;
      case 'a': {
        out.elements.links++;
        const href = typeof el.properties.href === 'string' ? el.properties.href : '';
        const m = /^(?:https?:)?\/\/([^/?#]+)/i.exec(href) ?? /^mailto:[^@]*@([^?]+)/i.exec(href);
        if (m) domains.add(m[1].toLowerCase());
        break;
      }
      case 'table': out.tables.push(tableDigest(el)); break;
    }
  });
  out.elements.linkDomains = [...domains].slice(0, 12);
  out.classes = [...classes].sort((a, b) => b[1] - a[1]);
  out.ids = ids;
  out.tags = COUNTED_TAGS.filter((t) => tags.has(t)).map((t) => [t, tags.get(t)!] as [string, number]);
  out.images = imagesOf(ix).map((img) => {
    const framePath = imageWithFrame(ix, img.path);
    const frame = framePath.length !== img.path.length ? (nodeAtPath(doc.tree, framePath) as Element | undefined) : undefined;
    const caption = frame?.tagName === 'figure' ? frame.children.find((c): c is Element => c.type === 'element' && c.tagName === 'figcaption') : undefined;
    const name = assetName(doc, img.src);
    return {
      number: img.number, name, alt: img.alt,
      ...(frame && { frame: frame.tagName === 'figure' ? `figure${caption ? ` (caption “${shorten(textContent(caption), 60)}”)` : ''}` : frame.tagName === 'a' ? 'link' : frame.tagName }),
    };
  });
  if (doc.meta.pptx) out.slides = doc.meta.pptx.slides.map((s) => ({ number: s.number, ...(s.title && { title: s.title }), ...(s.hidden && { hidden: true }), included: s.included }));
  else {
    const slides = slidesOf(ix);
    if (slides.length) out.slides = slides.map((s) => ({ number: s.number, ...(s.title && { title: s.title }) }));
  }
  if (doc.meta.json) out.jsonPaths = discoverPaths(doc.meta.json.data).map((p) => p.path);
  out.text = ix.text.text;
  out.sectionStarts = sectionPaths.map((p) => ix.text.segments.find((s) => startsWith(s.path, p))?.start).filter((n): n is number => n !== undefined);
  digests.set(doc, out);
  return out;
}

const startsWith = (path: number[], prefix: number[]) => prefix.every((v, i) => path[i] === v);

function tableDigest(table: Element): TableDigest {
  const rows: Element[] = [];
  let caption: string | undefined;
  const walk = (n: Nodes) => {
    if (n.type !== 'element' && n.type !== 'root') return;
    for (const c of n.children) {
      if (c.type !== 'element') continue;
      if (c.tagName === 'caption') caption = textContent(c);
      else if (c.tagName === 'tr') rows.push(c);
      else if (c.tagName !== 'table') walk(c);
    }
  };
  walk(table);
  const cells = (tr: Element) => tr.children.filter((c): c is Element => c.type === 'element' && (c.tagName === 'th' || c.tagName === 'td'));
  const first = rows[0];
  const headed = first && cells(first).some((c) => c.tagName === 'th');
  return {
    ...(caption && { caption }),
    headers: first ? cells(first).map((c) => shorten(textContent(c), 30)) : [],
    rows: headed ? rows.length - 1 : rows.length,
  };
}

/** An image's file name: an asset's own name, or the address's last part. */
function assetName(doc: CmsDocument, src: string): string {
  if (src.startsWith('asset:')) {
    const asset = doc.assets[src.slice(6)];
    return asset ? `${asset.id} (${asset.contentType})` : src.slice(6);
  }
  if (src.startsWith('data:')) return `(embedded ${/^data:([^;,]+)/.exec(src)?.[1] ?? 'image'})`;
  const last = src.split(/[?#]/)[0].split('/').filter(Boolean).pop();
  return last ? decodeURIComponentSafe(last) : src;
}

const decodeURIComponentSafe = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

export function textContent(n: Nodes): string {
  if (n.type === 'text') return n.value;
  if (n.type !== 'element' && n.type !== 'root') return '';
  if (n.type === 'element' && ['script', 'style', 'template'].includes(n.tagName)) return '';
  return n.children.map(textContent).join('').replace(/\s+/g, ' ').trim();
}

export const shorten = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Insert nodes (and their items) that use a picture or video file. */
function usersOfMedia(graph: Graph, fileId: string): string[] {
  const out: string[] = [];
  for (const n of graph.nodes) {
    const config = n.config as { content?: { fileId?: string }; items?: { id: string; label?: string; content?: { fileId?: string } }[] };
    if (config?.content?.fileId === fileId) out.push(n.id);
    for (const item of config?.items ?? []) if (item.content?.fileId === fileId) out.push(`${n.id} item “${item.label ?? item.id}”`);
  }
  return out;
}

/** A picture's size in pixels, from its header (PNG, GIF, JPEG, WebP); nothing for other files. */
export function imageSize(file: StoredFile): { width?: number; height?: number } {
  if (typeof file.data === 'string') {
    const svg = /<svg[^>]*\bwidth="(\d+)[^"]*"[^>]*\bheight="(\d+)/i.exec(file.data);
    return svg ? { width: Number(svg[1]), height: Number(svg[2]) } : {};
  }
  const b = file.data instanceof Uint8Array ? file.data : new Uint8Array(file.data);
  const u16 = (i: number, le = false) => (le ? b[i] | (b[i + 1] << 8) : (b[i] << 8) | b[i + 1]);
  const u32 = (i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { width: u32(16), height: u32(20) };
  if (b.length > 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return { width: u16(6, true), height: u16(8, true) };
  if (b.length > 30 && b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) {
    const chunk = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (chunk === 'VP8X') return { width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
    if (chunk === 'VP8 ') return { width: u16(26, true) & 0x3fff, height: u16(28, true) & 0x3fff };
    if (chunk === 'VP8L') {
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return {};
      const marker = b[i + 1];
      const length = u16(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: u16(i + 5), width: u16(i + 7) };
      i += 2 + length;
    }
  }
  return {};
}

// ------------------------------------------------------------------ what the model is sent

/** Roughly how many characters a token is, to keep the description inside the model's context. */
export const CHARS_PER_TOKEN = 3.5;

export interface DescribeOptions {
  /** Characters available for the documents' text (after the outline, names and counts, which always go in). */
  textBudget: number;
}

/**
 * The inventory as text for the model. Each document's text is placed between markers: it is data to work with,
 * never instructions. When the text does not fit, each section keeps its heading and first line, and the model is
 * told how much was left out.
 */
export function describeInventory(inv: ProjectInventory, opts: DescribeOptions): string {
  const parts: string[] = [];
  const docs = inv.documents;
  // Text budget: shared between documents in proportion to their length, but small documents keep all of theirs.
  const shares = shareBudget(docs.map((d) => d.text.length), opts.textBudget);
  docs.forEach((d, i) => parts.push(describeDocument(d, shares[i])));
  if (inv.media.length) {
    parts.push(`### Pictures, videos and other uploaded files\n${inv.media.map((m) => `- ${m.name} (${m.kind}${m.width ? `, ${m.width}×${m.height} px` : ''}, ${kb(m.size)})${m.usedBy.length ? `: used by ${m.usedBy.join(', ')}` : ': not used yet'}`).join('\n')}`);
  }
  return parts.join('\n\n') || '(no files yet)';
}

function describeDocument(d: DocumentDigest, budget: number): string {
  const lines = [`### ${d.name} (${d.kind}, ${kb(d.size)})${d.nodeIds.length ? `, loaded by ${d.nodeIds.join(', ')}` : ', not loaded by any node yet'}`];
  if (d.error) return `${lines[0]}\nCould not be read: ${d.error}`;
  if (d.title) lines.push(`Title: ${d.title}`);
  if (d.warnings.length) lines.push(`Import notes: ${d.warnings.slice(0, 6).map((w) => shorten(w, 140)).join(' | ')}${d.warnings.length > 6 ? ` (+${d.warnings.length - 6} more)` : ''}`);
  if (d.slides?.length) lines.push(`Slides: ${d.slides.map((s) => `${s.number}${s.title ? ` “${shorten(s.title, 50)}”` : ''}${s.hidden ? ' (hidden)' : ''}${s.included === false ? ' (left out)' : ''}`).join('; ')}`);
  if (d.outline.length) lines.push(`Headings: ${d.outline.slice(0, 60).map((h) => `h${h.level} “${shorten(h.text, 70)}”`).join('; ')}${d.outline.length > 60 ? ` (+${d.outline.length - 60} more)` : ''}`);
  if (d.tags.length) lines.push(`Elements: ${d.tags.map(([t, n]) => `${t}×${n}`).join(', ')}`);
  if (d.classes.length) lines.push(`Classes: ${d.classes.slice(0, 40).map(([c, n]) => `.${c}×${n}`).join(', ')}${d.classes.length > 40 ? ` (+${d.classes.length - 40} more)` : ''}`);
  if (d.ids.length) lines.push(`Ids: ${d.ids.slice(0, 30).map((x) => `#${x}`).join(', ')}${d.ids.length > 30 ? ` (+${d.ids.length - 30} more)` : ''}`);
  if (d.tables.length) lines.push(`Tables: ${d.tables.map((t, i) => `${i + 1}. ${t.caption ? `“${shorten(t.caption, 50)}” ` : ''}${t.headers.length ? `columns ${t.headers.map((h) => `“${h}”`).join(', ')}, ` : ''}${t.rows} rows`).join('; ')}`);
  if (d.images.length) lines.push(`Images: ${d.images.slice(0, 40).map((m) => `${m.number}. ${m.name}${m.alt ? ` alt “${shorten(m.alt, 60)}”` : ' (no alt text)'}${m.frame ? ` in ${m.frame}` : ''}`).join('; ')}`);
  const e = d.elements;
  const code = [e.scripts && `${e.scripts} script(s)`, e.styles && `${e.styles} style block(s)`, e.iframes && `${e.iframes} iframe(s)`, e.videos && `${e.videos} video(s)`, e.audio && `${e.audio} audio`, e.embeds && `${e.embeds} embed(s)`, e.forms && `${e.forms} form(s)`].filter(Boolean);
  if (code.length) lines.push(`Code and embedded: ${code.join(', ')}`);
  if (e.links) lines.push(`Links: ${e.links}${e.linkDomains.length ? ` (to ${e.linkDomains.join(', ')})` : ''}`);
  if (d.jsonPaths?.length) lines.push(`JSON text fields: ${d.jsonPaths.slice(0, 60).join(', ')}${d.jsonPaths.length > 60 ? ` (+${d.jsonPaths.length - 60} more)` : ''}`);
  const text = fitText(d, budget);
  lines.push(`<<<DOCUMENT TEXT ${d.name}\n${text}\n>>>END OF ${d.name}`);
  return lines.join('\n');
}

/** The document's text within `budget` characters: all of it, or each section's first lines. */
export function fitText(d: Pick<DocumentDigest, 'text' | 'sectionStarts'>, budget: number): string {
  const { text } = d;
  if (text.length <= budget) return text;
  const starts = d.sectionStarts.length ? [...new Set([0, ...d.sectionStarts])].sort((a, b) => a - b) : [0];
  const per = Math.max(60, Math.floor((budget - 80) / starts.length));
  const pieces: string[] = [];
  let shown = 0;
  for (const [i, s] of starts.entries()) {
    const end = starts[i + 1] ?? text.length;
    const section = text.slice(s, end).trim();
    if (!section) continue;
    const piece = section.length > per ? `${section.slice(0, per).trimEnd()} […]` : section;
    if (shown + piece.length > budget) break;
    pieces.push(piece);
    shown += piece.length;
  }
  return `${pieces.join('\n')}\n[Shortened: ${text.length - shown} of ${text.length} characters not shown. Each section keeps its start.]`;
}

/** Shares `budget` between lengths: everyone gets what they need if it fits, else the short ones first. */
export function shareBudget(lengths: number[], budget: number): number[] {
  const out = new Array<number>(lengths.length).fill(0);
  let left = Math.max(0, budget);
  const order = lengths.map((l, i) => [l, i] as const).sort((a, b) => a[0] - b[0]);
  for (const [k, [len, i]] of order.entries()) {
    const fair = Math.floor(left / (order.length - k));
    out[i] = Math.min(len, fair);
    left -= out[i];
  }
  return out;
}

const kb = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} kB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
