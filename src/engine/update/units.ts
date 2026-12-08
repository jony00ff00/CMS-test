// A document as units of text (one per paragraph, bullet, heading, table cell…), grouped by slide for decks.
import { nodeAtPath } from '../document';
import { enclosingBlock, indexDocument, slidesOf, type DocIndex, type SlideInfo } from '../doc-index';
import type { CmsDocument } from '../types';
import { normalizeText, type Normalized } from './normalize';

export type UnitPart = 'title' | 'body' | 'notes' | 'table';

export interface Unit {
  /** Position among the document's units, from 0. */
  index: number;
  /** The unit's text as it appears in the text index (trimmed). */
  text: string;
  norm: Normalized;
  /** Its range in the document's text index. */
  start: number;
  end: number;
  /** The slide it is on (decks only). */
  slide?: { number: number; title?: string };
  part: UnitPart;
  /** The tag of the block around it (p, li, h2, td…). */
  tag: string;
}

export interface UnitGroup {
  /** A slide's number and title; undefined for a document without slides (or text outside them). */
  slide?: { number: number; title?: string };
  titleNorm: string;
  units: Unit[];
}

export interface DocumentUnits {
  ix: DocIndex;
  units: Unit[];
  /** One group per slide in deck order, or one group for a document without slides. */
  groups: UnitGroup[];
  hasSlides: boolean;
}

const startsWith = (path: number[], prefix: number[] | undefined) =>
  !!prefix && prefix.length <= path.length && prefix.every((v, i) => path[i] === v);

/** Split a document into units of text. Speaker notes are left out unless `includeNotes`. */
export function documentUnits(doc: CmsDocument, options: { includeNotes?: boolean } = {}): DocumentUnits {
  const ix = indexDocument(doc);
  const slides = slidesOf(ix);
  const text = ix.text.text;
  const units: Unit[] = [];
  const bySlide = new Map<SlideInfo | undefined, Unit[]>();
  let lineStart = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i < text.length && text[i] !== '\n') continue;
    let start = lineStart;
    let end = i;
    lineStart = i + 1;
    while (start < end && /\s/.test(text[start])) start++;
    while (end > start && /\s/.test(text[end - 1])) end--;
    if (start === end) continue;
    const raw = text.slice(start, end);
    const norm = normalizeText(raw);
    if (!norm.text) continue;
    const slide = slides.find((s) => start >= s.range.start && start < s.range.end);
    const block = enclosingBlock(ix, start);
    const blockPath = block ? [...block.parent, block.start] : [];
    const el = nodeAtPath(ix.doc.tree, blockPath);
    const tag = el?.type === 'element' ? el.tagName : 'p';
    let part: UnitPart = 'body';
    if (slide && startsWith(blockPath, slide.notesPath)) part = 'notes';
    else if (slide && startsWith(blockPath, slide.titlePath)) part = 'title';
    else if (inTable(ix, blockPath)) part = 'table';
    if (part === 'notes' && !options.includeNotes) continue;
    const unit: Unit = {
      index: units.length,
      text: raw,
      norm,
      start,
      end,
      ...(slide && { slide: { number: slide.number, ...(slide.title && { title: slide.title }) } }),
      part,
      tag,
    };
    units.push(unit);
    const list = bySlide.get(slide);
    if (list) list.push(unit);
    else bySlide.set(slide, [unit]);
  }
  const groups: UnitGroup[] = [];
  const outside = bySlide.get(undefined);
  if (slides.length) {
    for (const s of slides) {
      groups.push({ slide: { number: s.number, ...(s.title && { title: s.title }) }, titleNorm: normalizeText(s.title ?? '').text, units: bySlide.get(s) ?? [] });
    }
    // Text outside the slides (rare) is its own group, first.
    if (outside) groups.unshift({ titleNorm: '', units: outside });
  } else {
    groups.push({ titleNorm: '', units: outside ?? [] });
  }
  return { ix, units, groups, hasSlides: slides.length > 0 };
}

function inTable(ix: DocIndex, path: number[]): boolean {
  for (let depth = path.length; depth >= 1; depth--) {
    const node = nodeAtPath(ix.doc.tree, path.slice(0, depth));
    if (node?.type === 'element' && (node.tagName === 'td' || node.tagName === 'th')) return true;
  }
  return false;
}

/** "slide 3 “Title”", or "" for a document without slides. */
export function slideName(slide: { number: number; title?: string } | undefined): string {
  if (!slide) return '';
  return slide.title ? `slide ${slide.number} “${shorten(slide.title, 40)}”` : `slide ${slide.number}`;
}

export function shorten(text: string, max = 60): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}
