// Checks what the person gives the assistant before it is sent: a request naming files, headings, slides, classes
// or quoted text the project does not have (with what it probably meant), and problems already in the project's
// files and nodes. Pure TS.
import { similarity } from '../engine';
import type { ProjectInventory } from './inventory';

export interface RequestFinding {
  message: string;
  /** What the person probably meant. */
  suggestion?: string;
}

const FILE_NAME = /[\p{L}\p{N}_ .()-]*[\p{L}\p{N}_)-]\.(?:html?|docx|pptx|json|png|jpe?g|gif|webp|svg|avif|mp4|webm|mov|m4v)\b/giu;
const QUOTED = /“([^”]{3,80})”|"([^"]{3,80})"|‘([^’]{3,80})’|(?<![\p{L}\p{N}])'([^']{3,80})'(?![\p{L}\p{N}])/gu;
const CLASS_OR_ID = /(?<![\p{L}\p{N}_/.-])([.#])([A-Za-z][\w-]*)/gu;
const SLIDE = /\bslides?\s+(\d+)(?:\s*(?:-|–|to)\s*(\d+))?/gi;
const EXTENSIONS = new Set(['html', 'htm', 'docx', 'pptx', 'json', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'mp4', 'webm', 'css', 'js']);

/** The closest of `candidates` to `word`, when it is close enough to be what was meant. */
export function closest(word: string, candidates: Iterable<string>, atLeast = 0.6): string | undefined {
  let best: string | undefined;
  let score = atLeast;
  const w = word.toLowerCase();
  for (const c of candidates) {
    const s = similarity(w, c.toLowerCase(), atLeast);
    if (s > score || (s === score && !best)) {
      best = c;
      score = s;
    }
  }
  return best;
}

/** Things the request names that the project does not have. */
export function checkRequest(request: string, inv: ProjectInventory): RequestFinding[] {
  const out: RequestFinding[] = [];
  const files = [...inv.documents.map((d) => d.name), ...inv.media.map((m) => m.name)];
  const lowerFiles = new Set(files.map((f) => f.toLowerCase()));
  const named = new Set<string>();
  for (const m of request.matchAll(FILE_NAME)) {
    const name = m[0].trim().replace(/^(?:the|a|an|file|from|in|into|load|use)\s+/i, '');
    // Longest file name in the project that the mention ends with (requests say "load my guide.docx").
    const exact = files.find((f) => name.toLowerCase().endsWith(f.toLowerCase()));
    if (exact || lowerFiles.has(name.toLowerCase())) {
      named.add((exact ?? name).toLowerCase());
      continue;
    }
    const base = name.split(/\s+/).pop()!;
    const suggestion = closest(base, files, 0.5);
    out.push({
      message: `There is no file “${base}” in the project${suggestion ? '' : ': upload it in a Document Source (documents) or an Insert node (pictures, videos) first'}`,
      ...(suggestion && { suggestion }),
    });
  }

  const headings = inv.documents.flatMap((d) => [...d.outline.map((h) => h.text), ...(d.slides ?? []).flatMap((s) => (s.title ? [s.title] : []))]);
  const haystack = [
    ...inv.documents.map((d) => d.text.toLowerCase()),
    ...headings.map((h) => h.toLowerCase()),
    ...inv.documents.flatMap((d) => [...d.classes.map(([c]) => c), ...d.ids, ...d.images.flatMap((i) => [i.name, i.alt]), ...(d.jsonPaths ?? [])].map((x) => x.toLowerCase())),
    ...files.map((f) => f.toLowerCase()),
  ];
  for (const m of request.matchAll(QUOTED)) {
    const phrase = (m[1] ?? m[2] ?? m[3] ?? m[4]).trim();
    if (!phrase || named.has(phrase.toLowerCase())) continue;
    const p = phrase.toLowerCase().replace(/\s+/g, ' ');
    if (haystack.some((h) => h.replace(/\s+/g, ' ').includes(p))) continue;
    // Text the person wants added is quoted too: only report it when it looks like a name for something there.
    const suggestion = closest(phrase, headings, 0.55);
    if (suggestion) out.push({ message: `Nothing in the documents is called “${phrase}”`, suggestion });
  }

  const classes = new Set(inv.documents.flatMap((d) => d.classes.map(([c]) => c)));
  const ids = new Set(inv.documents.flatMap((d) => d.ids));
  if (inv.documents.length) {
    for (const m of request.matchAll(CLASS_OR_ID)) {
      const [, sign, name] = m;
      if (EXTENSIONS.has(name.toLowerCase())) continue;
      const pool = sign === '.' ? classes : ids;
      if (pool.has(name)) continue;
      const suggestion = closest(name, pool, 0.5);
      out.push({ message: `No document has ${sign === '.' ? 'the class' : 'the id'} “${sign}${name}”`, ...(suggestion && { suggestion: `${sign}${suggestion}` }) });
    }
  }

  const decks = inv.documents.filter((d) => d.kind === 'pptx' && d.slides);
  if (decks.length) {
    const most = Math.max(...decks.map((d) => d.slides!.length));
    for (const m of request.matchAll(SLIDE)) {
      const n = Math.max(Number(m[1]), Number(m[2] ?? m[1]));
      if (n > most) out.push({ message: `There is no slide ${n}: ${decks.length === 1 ? `${decks[0].name} has` : 'the largest deck has'} ${most} slide${most === 1 ? '' : 's'}` });
    }
  }
  return dedupe(out);
}

/** Problems already in the project: files that cannot be read or are empty, nodes that fail, wait or have problems. */
export function projectIssues(inv: ProjectInventory): string[] {
  const out: string[] = [];
  const names = new Map<string, number>();
  for (const d of inv.documents) {
    names.set(d.name.toLowerCase(), (names.get(d.name.toLowerCase()) ?? 0) + 1);
    if (d.error) out.push(`${d.name} could not be read: ${d.error}`);
    else if (!d.text.trim() && !d.images.length) out.push(`${d.name} has no text and no pictures`);
    if (d.kind === 'pptx' && d.slides && !d.slides.some((s) => s.included !== false)) out.push(`${d.name}: none of its slides are included (check "Which slides" and hidden slides)`);
  }
  for (const m of inv.media) names.set(m.name.toLowerCase(), (names.get(m.name.toLowerCase()) ?? 0) + 1);
  for (const [name, n] of names) if (n > 1) out.push(`The file name “${name}” is used ${n} times: refer to the files by node instead`);
  for (const n of inv.nodes) {
    const who = `${n.id}${n.name ? ` “${n.name}”` : ''}`;
    if (n.status === 'error') out.push(`${who} fails: ${n.message ?? 'error'}`);
    else if (n.status === 'waiting') out.push(`${who} waits: ${n.message ?? 'for its input'}`);
    for (const p of n.problems) out.push(`${who} has a problem: ${p}`);
  }
  return out;
}

const dedupe = (list: RequestFinding[]) => list.filter((f, i) => list.findIndex((g) => g.message === f.message) === i);
