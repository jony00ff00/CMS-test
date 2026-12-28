import type { Element, Root } from 'hast';
import type { CmsDocument } from '../engine';

/** A page without its scripts: its text then stays as its document has it (a script could rewrite or move it). */
export function withoutScripts(doc: CmsDocument): CmsDocument {
  const strip = <T extends Root | Element>(node: T): T =>
    ({
      ...node,
      children: node.children.filter((c) => !(c.type === 'element' && c.tagName === 'script')).map((c) => (c.type === 'element' ? strip(c) : c)),
    }) as T;
  return { ...doc, tree: strip(doc.tree), meta: { ...doc.meta, snippetAssets: doc.meta.snippetAssets?.map((a) => ({ ...a, js: undefined })) } };
}
