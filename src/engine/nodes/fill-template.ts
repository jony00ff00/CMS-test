import { convertValue } from '../convert';
import { parseHtml } from '../document';
import { fillInputsUsed, fillTemplate, fillUsesContent, type FillTemplateOptions } from '../fill-template';
import type { NodeDefinition, NodeOutput } from '../graph';
import type { CmsDocument, Selection } from '../types';

export type FillTemplateNodeConfig = FillTemplateOptions;

/**
 * Fills a template (a page's code) with content (e.g. from Word), slot by slot: each row names a slot in the
 * template and where its content comes from. Repeat rows make one copy of a template element per item of the content.
 * Any number of Selectors can connect to Selections: a row can then use one's matches as its slots (in the
 * template) or as its content (from any document), named by the Selector's node id.
 */
export const fillTemplateNode: NodeDefinition<FillTemplateNodeConfig> = {
  type: 'fillTemplate',
  label: 'Fill template',
  description: 'Fills the slots of a template (e.g. a page’s code) with content from another document, repeating parts per item',
  inputs: [
    { name: 'template', type: 'document', label: 'Template' },
    { name: 'content', type: 'any', label: 'Content', optional: true },
    { name: 'selections', type: 'selection', label: 'Selections', multiple: true, optional: true, bySource: true },
  ],
  outputs: [{ name: 'document', type: 'document', label: 'Document' }],
  defaultConfig: () => ({ rows: [] }),
  async evaluate(inputs, config, ctx): Promise<NodeOutput> {
    const template = inputs.template as CmsDocument;
    const rows = config.rows ?? [];
    const values = (inputs.selections as Selection[] | undefined) ?? [];
    const ids = ctx.sources?.selections ?? [];
    const selections: Record<string, Selection> = {};
    // The first connection from a node counts (a Selector connects once).
    ids.forEach((id, i) => (selections[id] ??= values[i]));
    const hasContent = inputs.content !== undefined;
    if (!hasContent && (!rows.length || fillUsesContent(rows))) {
      return { outputs: {}, waiting: 'Connect the Content input (or take every row’s content from a connected Selector)' };
    }
    // A selection means what it picked; HTML is read as a document.
    const content = hasContent ? await convertValue(inputs.content, { selectionToDocument: 'content' }) : { document: parseHtml(''), warnings: [] };
    if (!rows.length) return { outputs: {}, waiting: 'Add a row: a slot in the template and where its content comes from' };
    const r = await fillTemplate(template, content.document, { ...config, rows }, { selections });
    const filled = r.report.filter((x) => x.filled > 0).length;
    const unused = ids.filter((id) => !fillInputsUsed(rows).includes(id));
    return {
      outputs: { document: r.document, report: r.report },
      warnings: [...content.warnings, ...r.warnings, ...(unused.length ? [`No row uses the selection from ${unused.map((id) => `“${id}”`).join(', ')}`] : [])],
      problems: r.problems,
      info: {
        rows: rows.length,
        filled,
        ...(ids.length && { selections: ids.length }),
        ...(hasContent && content.document.meta.fileName && { from: content.document.meta.fileName }),
      },
    };
  },
};
