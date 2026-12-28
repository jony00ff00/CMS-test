import { convertValue, documentFromSelection, valueKind } from '../convert';
import { indexDocument, rangeOf } from '../doc-index';
import type { Graph, GraphResult, NodeDefinition, NodeOutput } from '../graph';
import type { CmsDocument, Selection } from '../types';
import { buildTextIndex } from '../document';
import { matchRequest, shorten, updateFromVersion, type MatchRequest, type UpdateOptions, type UpdatePinTarget } from '../update';

/**
 * A place in the page picked for a piece of the original: text a Selector picked (connected at Targets), or a string
 * in the page's code. The piece's change is made there, whatever the page's text is.
 */
export interface UpdatePin {
  id: string;
  /** The original's text it stands for, and its slide. */
  original: { text: string; slide?: number };
  target: { kind: 'selector'; nodeId: string } | { kind: 'code'; text: string; occurrence?: number };
  /** Picked by hand in the preview, or suggested by Claude and accepted. */
  via?: 'hand' | 'claude';
  /** Claude's reason, for a suggestion. */
  reason?: string;
  /** What the picked text becomes, in the page's own words (else the new version's text). */
  replacement?: string;
}

export type UpdateNodeConfig = Omit<UpdateOptions, 'scope' | 'pins'> & { pins?: UpdatePin[] };

/** How a pin is described in the report. */
export function pinLabel(pin: UpdatePin): string {
  return pin.via === 'claude' ? `Suggested by Claude${pin.reason ? `: ${shorten(pin.reason, 80)}` : ''}` : 'Picked by hand';
}

/** A version to compare: a document as it is, or only what a Selector picked (with the slides / sections around it). */
async function versionOf(value: unknown, warnings: string[]): Promise<CmsDocument> {
  if (valueKind(value) === 'selection') {
    const made = await documentFromSelection(value as Selection, { context: true });
    warnings.push(...made.warnings);
    return made.document;
  }
  const c = await convertValue(value, { selectionToDocument: 'document' });
  return c.document;
}

/** The page: a document, or a Selection of it, whose matches are then the only parts changed. */
async function pageOf(value: unknown): Promise<{ page: CmsDocument; scope?: { start: number; end: number }[]; parts?: number }> {
  if (valueKind(value) === 'selection') {
    const selection = value as Selection;
    const ix = indexDocument(selection.document);
    const scope = selection.matches.map((m) => rangeOf(ix, m.match)).filter((r): r is { start: number; end: number } => !!r);
    return { page: selection.document, scope, parts: selection.matches.length };
  }
  return { page: (await convertValue(value, { selectionToDocument: 'document' })).document };
}

/**
 * Brings a page made by hand from a document up to date with a new version of that document: what changed between
 * the original and the new version is found in the page and changed there; everything else in the page stays.
 */
export const updateNode: NodeDefinition<UpdateNodeConfig> = {
  type: 'update',
  label: 'Update from new version',
  description: 'Finds what changed between two versions of a document and makes the same changes in a page made from the first',
  // Each takes a document, or a Selector's selection: of the page, only those parts are changed; of a version, only
  // those parts are compared.
  inputs: [
    { name: 'page', type: 'any', label: 'Page' },
    { name: 'original', type: 'any', label: 'Original' },
    { name: 'updated', type: 'any', label: 'New version' },
    // Selectors that pick the page's text for pieces of the original (`pins`).
    { name: 'targets', type: 'selection', label: 'Picked text', multiple: true, optional: true, bySource: true },
  ],
  outputs: [{ name: 'document', type: 'document', label: 'Document' }],
  defaultConfig: () => ({}),
  async evaluate(inputs, config, ctx): Promise<NodeOutput> {
    const warnings: string[] = [];
    const problems: string[] = [];
    const { page, scope, parts } = await pageOf(inputs.page);
    const original = await versionOf(inputs.original, warnings);
    const updated = await versionOf(inputs.updated, warnings);
    if (scope && !scope.length) warnings.push('The selection of the page is empty: nothing in the page is changed');
    const { pins: stored, ...options } = config;
    const pins = pinTargets(stored ?? [], page, (inputs.targets as Selection[] | undefined) ?? [], ctx.sources?.targets ?? [], warnings, problems);
    const r = updateFromVersion(page, original, updated, { ...options, ...(scope && { scope }), ...(pins.length && { pins }) });
    const applied = r.changes.filter((c) => c.status === 'applied').length;
    return {
      outputs: { document: r.document, report: r.changes, recognised: r.recognised, changed: r.changed },
      warnings: [...warnings, ...r.warnings],
      problems: [...problems, ...r.problems],
      info: {
        changes: r.changes.length, applied, found: r.found, ...(r.foundInCode && { foundInCode: r.foundInCode }), units: r.units, unchanged: r.unchanged,
        ...(parts !== undefined && { pageParts: parts }),
        outside: r.changes.filter((c) => c.message.startsWith('Outside the selected part')).length,
        ...(pins.length && { pins: pins.length }),
      },
    };
  },
};

/** The pins as places in the page: a Selector's text (it must pick in the page itself), or a string in its code. */
function pinTargets(pins: UpdatePin[], page: CmsDocument, selections: Selection[], ids: string[], warnings: string[], problems: string[]): UpdatePinTarget[] {
  const out: UpdatePinTarget[] = [];
  let ix: ReturnType<typeof indexDocument> | undefined;
  let pageText: string | undefined;
  for (const pin of pins) {
    const label = pinLabel(pin);
    const what = `“${shorten(pin.original.text, 40)}”`;
    if (pin.target.kind === 'code') {
      out.push({ original: pin.original, target: pin.target, label, ...(pin.replacement !== undefined && { replacement: pin.replacement }) });
      continue;
    }
    const at = ids.indexOf(pin.target.nodeId);
    const selection = at >= 0 ? selections[at] : undefined;
    if (!selection) {
      warnings.push(`The Selector that picks the text for ${what} is not connected at Picked text`);
      continue;
    }
    // Offsets are the page's: the Selector must pick in the same page (the same document, or one with the same text).
    pageText ??= buildTextIndex(page.tree).text;
    if (selection.document !== page && selection.document.tree !== page.tree && buildTextIndex(selection.document.tree).text !== pageText) {
      warnings.push(`The Selector that picks the text for ${what} picks in another document than the page`);
      continue;
    }
    ix ??= indexDocument(page);
    const ranges = selection.matches.map((m) => rangeOf(ix!, m.match)).filter((r): r is { start: number; end: number } => !!r && r.end > r.start);
    if (!ranges.length) {
      problems.push(`The text picked for ${what} is gone from the page: pick it again`);
      continue;
    }
    if (ranges.length > 1) warnings.push(`The Selector for ${what} picks ${ranges.length} places: the first one is used`);
    out.push({ original: pin.original, target: { kind: 'range', ...ranges[0] }, label, ...(pin.replacement !== undefined && { replacement: pin.replacement }) });
  }
  return out;
}

/** What came into an update node, from a graph's results (for asking Claude outside the node: the app and the CLI). */
export function updateNodeInputs(graph: Graph, results: GraphResult['results'], nodeId: string): { inputs: Record<string, unknown>; sources: Record<string, string[]> } {
  const inputs: Record<string, unknown> = {};
  const sources: Record<string, string[]> = {};
  for (const e of graph.edges.filter((x) => x.target === nodeId)) {
    const value = results[e.source]?.outputs[e.sourcePort];
    if (e.targetPort === 'targets') {
      ((inputs.targets ??= []) as unknown[]).push(value);
      (sources.targets ??= []).push(e.source);
    } else inputs[e.targetPort] = value;
  }
  return { inputs, sources };
}

/**
 * The request for Claude for an update node, exactly as the node sees its inputs: the changes it could not place
 * (with its settings and pins), the page's blocks and its scripts' strings. Undefined when there is nothing to ask;
 * a string says why it cannot be made.
 */
export async function updateMatchRequest(
  graph: Graph,
  results: GraphResult['results'],
  nodeId: string,
  name?: string,
): Promise<{ request?: MatchRequest; page?: CmsDocument; error?: string }> {
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node || node.type !== 'update') return { error: `No “Update from new version” node ${nodeId}` };
  const { inputs, sources } = updateNodeInputs(graph, results, nodeId);
  if (inputs.page === undefined || inputs.original === undefined || inputs.updated === undefined) return { error: 'Connect the page and both versions first' };
  const warnings: string[] = [];
  const { page, scope } = await pageOf(inputs.page);
  const original = await versionOf(inputs.original, warnings);
  const updated = await versionOf(inputs.updated, warnings);
  const { pins: stored, ...options } = (node.config ?? {}) as UpdateNodeConfig;
  const pins = pinTargets(stored ?? [], page, (inputs.targets as Selection[] | undefined) ?? [], sources.targets ?? [], [], []);
  const request = matchRequest(page, original, updated, { ...options, ...(scope && { scope }), ...(pins.length && { pins }) }, name);
  return { request, page };
}
