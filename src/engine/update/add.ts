// Adding new text to a hand-made page: a copy of the page's own element for a neighbouring piece of the same kind
// (a bullet next to a bullet, a slide's section next to a slide's section), filled with the new text.
import type { Element, ElementContent, Nodes, Root } from 'hast';
import { nodeAtPath } from '../document';
import { enclosingBlock, type DocIndex } from '../doc-index';
import type { Location, PageText } from './locate';
import { normalizeText } from './normalize';

/** Elements that are content of their own (never emptied away, never copied with new text). */
export const KEEP_TAGS = new Set(['img', 'picture', 'svg', 'video', 'audio', 'iframe', 'canvas', 'object', 'embed', 'input', 'select', 'textarea', 'button', 'script', 'style', 'template', 'math']);
/** Never removed or copied as a whole. */
export const NEVER_REMOVE = new Set(['body', 'main', 'html']);
/** A piece's own element is never one of these when it is a copy for one piece (they hold slides, not bullets). */
const SECTIONING = new Set(['section', 'article', 'main', 'body', 'header', 'footer', 'nav', 'aside']);
const INLINE = new Set(['span', 'strong', 'em', 'b', 'i', 'u', 's', 'a', 'small', 'mark', 'sup', 'sub', 'code', 'abbr', 'cite', 'q', 'del', 'ins', 'font', 'label', 'time']);
const MEDIA = new Set(['img', 'picture', 'figure', 'video', 'audio', 'iframe']);

export function hasKeptContent(node: Nodes): boolean {
  if (node.type !== 'element' && node.type !== 'root') return false;
  return node.children.some((c) => c.type === 'element' && (KEEP_TAGS.has(c.tagName) || hasKeptContent(c)));
}

const textAt = (ix: DocIndex, text: PageText, path: number[]) => {
  const r = ix.ranges.get(path.join('.'));
  return r ? normalizeText(text.raw.slice(r.start, r.end)).text : '';
};

/**
 * The page element that belongs to one located piece of text: the largest element around it holding only that text
 * (and no images or other content). `forCopy`: never a sectioning element (those hold slides). Its path.
 */
export function ownBlock(ix: DocIndex, text: PageText, loc: Location, forCopy = false): number[] | undefined {
  const block = enclosingBlock(ix, loc.start);
  if (!block) return undefined;
  const found = normalizeText(text.raw.slice(loc.start, loc.end)).text;
  const holdsOnly = (p: number[]) => {
    const node = nodeAtPath(ix.doc.tree, p);
    if (node?.type !== 'element' || NEVER_REMOVE.has(node.tagName) || hasKeptContent(node)) return false;
    if (forCopy && SECTIONING.has(node.tagName)) return false;
    const r = ix.ranges.get(p.join('.'));
    if (!r || r.start > loc.start || r.end < loc.end) return false;
    const own = textAt(ix, text, p);
    return own === loc.unit.norm.text || own === found;
  };
  let path = [...block.parent, block.start];
  if (!holdsOnly(path)) return undefined;
  while (path.length > 1 && holdsOnly(path.slice(0, -1))) path = path.slice(0, -1);
  return path;
}

/**
 * The element holding a slide's pieces in the page: the smallest one around all of them, widened while its parent holds
 * nothing more. Undefined when it would also hold another slide's pieces (or is the whole page).
 */
export function slideContainer(ix: DocIndex, text: PageText, locs: Location[], others: Location[]): number[] | undefined {
  if (!locs.length) return undefined;
  const start = Math.min(...locs.map((l) => l.start));
  const end = Math.max(...locs.map((l) => l.end));
  const first = enclosingBlock(ix, start);
  if (!first) return undefined;
  const covers = (p: number[]) => {
    const r = ix.ranges.get(p.join('.'));
    return !!r && r.start <= start && r.end >= end;
  };
  let path = [...first.parent, first.start];
  while (path.length > 1 && !covers(path)) path = path.slice(0, -1);
  if (!covers(path)) return undefined;
  const ok = (p: number[]) => {
    const node = nodeAtPath(ix.doc.tree, p);
    if (node?.type !== 'element' || NEVER_REMOVE.has(node.tagName)) return false;
    const r = ix.ranges.get(p.join('.'))!;
    return !others.some((o) => o.start < r.end && r.start < o.end);
  };
  if (!ok(path)) return undefined;
  while (path.length > 1 && ok(path.slice(0, -1)) && textAt(ix, text, path.slice(0, -1)) === textAt(ix, text, path)) path = path.slice(0, -1);
  return path;
}

/** A deep copy without ids (they must stay unique). */
export function copyElement(el: Element): Element {
  const copy = structuredClone(el);
  const strip = (n: Element) => {
    delete n.properties.id;
    for (const c of n.children) if (c.type === 'element') strip(c);
  };
  strip(copy);
  return copy;
}

/** Put `value` in an element as its only text, keeping the element and the inline element its first text is in. */
export function fillText(el: Element, value: string) {
  let filled = false;
  const walk = (n: Element) => {
    for (const c of n.children) {
      if (c.type === 'text') {
        // Decorative text (a ✓ or • typed in the page) stays; the first real text takes the new text.
        if (!filled && normalizeText(c.value).text) {
          const lead = /^\s*/.exec(c.value)![0];
          const tail = /\s*$/.exec(c.value)![0];
          c.value = lead + value + tail;
          filled = true;
        } else if (filled && normalizeText(c.value).text) c.value = '';
      } else if (c.type === 'element' && !KEEP_TAGS.has(c.tagName)) walk(c);
    }
  };
  walk(el);
  if (!filled) el.children.push({ type: 'text', value });
  pruneEmpty(el);
}

/** Remove inline elements left without text (a <strong> that held a number of the old text). */
export function pruneEmpty(el: Element) {
  el.children = el.children.filter((c) => {
    if (c.type !== 'element') return c.type !== 'text' || c.value !== '';
    pruneEmpty(c);
    return !(INLINE.has(c.tagName) && !hasText(c) && !hasKeptContent(c));
  });
}

const hasText = (n: Nodes): boolean => (n.type === 'text' ? n.value.trim() !== '' : 'children' in n ? n.children.some(hasText) : false);

/** In a copied slide: text outside the filled elements goes (it belonged to the other slide), and so do pictures. */
export function clearOtherText(el: Element, keep: Set<Element>) {
  const walk = (n: Element) => {
    n.children = n.children.filter((c) => !(c.type === 'element' && MEDIA.has(c.tagName)));
    for (const c of n.children) {
      if (c.type === 'element' && keep.has(c)) continue;
      if (c.type === 'text' && c.value.trim()) c.value = '';
      else if (c.type === 'element' && !KEEP_TAGS.has(c.tagName)) walk(c);
    }
    n.children = n.children.filter((c) => !(c.type === 'element' && !keep.has(c) && !KEEP_TAGS.has(c.tagName) && !hasText(c) && !hasKeptContent(c) && c.tagName !== 'br' && c.tagName !== 'hr'));
  };
  walk(el);
}

/** Insert nodes next to an element, wherever it is now. */
export function insertNextTo(tree: Root, target: Element, side: 'before' | 'after', nodes: ElementContent[]): boolean {
  const find = (parent: Root | Element): boolean => {
    const i = (parent.children as Nodes[]).indexOf(target);
    if (i >= 0) {
      parent.children.splice(side === 'before' ? i : i + 1, 0, ...(nodes as typeof parent.children));
      return true;
    }
    return parent.children.some((c) => c.type === 'element' && find(c));
  };
  return find(tree);
}
