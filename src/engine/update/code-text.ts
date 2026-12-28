// Text a page's own scripts write when it runs (labels in a drawing, list items built from an array, …): found in the
// scripts' string literals, so "Update from new version" can change it there. Only pages brought in with their code
// kept (Document Source `html.keepCode`) have scripts.
import type { Element, Root, Text } from 'hast';
import type { CmsDocument } from '../types';
import { isWordChar, normalizeText } from './normalize';
import type { Unit } from './units';

/** Where a script's source lives: a text node of a `<script>` in the page, or a snippet asset's JS (head scripts). */
export type CodeOwner = { kind: 'script'; node: Text } | { kind: 'asset'; index: number };

/** A piece of visible text inside a string literal: the whole literal, or a run of text between HTML tags in it. */
export interface CodeString {
  owner: CodeOwner;
  /** The text the page shows (escapes decoded, tags left out). */
  text: string;
  /** For each character of `text`: where it starts and ends in the script's source. */
  starts: number[];
  ends: number[];
  /** The literal's quote, for writing new text back. */
  quote: "'" | '"' | '`';
  /** The text sits between HTML tags in the literal: new text is HTML-escaped. */
  html: boolean;
}

export interface CodeLocation {
  unit: Unit;
  piece: CodeString;
  /** The unit's range in `piece.text`. */
  start: number;
  end: number;
  confidence: number;
  ambiguous?: boolean;
  /** Picked by hand (or a suggestion accepted): said in the report. */
  reason?: string;
}

const JS_TYPES = /^(|text\/javascript|application\/javascript|module|application\/json|application\/ld\+json)$/i;

/** Every piece of text in the page's scripts (in the tree) and in its kept head scripts (snippet assets `page-…`). */
export function codeStrings(doc: CmsDocument, tree: Root = doc.tree): CodeString[] {
  const out: CodeString[] = [];
  const walk = (node: Root | Element) => {
    for (const child of node.children) {
      if (child.type !== 'element') continue;
      if (child.tagName === 'script') {
        const type = typeof child.properties.type === 'string' ? child.properties.type.trim() : '';
        if (!JS_TYPES.test(type)) continue;
        for (const t of child.children) if (t.type === 'text') out.push(...stringsIn(t.value, { kind: 'script', node: t }));
      } else walk(child);
    }
  };
  walk(tree);
  (doc.meta.snippetAssets ?? []).forEach((a, index) => {
    if (a.js && a.key.startsWith('page-')) out.push(...stringsIn(a.js, { kind: 'asset', index }));
  });
  return out;
}

/** Tokens after which a `/` starts a regular expression rather than a division. */
const BEFORE_REGEX = /[(,=:[!&|?{};+\-*%<>~^]$/;
const REGEX_KEYWORDS = /(?:^|[^\w$])(return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await)$/;

/** The string literals of a script (template literals in parts, around their `${…}`), as pieces of visible text. */
export function stringsIn(src: string, owner: CodeOwner): CodeString[] {
  const out: CodeString[] = [];
  // Braces opened inside `${…}`: when one closes at depth 0, the template literal goes on.
  const templates: number[] = [];
  let depth = 0;
  let last = ''; // the last significant code (not a comment, string or space), to tell a regex from a division
  let i = 0;
  const literal = (quote: "'" | '"' | '`') => {
    // Decode from i (just after the quote) to the closing quote (or `${` in a template).
    let text = '';
    const starts: number[] = [];
    const ends: number[] = [];
    while (i < src.length) {
      const c = src[i];
      if (c === quote) {
        i++;
        return { text, starts, ends, open: false };
      }
      if (quote === '`' && c === '$' && src[i + 1] === '{') {
        i += 2;
        return { text, starts, ends, open: true };
      }
      if (quote !== '`' && c === '\n') return { text, starts, ends, open: false }; // broken string: stop at the line
      const from = i;
      let value = c;
      if (c === '\\') {
        const d = src[i + 1] ?? '';
        i += 2;
        if (d === 'n') value = '\n';
        else if (d === 't') value = '\t';
        else if (d === 'r') value = '\r';
        else if (d === '\n') value = '';
        else if (d === 'u') {
          const m = /^\{([0-9a-f]+)\}|^([0-9a-f]{4})/i.exec(src.slice(i));
          if (m) {
            value = String.fromCodePoint(parseInt(m[1] ?? m[2], 16));
            i += m[0].length;
          } else value = 'u';
        } else if (d === 'x') {
          const m = /^[0-9a-f]{2}/i.exec(src.slice(i));
          value = m ? String.fromCharCode(parseInt(m[0], 16)) : 'x';
          if (m) i += 2;
        } else value = d;
      } else i++;
      for (const ch of value) {
        for (let k = 0; k < ch.length; k++) {
          text += ch[k];
          starts.push(from);
          ends.push(i);
        }
      }
    }
    return { text, starts, ends, open: false };
  };
  const add = (quote: "'" | '"' | '`', lit: { text: string; starts: number[]; ends: number[] }) => out.push(...pieces(lit, quote, owner));

  while (i < src.length) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i);
      i = nl < 0 ? src.length : nl;
    } else if (c === '/' && src[i + 1] === '*') {
      const close = src.indexOf('*/', i + 2);
      i = close < 0 ? src.length : close + 2;
    } else if (c === "'" || c === '"') {
      i++;
      add(c, literal(c));
      last = 'x';
    } else if (c === '`') {
      i++;
      const lit = literal('`');
      add('`', lit);
      if (lit.open) {
        templates.push(depth);
        depth = 0;
      }
      last = 'x';
    } else if (c === '{') {
      depth++;
      last = c;
      i++;
    } else if (c === '}') {
      if (depth === 0 && templates.length) {
        // The end of a `${…}`: the template literal goes on.
        depth = templates.pop()!;
        i++;
        const lit = literal('`');
        add('`', lit);
        if (lit.open) {
          templates.push(depth);
          depth = 0;
        }
        last = 'x';
      } else {
        depth = Math.max(0, depth - 1);
        last = c;
        i++;
      }
    } else if (c === '/' && (last === '' || BEFORE_REGEX.test(last) || REGEX_KEYWORDS.test(last))) {
      // A regular expression: skip it (classes may hold a `/`).
      i++;
      let inClass = false;
      while (i < src.length && src[i] !== '\n') {
        const d = src[i];
        if (d === '\\') i += 2;
        else {
          if (d === '[') inClass = true;
          else if (d === ']') inClass = false;
          else if (d === '/' && !inClass) break;
          i++;
        }
      }
      i++;
      last = 'x';
    } else if (/\s/.test(c)) {
      i++;
    } else {
      // A word or an operator: remember the code just before the next token.
      const m = /^[\w$]+/.exec(src.slice(i, i + 64));
      const token = m ? m[0] : c;
      last = (last + ' ' + token).slice(-24);
      i += token.length;
    }
  }
  return out;
}

/** A literal's visible text: the whole of it, or each run between HTML tags when it holds markup. */
function pieces(lit: { text: string; starts: number[]; ends: number[] }, quote: "'" | '"' | '`', owner: CodeOwner): CodeString[] {
  const { text, starts, ends } = lit;
  const html = /<\/?[a-z][^<>]*>/i.test(text);
  const runs: [number, number][] = [];
  if (!html) runs.push([0, text.length]);
  else {
    const tag = /<\/?[a-z][^<>]*>|<!--[\s\S]*?-->/gi;
    let at = 0;
    for (let m = tag.exec(text); m; m = tag.exec(text)) {
      runs.push([at, m.index]);
      at = m.index + m[0].length;
    }
    runs.push([at, text.length]);
  }
  const out: CodeString[] = [];
  for (let [s, e] of runs) {
    while (s < e && /\s/.test(text[s])) s++;
    while (e > s && /\s/.test(text[e - 1])) e--;
    // Only text with letters: numbers, ids and single symbols are not what a reader sees as text.
    if (e - s < 2 || !/\p{L}/u.test(text.slice(s, e))) continue;
    const piece = text.slice(s, e);
    // Code, not text: CSS, selectors, URLs, file names, identifiers.
    if (!html && looksLikeCode(piece)) continue;
    out.push({ owner, text: piece, starts: starts.slice(s, e), ends: ends.slice(s, e), quote, html });
  }
  return out;
}

function looksLikeCode(s: string): boolean {
  if (!/\s/.test(s)) return !/^\p{Lu}?\p{Ll}+$/u.test(s) && !/^\p{Lu}+$/u.test(s); // one word: keep plain words only
  return /[{};]|=>|\b(var|const|let|function)\b|^[.#][\w-]+|\w\(|^https?:/.test(s);
}

/**
 * Find units that are not on the page as text in its scripts' strings: a piece that is the unit's text (the same once
 * normalised), else a longer piece holding it on word boundaries. Units without letters are left out (numbers such
 * as "1" are usually counted by the script).
 */
export function locateInCode(pieces: CodeString[], units: Unit[]): Map<Unit, CodeLocation> {
  const out = new Map<Unit, CodeLocation>();
  if (!pieces.length) return out;
  const norms = pieces.map((p) => normalizeText(p.text));
  // A piece is used once: the first unit (in order) that is its text takes it.
  const used = new Set<CodeString>();
  for (const u of units) {
    const pat = u.norm.text;
    if (!/\p{L}/u.test(pat)) continue;
    const whole = pieces.filter((p, k) => norms[k].text === pat && !used.has(p));
    if (whole.length) {
      const piece = whole[0];
      used.add(piece);
      out.set(u, { unit: u, piece, start: 0, end: piece.text.length, confidence: whole.length === 1 ? 1 : 0.85, ...(whole.length > 1 && { ambiguous: true }) });
      continue;
    }
    if (pat.length < 6) continue;
    const inside: { piece: CodeString; start: number; end: number }[] = [];
    pieces.forEach((p, k) => {
      const n = norms[k];
      for (let at = n.text.indexOf(pat); at >= 0; at = n.text.indexOf(pat, at + 1)) {
        const end = at + pat.length;
        if ((isWordChar(pat[0]) && isWordChar(n.text[at - 1])) || (isWordChar(pat[pat.length - 1]) && isWordChar(n.text[end]))) continue;
        const rawEnd = end >= n.text.length ? p.text.length : n.map[end - 1] + 1;
        inside.push({ piece: p, start: n.map[at], end: rawEnd });
      }
    });
    if (!inside.length) continue;
    out.set(u, { unit: u, ...inside[0], confidence: inside.length === 1 ? 0.9 : 0.8, ...(inside.length > 1 && { ambiguous: true }) });
  }
  return out;
}

/** New text written as it goes in the literal: escaped for its quote, and as HTML when it sits between tags. */
export function encodeForLiteral(text: string, quote: "'" | '"' | '`', html: boolean): string {
  let s = html ? text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : text;
  s = s.replace(/\\/g, '\\\\').replace(/\r/g, '\\r').replace(/\t/g, '\\t');
  if (quote === '`') s = s.replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
  else s = s.replace(new RegExp(quote, 'g'), `\\${quote}`).replace(/\n/g, '\\n');
  return s;
}

export interface CodeEdit {
  owner: CodeOwner;
  /** Range in the script's source. */
  start: number;
  end: number;
  text: string;
}

/** The source edit that puts `text` in place of characters `from`..`to` of a piece. */
export function codeEdit(piece: CodeString, from: number, to: number, text: string): CodeEdit {
  const start = from < piece.starts.length ? piece.starts[from] : piece.ends[piece.ends.length - 1];
  const end = to > from ? piece.ends[to - 1] : start;
  return { owner: piece.owner, start, end, text: encodeForLiteral(text, piece.quote, piece.html) };
}

/** Apply edits to the scripts (each source from its end, so offsets stay valid). Returns the new snippet assets. */
export function applyCodeEdits(doc: CmsDocument, edits: CodeEdit[]): CmsDocument['meta']['snippetAssets'] {
  const assets = doc.meta.snippetAssets?.map((a) => ({ ...a }));
  const groups = new Map<Text | number, CodeEdit[]>();
  for (const e of edits) {
    const key = e.owner.kind === 'script' ? e.owner.node : e.owner.index;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  for (const [key, list] of groups) {
    list.sort((x, y) => y.start - x.start);
    let src = typeof key === 'number' ? assets![key].js! : key.value;
    let limit = Infinity;
    for (const e of list) {
      if (e.end > limit) continue; // overlapping edits: the later one wins
      src = src.slice(0, e.start) + e.text + src.slice(e.end);
      limit = e.start;
    }
    if (typeof key === 'number') assets![key].js = src;
    else key.value = src;
  }
  return assets;
}
