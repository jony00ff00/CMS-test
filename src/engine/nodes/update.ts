import type { NodeDefinition, NodeOutput } from '../graph';
import type { CmsDocument } from '../types';
import { updateFromVersion, type UpdateOptions } from '../update';

export type UpdateNodeConfig = UpdateOptions;

/**
 * Brings a page made by hand from a document up to date with a new version of that document: what changed between
 * the original and the new version is found in the page and changed there; everything else in the page stays.
 */
export const updateNode: NodeDefinition<UpdateNodeConfig> = {
  type: 'update',
  label: 'Update from new version',
  description: 'Finds what changed between two versions of a document and makes the same changes in a page made from the first',
  inputs: [
    { name: 'page', type: 'document', label: 'Page' },
    { name: 'original', type: 'document', label: 'Original' },
    { name: 'updated', type: 'document', label: 'New version' },
  ],
  outputs: [{ name: 'document', type: 'document', label: 'Document' }],
  defaultConfig: () => ({}),
  async evaluate(inputs, config): Promise<NodeOutput> {
    const r = updateFromVersion(inputs.page as CmsDocument, inputs.original as CmsDocument, inputs.updated as CmsDocument, config);
    const applied = r.changes.filter((c) => c.status === 'applied').length;
    return {
      outputs: { document: r.document, report: r.changes, recognised: r.recognised, changed: r.changed },
      warnings: r.warnings,
      problems: r.problems,
      info: { changes: r.changes.length, applied, found: r.found, units: r.units, unchanged: r.unchanged },
    };
  },
};
