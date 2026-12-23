import { combineDocuments } from '../combine';
import { serialize } from '../document';
import type { NodeDefinition, NodeOutput } from '../graph';
import { exportJson } from '../json-export';
import { exportPptx, pptxExportBlocker, withoutDeckKeys } from '../pptx-export';
import { toSlideDeck } from '../slide-deck';
import type { CmsDocument } from '../types';

export interface OutputConfig {
  /**
   * Several connected documents: "merge" (default) applies every input's changes to one document (when they come
   * from the same source); "append" shows the documents one after another.
   */
  combine?: 'merge' | 'append';
  /**
   * "html" (default): a web page. "json": the JSON source file with the changed fields written back.
   * "slides": a page that shows one slide at a time (see slide-deck.ts); always a complete page.
   * "pptx": the PowerPoint file the document came from, with the page's changes written back (see pptx-export.ts).
   */
  format?: 'html' | 'json' | 'slides' | 'pptx';
  /** A complete page with title, styles and snippet scripts (default), or just the body content. */
  fullDocument?: boolean;
  /** Put images into the HTML as data URIs (default true), so the page works on its own. */
  inlineAssets?: boolean;
  /** JSON only: add the snippets' CSS and JS under "$assets". */
  jsonAssets?: boolean;
  /** Do not offer the page for download while a node before it has problems (it is still shown). */
  strict?: boolean;
  /**
   * The page variant this Output makes (e.g. "interactive"): nodes before it use their settings for this variant
   * (see variants.ts). Empty: their own settings.
   */
  variant?: string;
}

export const output: NodeDefinition<OutputConfig> = {
  type: 'output',
  label: 'Output',
  description: 'Shows the result and exports it as HTML, JSON or PowerPoint',
  // Several documents can come in (e.g. from an Insert and a Snippet): they are shown one after another.
  inputs: [{ name: 'document', type: 'document', label: 'Document', multiple: true }],
  outputs: [
    { name: 'html', type: 'html', label: 'HTML' },
    // The finished document, for a Connector node (which passes it on to more nodes).
    { name: 'result', type: 'result', label: 'Result' },
  ],
  defaultConfig: () => ({ format: 'html', fullDocument: true, inlineAssets: true }),
  gathersProblems: true,
  mergePorts: (config) => ((config.combine ?? 'merge') === 'merge' ? ['document'] : undefined),
  async evaluate(inputs, config, ctx): Promise<NodeOutput> {
    const docs = inputs.document as CmsDocument[];
    const doc = combineDocuments(docs);
    // The deck keys only matter for writing back into a .pptx: pages go without them.
    const shown = withoutDeckKeys(doc);
    if (config.format === 'pptx') {
      if (docs.length > 1 && !doc.meta.pptx) throw new Error('A .pptx is written back into one deck, so connect only one document to this Output');
      const blocker = pptxExportBlocker(doc);
      if (blocker) throw new Error(blocker);
      const source = doc.meta.pptx!.source!;
      const file = Object.values(ctx.files).find((f) => f.hash === source.hash && typeof f.data !== 'string');
      if (!file) throw new Error(`The deck ${source.name} is no longer in the project: choose it again in its Document Source`);
      const result = await exportPptx(doc, file.data as Uint8Array);
      const html = serialize(shown, { fullDocument: true, inlineAssets: config.inlineAssets ?? true });
      return {
        outputs: { html, pptx: result.data, document: doc, result: doc },
        warnings: result.warnings,
        info: {
          format: 'pptx',
          fileName: source.name,
          slides: result.slides,
          changed: result.changed,
          added: result.added,
          removed: result.removed,
          slidesRemoved: result.slidesRemoved,
          slidesCopied: result.slidesCopied,
          bytes: result.data.length,
        },
      };
    }
    if (config.format === 'slides') {
      const deck = toSlideDeck(shown);
      const html = serialize(deck.document, { fullDocument: true, inlineAssets: config.inlineAssets ?? true });
      return {
        outputs: { html, document: doc, result: doc },
        warnings: deck.warnings,
        info: { format: 'slides', slides: deck.slides, bytes: new TextEncoder().encode(html).length },
      };
    }
    // The page is always made: the preview shows it, also when exporting JSON.
    const html = serialize(shown, { fullDocument: config.fullDocument ?? true, inlineAssets: config.inlineAssets ?? true });
    if (config.format === 'json') {
      if (docs.length > 1) throw new Error('JSON export writes one JSON file, so connect only one document to this Output');
      const result = await exportJson(doc, { assets: config.jsonAssets });
      return {
        outputs: { html, json: result.json, document: doc, result: doc },
        warnings: result.warnings,
        info: { format: 'json', changed: result.changed.length, bytes: new TextEncoder().encode(result.json).length },
      };
    }
    const info: Record<string, number | string> = { bytes: new TextEncoder().encode(html).length };
    if (docs.length > 1) info.documents = docs.length;
    if (config.variant) info.variant = config.variant;
    return { outputs: { html, document: doc, result: doc }, info };
  },
};
