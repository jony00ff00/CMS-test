import { convertValue, documentFromSelection, valueKind } from '../convert';
import { indexDocument, rangeOf } from '../doc-index';
import type { NodeDefinition, NodeOutput } from '../graph';
import type { CmsDocument, Selection } from '../types';
import { updateFromVersion, type UpdateOptions } from '../update';

export type UpdateNodeConfig = Omit<UpdateOptions, 'scope'>;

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
  ],
  outputs: [{ name: 'document', type: 'document', label: 'Document' }],
  defaultConfig: () => ({}),
  async evaluate(inputs, config): Promise<NodeOutput> {
    const warnings: string[] = [];
    const { page, scope, parts } = await pageOf(inputs.page);
    const original = await versionOf(inputs.original, warnings);
    const updated = await versionOf(inputs.updated, warnings);
    if (scope && !scope.length) warnings.push('The selection of the page is empty: nothing in the page is changed');
    const r = updateFromVersion(page, original, updated, { ...config, ...(scope && { scope }) });
    const applied = r.changes.filter((c) => c.status === 'applied').length;
    return {
      outputs: { document: r.document, report: r.changes, recognised: r.recognised, changed: r.changed },
      warnings: [...warnings, ...r.warnings],
      problems: r.problems,
      info: {
        changes: r.changes.length, applied, found: r.found, ...(r.foundInCode && { foundInCode: r.foundInCode }), units: r.units, unchanged: r.unchanged,
        ...(parts !== undefined && { pageParts: parts }),
        outside: r.changes.filter((c) => c.message.startsWith('Outside the selected part')).length,
      },
    };
  },
};
