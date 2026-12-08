// Checks a node's settings before anything runs: settings that cannot work (CSS that does not parse, a regex that
// does not compile, a mode or place that does not exist, a missing field) are errors with a fix; things only the
// person can do (choose a file, pick a point in the preview) are "needs you". Pure TS.
import { selectAll } from 'hast-util-select';
import { parseSlideRange, validateSnippet, type GraphNode, type Snippet, type StoredFile } from '../engine';

export interface ConfigFinding {
  severity: 'error' | 'needs-you';
  /** What is wrong, with what to do about it. */
  message: string;
}

const SELECTOR_MODES = ['css', 'regex', 'heading', 'jsonField', 'all', 'point', 'slide', 'image', 'manual'];
const PLACES = ['before', 'after', 'start', 'end'];
const OBJECT_PLACES = [...PLACES, 'replace', 'inside'];
const CONTENT_KINDS = ['text', 'code', 'image', 'video', 'imageUrl', 'videoUrl', 'selection'];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const oneOf = (v: unknown, list: string[]) => v === undefined || list.includes(String(v));
const list = (l: string[]) => l.map((x) => `"${x}"`).join(', ');

/** CSS that hast-util-select can read (the same library the Selector uses). */
export function cssError(selector: string): string | undefined {
  if (!selector.trim()) return 'is empty';
  try {
    selectAll(selector, { type: 'root', children: [] });
    return undefined;
  } catch (e) {
    return `is not valid CSS (${e instanceof Error ? e.message.split('\n')[0] : String(e)})`;
  }
}

/** Problems with a selector's settings (a Selector's, an Extractor's, or one inside an Insert item or a template row). */
export function selectorErrors(config: unknown, what: string, opts: { point?: boolean } = {}): ConfigFinding[] {
  const out: ConfigFinding[] = [];
  const error = (message: string) => out.push({ severity: 'error', message: `${what}: ${message}` });
  if (!isRecord(config)) return [{ severity: 'error', message: `${what}: needs a selector, e.g. { "mode": "css", "selector": "h2" }` }];
  const mode = str(config.mode);
  if (!SELECTOR_MODES.includes(mode)) {
    error(`unknown mode ${JSON.stringify(config.mode)} (use ${list(SELECTOR_MODES.filter((m) => opts.point !== false || m !== 'point'))})`);
    return out;
  }
  switch (mode) {
    case 'css': {
      const e = cssError(str(config.selector));
      if (e) error(`the CSS selector ${JSON.stringify(config.selector ?? '')} ${e}`);
      break;
    }
    case 'regex': {
      if (!str(config.pattern)) error('"pattern" is empty');
      else {
        const flags = str(config.flags);
        if (/[^imsuy]/.test(flags)) error(`flags ${JSON.stringify(flags)}: only i, m, s, u and y are allowed`);
        else {
          try {
            new RegExp(str(config.pattern), `${flags}g`);
          } catch (e) {
            error(`the pattern does not compile (${(e as Error).message})`);
          }
        }
      }
      if (!oneOf(config.scope, ['match', 'block'])) error(`"scope" must be "match" or "block"`);
      break;
    }
    case 'heading':
      if (!str(config.text).trim()) error('"text" (the heading to find) is empty');
      if (config.level !== undefined && !(Number.isInteger(config.level) && Number(config.level) >= 1 && Number(config.level) <= 6)) error('"level" must be 1 to 6');
      if (!oneOf(config.match, ['exact', 'contains'])) error('"match" must be "exact" or "contains"');
      break;
    case 'jsonField':
      if (!str(config.path).trim()) error('"path" (a JSONPath such as $.title) is empty');
      break;
    case 'all':
      if (!oneOf(config.scope, ['document', 'blocks'])) error('"scope" must be "document" or "blocks"');
      break;
    case 'slide': {
      if (!oneOf(config.part, ['slide', 'title', 'content', 'notes'])) error('"part" must be "slide", "title", "content" or "notes"');
      const bad = parseSlideRange(str(config.slides), 10_000).warnings.filter((w) => /is not a/.test(w));
      if (bad.length) error(`"slides": ${bad.join('; ')}`);
      break;
    }
    case 'image': {
      if (!oneOf(config.scope, ['image', 'frame'])) error('"scope" must be "image" or "frame"');
      const bad = parseSlideRange(str(config.images), 10_000, { item: 'image', whole: 'The document' }).warnings.filter((w) => /is not a/.test(w));
      if (bad.length) error(`"images": ${bad.join('; ')}`);
      break;
    }
    case 'point':
      if (opts.point === false) error('"point" cannot be used here (pick another mode)');
      else if (!config.point) out.push({ severity: 'needs-you', message: `${what}: click in the preview where it goes` });
      break;
    case 'manual':
      if (!Array.isArray(config.anchors) || !config.anchors.length) out.push({ severity: 'needs-you', message: `${what}: select the parts by hand in the preview` });
      break;
  }
  return out;
}

/** Problems with what an Insert node (or one of its items) adds. */
function contentErrors(content: unknown, what: string, files: Record<string, StoredFile>, opts: { selection: boolean }): ConfigFinding[] {
  const out: ConfigFinding[] = [];
  const error = (message: string) => out.push({ severity: 'error', message: `${what}: ${message}` });
  if (!isRecord(content)) return [{ severity: 'error', message: `${what}: needs "content", e.g. { "kind": "text", "text": "…" }` }];
  const kind = str(content.kind);
  const kinds = opts.selection ? CONTENT_KINDS : CONTENT_KINDS.filter((k) => k !== 'selection');
  if (!kinds.includes(kind)) {
    error(`unknown content kind ${JSON.stringify(content.kind)} (use ${list(kinds)})`);
    return out;
  }
  const url = (v: unknown) => /^https?:\/\/\S+$/i.test(str(v));
  switch (kind) {
    case 'text':
      if (!str(content.text).trim()) error('the text is empty');
      if (!oneOf(content.as, ['paragraphs', 'inline'])) error('"as" must be "paragraphs" or "inline"');
      break;
    case 'code':
      if (!str(content.code).trim()) error('the code is empty');
      if (!oneOf(content.render, ['block', 'html'])) error('"render" must be "block" (shown as code) or "html" (added as HTML)');
      break;
    case 'image':
    case 'video': {
      const id = str(content.fileId);
      if (!id || !files[id]) out.push({ severity: 'needs-you', message: `${what}: choose the ${kind} file in the node's settings (it is not in the project)` });
      if (kind === 'image' && !str(content.alt).trim()) error('give the picture its alternative text ("alt"), for people who cannot see it');
      break;
    }
    case 'imageUrl':
    case 'videoUrl':
      if (!url(content.url)) error(`"url" must be an http(s) address, not ${JSON.stringify(content.url ?? '')}`);
      if (kind === 'imageUrl' && !str(content.alt).trim()) error('give the picture its alternative text ("alt")');
      break;
    case 'selection':
      if (!oneOf(content.wrap, ['none', 'div', 'section'])) error('"wrap" must be "none", "div" or "section"');
      if (!oneOf(content.headings, ['keep', 'fit'])) error('"headings" must be "keep" or "fit"');
      break;
  }
  return out;
}

/** Problems with Fill template rows (slot and repeat rows, nested). */
function fillRowErrors(rows: unknown, where: string): ConfigFinding[] {
  if (!Array.isArray(rows)) return [{ severity: 'error', message: `${where}: "rows" must be a list` }];
  if (!rows.length) return [{ severity: 'error', message: `${where}: there are no rows (add slot rows, or use "Match by name")` }];
  const out: ConfigFinding[] = [];
  for (const [i, row] of rows.entries()) {
    const what = `${where}, row ${i + 1}`;
    if (!isRecord(row)) {
      out.push({ severity: 'error', message: `${what}: must be an object` });
      continue;
    }
    if ('repeat' in row) {
      const e = cssError(str(row.repeat));
      if (e) out.push({ severity: 'error', message: `${what}: "repeat" ${e}` });
      out.push(...selectorErrors(row.items, `${what} items`, { point: false }));
      if (typeof row.min === 'number' && typeof row.max === 'number' && row.min > row.max) out.push({ severity: 'error', message: `${what}: "min" is more than "max"` });
      out.push(...fillRowErrors(row.rows, what));
    } else {
      const e = cssError(str(row.slot));
      if (e) out.push({ severity: 'error', message: `${what}: "slot" ${e}` });
      out.push(...selectorErrors(row.from, `${what} "from"`, { point: false }));
      if (!oneOf(row.target, ['inside', 'element'])) out.push({ severity: 'error', message: `${what}: "target" must be "inside" or "element"` });
    }
  }
  return out;
}

/** Everything wrong with a node's settings that can be told without running it. */
export function validateConfig(node: GraphNode, ctx: { files: Record<string, StoredFile> }): ConfigFinding[] {
  const c = (isRecord(node.config) ? node.config : {}) as Record<string, unknown>;
  const name = `${node.name ? `“${node.name}”` : node.id}`;
  const out: ConfigFinding[] = [];
  const error = (message: string) => out.push({ severity: 'error', message: `${name}: ${message}` });
  switch (node.type) {
    case 'documentSource': {
      const id = str(c.fileId);
      if (!id || !ctx.files[id]) out.push({ severity: 'needs-you', message: `${name}: choose its file (.html, .docx, .pptx or .json) in the node's settings` });
      break;
    }
    case 'selector':
      out.push(...selectorErrors(c, name));
      if (!oneOf(c.place, PLACES)) error(`"place" must be one of ${list(PLACES)}`);
      if (isRecord(c.expect) && typeof c.expect.min === 'number' && typeof c.expect.max === 'number' && c.expect.min > c.expect.max) error('"expect": "min" is more than "max"');
      break;
    case 'extractor':
      out.push(...selectorErrors(c, name, { point: false }));
      break;
    case 'object': {
      if (!oneOf(c.place, OBJECT_PLACES)) error(`"place" must be one of ${list(OBJECT_PLACES)}`);
      if (Array.isArray(c.items) && c.items.length) {
        for (const [i, item] of c.items.entries()) {
          const what = `${name}, item ${i + 1}${isRecord(item) && item.label ? ` (${str(item.label)})` : ''}`;
          if (!isRecord(item)) {
            out.push({ severity: 'error', message: `${what}: must be an object` });
            continue;
          }
          if (!item.point) out.push(...selectorErrors(item.selector, what, { point: false }));
          if (!oneOf(item.place, PLACES)) out.push({ severity: 'error', message: `${what}: "place" must be one of ${list(PLACES)}` });
          out.push(...contentErrors(item.content, what, ctx.files, { selection: false }));
        }
      } else out.push(...contentErrors(c.content, name, ctx.files, { selection: true }));
      break;
    }
    case 'fillTemplate':
      out.push(...fillRowErrors(c.rows, name));
      break;
    case 'output':
      if (!oneOf(c.format, ['html', 'json', 'slides'])) error('"format" must be "html", "json" or "slides"');
      if (!oneOf(c.combine, ['merge', 'append'])) error('"combine" must be "merge" or "append"');
      if (c.variant !== undefined && typeof c.variant !== 'string') error('"variant" must be a name');
      break;
    case 'snippet': {
      const snippet = c.snippet as Snippet | undefined;
      if (isRecord(c.custom)) {
        if (!str(c.custom.className).trim()) error('the custom snippet needs a class name');
        if (!oneOf(c.custom.wrap, ['none', 'div', 'span'])) error('"custom.wrap" must be "none", "div" or "span"');
      } else if (!isRecord(snippet)) error('needs a snippet: "library" (a snippet\'s id or name), "template", or "custom"');
      else {
        for (const p of validateSnippet(snippet)) error(`its snippet: ${p}`);
        const known = new Set((snippet.params ?? []).map((p) => p.name));
        for (const key of Object.keys(isRecord(c.params) ? c.params : {})) {
          if (!known.has(key)) error(`the snippet has no parameter "${key}"${known.size ? ` (it has ${list([...known])})` : ''}`);
        }
        for (const p of snippet.params ?? []) {
          const v = isRecord(c.params) ? c.params[p.name] : undefined;
          if (v !== undefined && p.type === 'select' && p.options && !p.options.includes(String(v))) error(`parameter "${p.name}" must be one of ${list(p.options)}`);
        }
      }
      if (!oneOf(c.documentScope, ['document', 'blocks'])) error('"documentScope" must be "document" or "blocks"');
      break;
    }
    case 'update':
      if (c.minConfidence !== undefined && !(typeof c.minConfidence === 'number' && c.minConfidence > 0 && c.minConfidence <= 1)) error('"minConfidence" must be a number above 0, up to 1');
      if (!oneOf(c.removed, ['remove', 'report'])) error('"removed" must be "remove" or "report"');
      break;
  }
  return out;
}
