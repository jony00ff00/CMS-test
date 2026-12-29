// Suggestions from Claude for changes the node could not place: a request (the changes still unmatched, the page's
// text as numbered blocks and its scripts' strings) and the answer (pairs: change → block or string, with a reason).
// The same files go to the Claude API from the app, or to Claude Code on your own computer (`npm run matches`).
// Claude only pairs; the app checks every pair and makes the change itself.
import { buildTextIndex } from '../document';
import { hashString } from '../hash';
import type { CmsDocument } from '../types';
import { codeStrings } from './code-text';
import { diffVersions } from './diff';
import { normalizeText } from './normalize';
import { documentUnits, type Unit } from './units';
import { updateFromVersion, type UpdateChange, type UpdateOptions } from './apply';

export const REQUEST_FORMAT = 'node-cms-update-matches-request';
export const ANSWER_FORMAT = 'node-cms-update-matches';

/** At most this many characters of page text go into one request (the rest is left out, with a note). */
const MAX_PAGE_CHARS = 60_000;

export interface MatchRequestChange {
  /** The change's key (`UpdateChange.key`). */
  id: string;
  kind: 'changed' | 'removed';
  slide?: { number: number; title?: string };
  /** The original's text, and the new version's (changed only). */
  old: string;
  new?: string;
  /** Why the node did not change it: not found, or found only roughly (its guess). */
  status: string;
  guess?: { block: string; reason?: string; confidence?: number };
  /** The original's text just before and after it, and where the node found that text in the page. */
  before?: { text: string; block?: string; code?: string };
  after?: { text: string; block?: string; code?: string };
}

export interface MatchRequest {
  format: typeof REQUEST_FORMAT;
  version: 1;
  /** Ties an answer to this request: the page's text and the changes asked about. */
  id: string;
  instructions: string;
  page: {
    name?: string;
    /** The page's text, block by block (paragraphs, headings, list items, cells), in order. */
    blocks: { id: string; text: string }[];
    /** Strings in the page's scripts: text a script writes when the page runs. */
    code: { id: string; text: string }[];
    /** Set when blocks were left out for length. */
    truncated?: boolean;
  };
  changes: MatchRequestChange[];
}

export interface MatchAnswerItem {
  /** A change's `id` from the request. */
  change: string;
  /** A block id ("b12") or a code string id ("c3") of the request's page. */
  target: string;
  /** Only part of the block: the exact text of that part, as it is in the block. */
  text?: string;
  /** What that text (the block, the part or the string) should say now: the page's own wording with the change made. */
  new_text?: string;
  /** Why this is the place, in a sentence. */
  reason: string;
  /** 0–1. */
  confidence?: number;
}

export interface MatchAnswer {
  format: typeof ANSWER_FORMAT;
  version: 1;
  /** The request's `id`. */
  request: string;
  matches: MatchAnswerItem[];
}

/** A checked pair, ready to become a pin. */
export interface MatchSuggestion {
  change: string;
  original: { text: string; slide?: number };
  old: string;
  new?: string;
  target: { kind: 'range'; start: number; end: number; text: string } | { kind: 'code'; text: string; occurrence: number };
  /** What the place should say now (Claude's `new_text`); else the new version's text. */
  replacement?: string;
  reason: string;
  confidence?: number;
}

export const MATCH_INSTRUCTIONS = `You help a content tool update a web page that someone made by hand from a document (often a slide deck). The tool compared two versions of the document and tried to find each changed piece of text in the page, so it can make the same change there. It could not place the changes listed under "changes".

For each change, find the place in the page that holds the same piece of content, even if the page words it differently, shortens it, splits or merges it, or a script draws it:
- "page.blocks" is the page's visible text, block by block, in order (ids "b1", "b2", …).
- "page.code" lists the strings in the page's scripts (ids "c1", …): text the page draws when it runs, such as chart labels or steps built from an array.
- "before" / "after" give the original's text around the change and the block (or string) where the tool found that text: the change is usually near there.
- "guess" is the tool's own unsure guess, if any.

Answer with one match per change you can place: "change" (its id), "target" (a block id or a code string id), "reason" (one short sentence: why this is the same content), "confidence" (0 to 1). If the change is only part of a block, add "text": the exact part of that block's text to replace, copied character for character. For a "changed" change, also give "new_text": what that block, part or string should say now, keeping the page's own wording and style and making only the change between "old" and "new" (for example the page says "Meet at 9 am", old "at 9:00", new "at 9:30": new_text "Meet at 9:30 am"). For a "removed" change leave new_text out. Leave out a change rather than guess: a place you are not fairly sure of (below 0.5) is worse than none. Never pair two changes with the same place.`;

/** The page's text as blocks (one per line of its text index) with their ranges. */
export function pageBlocks(page: CmsDocument): { id: string; text: string; start: number; end: number }[] {
  const raw = buildTextIndex(page.tree).text;
  const out: { id: string; text: string; start: number; end: number }[] = [];
  let from = 0;
  for (let i = 0; i <= raw.length; i++) {
    if (i < raw.length && raw[i] !== '\n') continue;
    let s = from;
    let e = i;
    while (s < e && /\s/.test(raw[s])) s++;
    while (e > s && /\s/.test(raw[e - 1])) e--;
    if (e > s) out.push({ id: `b${out.length + 1}`, text: raw.slice(s, e), start: s, end: e });
    from = i + 1;
  }
  return out;
}

/** The page's scripts' strings, each once, with the occurrence of its text among the strings (for a code pin). */
export function pageCodeStrings(page: CmsDocument): { id: string; text: string; occurrence: number }[] {
  const seen = new Map<string, number>();
  return codeStrings(page).map((p, i) => {
    const norm = normalizeText(p.text).text;
    const occurrence = seen.get(norm) ?? 0;
    seen.set(norm, occurrence + 1);
    return { id: `c${i + 1}`, text: p.text, occurrence };
  });
}

const UNMATCHED = new Set(['not-found', 'low-confidence', 'conflict']);

/** The changes the node could not place, with what Claude needs to place them. Undefined when there are none. */
export function matchRequest(page: CmsDocument, original: CmsDocument, updated: CmsDocument, options: UpdateOptions = {}, name?: string): MatchRequest | undefined {
  const a = documentUnits(original, { includeNotes: options.includeNotes });
  const b = documentUnits(updated, { includeNotes: options.includeNotes });
  const diff = diffVersions(a, b);
  const result = updateFromVersion(page, original, updated, options);
  const byKey = new Map(result.changes.map((c) => [c.key, c]));
  const blocks = pageBlocks(page);
  const code = pageCodeStrings(page);
  const blockAt = (start: number) => blocks.find((x) => x.start <= start && start < x.end + 1)?.id;
  const codeId = (text: string) => code.find((c) => c.text === text)?.id;
  const placeOf = (u: Unit | undefined) => {
    if (!u) return undefined;
    const p = result.places[u.index];
    const at = p && ('code' in p ? { code: codeId(p.code) } : p.how === 'position' ? {} : { block: blockAt(p.start) });
    return { text: u.text, ...at };
  };
  const changes: MatchRequestChange[] = [];
  for (const change of diff.changes) {
    if (change.kind === 'added') continue;
    const report = byKey.get(change.key) as UpdateChange | undefined;
    if (!report || !UNMATCHED.has(report.status)) continue;
    // Already found in the page's scripts (a removal there waits for "Apply anyway"): nothing for Claude to place.
    if (report.inCode) continue;
    const u = change.old;
    const p = result.places[u.index];
    changes.push({
      id: change.key,
      kind: change.kind,
      ...(u.slide && { slide: u.slide }),
      old: u.text,
      ...(change.kind === 'changed' && { new: change.new.text }),
      status: report.status === 'not-found' ? 'not found' : report.status === 'conflict' ? 'found, but the page words it differently' : 'found only roughly',
      ...(p && !('code' in p) && report.status !== 'not-found' && { guess: { block: blockAt(p.start)!, ...(report.reason && { reason: report.reason }), ...(report.confidence !== undefined && { confidence: report.confidence }) } }),
      ...(u.index > 0 && a.units[u.index - 1].slide?.number === u.slide?.number && { before: placeOf(a.units[u.index - 1]) }),
      ...(u.index + 1 < a.units.length && a.units[u.index + 1].slide?.number === u.slide?.number && { after: placeOf(a.units[u.index + 1]) }),
    });
  }
  if (!changes.length) return undefined;
  // Long pages: the blocks first, up to the limit (the changes' neighbours are kept).
  let total = 0;
  const keep = new Set(changes.flatMap((c) => [c.before?.block, c.after?.block, c.guess?.block]).filter(Boolean) as string[]);
  const kept = blocks.filter((x) => {
    total += x.text.length;
    return total <= MAX_PAGE_CHARS || keep.has(x.id);
  });
  const pagePart = { ...(name && { name }), blocks: kept.map(({ id, text }) => ({ id, text })), code: code.map(({ id, text }) => ({ id, text })), ...(kept.length < blocks.length && { truncated: true }) };
  const id = hashString(JSON.stringify([pagePart, changes.map((c) => [c.id, c.old, c.new])]));
  return { format: REQUEST_FORMAT, version: 1, id, instructions: MATCH_INSTRUCTIONS, page: pagePart, changes };
}

/** The JSON schema of an answer's matches (for structured output). */
export const ANSWER_SCHEMA = {
  type: 'object',
  properties: {
    matches: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          change: { type: 'string' },
          target: { type: 'string' },
          text: { type: 'string' },
          new_text: { type: 'string' },
          reason: { type: 'string' },
          confidence: { type: 'number' },
        },
        required: ['change', 'target', 'reason'],
        additionalProperties: false,
      },
    },
  },
  required: ['matches'],
  additionalProperties: false,
} as const;

/**
 * Check an answer against its request (and the page as it is now): each pair names a change asked about and a place
 * that exists; a part's text must be in its block. Returns the usable pairs, and a note for each one left out.
 */
export function readMatchAnswer(request: MatchRequest, page: CmsDocument, answer: unknown): { suggestions: MatchSuggestion[]; errors: string[] } {
  const errors: string[] = [];
  const data = answer as Partial<MatchAnswer> | undefined;
  if (!data || typeof data !== 'object' || !Array.isArray(data.matches)) return { suggestions: [], errors: ['The answer has no list of matches'] };
  if (data.request !== undefined && data.request !== request.id) errors.push('The answer was made for another request (the page or the changes have changed since): its pairs were checked against the page as it is now');
  const blocks = new Map(pageBlocks(page).map((b) => [b.id, b]));
  const code = new Map(pageCodeStrings(page).map((c) => [c.id, c]));
  const changes = new Map(request.changes.map((c) => [c.id, c]));
  const used = new Set<string>();
  const suggestions: MatchSuggestion[] = [];
  data.matches.forEach((m, i) => {
    const n = `Match ${i + 1}`;
    if (!m || typeof m.change !== 'string' || typeof m.target !== 'string') return errors.push(`${n}: it needs a change and a target`);
    const change = changes.get(m.change);
    if (!change) return errors.push(`${n}: “${m.change}” is not one of the changes asked about`);
    if (used.has(m.change)) return errors.push(`${n}: the change “${short(change.old)}” is matched twice; the first one is kept`);
    const reason = typeof m.reason === 'string' && m.reason.trim() ? m.reason.trim() : 'No reason given';
    const confidence = typeof m.confidence === 'number' && m.confidence >= 0 && m.confidence <= 1 ? m.confidence : undefined;
    const replacement = change.kind === 'changed' && typeof m.new_text === 'string' && m.new_text.trim() ? m.new_text.trim() : undefined;
    const base = { ...(replacement !== undefined && { replacement }), change: change.id, original: { text: change.old, ...(change.slide && { slide: change.slide.number }) }, old: change.old, ...(change.new !== undefined && { new: change.new }), reason, ...(confidence !== undefined && { confidence }) };
    const c = code.get(m.target);
    if (c) {
      used.add(m.change);
      suggestions.push({ ...base, target: { kind: 'code', text: c.text, occurrence: c.occurrence } });
      return;
    }
    const block = blocks.get(m.target);
    if (!block) return errors.push(`${n}: “${m.target}” is not a block or string of the page`);
    let start = block.start;
    let end = block.end;
    if (typeof m.text === 'string' && m.text.trim() && m.text.trim() !== block.text) {
      const at = block.text.indexOf(m.text.trim());
      if (at < 0) return errors.push(`${n}: “${short(m.text)}” is not in block ${block.id}`);
      start = block.start + at;
      end = start + m.text.trim().length;
    }
    if (suggestions.some((s) => s.target.kind === 'range' && s.target.start < end && start < s.target.end)) return errors.push(`${n}: its place is already taken by another match`);
    used.add(m.change);
    suggestions.push({ ...base, target: { kind: 'range', start, end, text: block.text.slice(start - block.start, end - block.start) } });
  });
  return { suggestions, errors };
}

const short = (s: string) => (s.length > 40 ? `${s.slice(0, 39)}…` : s);

/** The user message for a request (the instructions are the system prompt). */
export function requestMessage(request: MatchRequest): string {
  const { instructions: _instructions, ...rest } = request;
  return `Here is the request as JSON. Answer with the matches.\n\n${JSON.stringify(rest, null, 1)}`;
}
