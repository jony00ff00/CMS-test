// Edits the Simple view makes. Each takes a graph and returns a new one (never changing its input); the store applies
// it as one undo step (`applyGraph`). Settings that differ between pages are page-variant settings (variants.ts).
import {
  cleanVariantName, downstreamOf, nodeRegistry, outputVariant, variantConfig, variantDifference, withVariantSettings, type DocumentSourceConfig,
  type Graph, type GraphEdge, type GraphNode, type InsertContent, type InsertionPoint, type InsertItem, type InsertPlace, type NodeRegistry,
  type ObjectNodeConfig, type OutputConfig, type SelectorConfig, type StoredFile, type FillRow, type UpdateDecision, type UpdateNodeConfig, type PptxContentMode, type PptxLayout,
} from '../engine';
import { pruneGroups } from '../store/groups';
import { docKind, documentSourceInto, pagesAfter } from './model';

export type ItemContent = InsertItem['content'];

/** Where a new addition goes: a point picked in the preview, or next to what a selector finds. */
export type AdditionPlace = { point: InsertionPoint } | { selector: SelectorConfig; place: InsertPlace };

const nodeById = (graph: Graph, id: string) => graph.nodes.find((n) => n.id === id);

function withNode(graph: Graph, id: string, update: (node: GraphNode) => GraphNode): Graph {
  return { ...graph, nodes: graph.nodes.map((n) => (n.id === id ? update(n) : n)) };
}

function nextNodeId(graph: Graph, type: string): string {
  const used = new Set(graph.nodes.map((n) => n.id));
  let i = graph.nodes.length + 1;
  while (used.has(`${type}-${i}`)) i++;
  return `${type}-${i}`;
}

function nextEdgeId(graph: Graph, extra: GraphEdge[] = []): string {
  const used = new Set([...graph.edges, ...extra].map((e) => e.id));
  let i = graph.edges.length + extra.length + 1;
  while (used.has(`e${i}`)) i++;
  return `e${i}`;
}

function edge(graph: Graph, source: string, sourcePort: string, target: string, targetPort: string, extra: GraphEdge[] = []): GraphEdge {
  return { id: nextEdgeId(graph, extra), source, sourcePort, target, targetPort };
}

/** Remove nodes (and their connections), keeping groups and notes. */
export function withoutNodes(graph: Graph, ids: string[]): Graph {
  const gone = new Set(ids);
  const nodes = graph.nodes.filter((n) => !gone.has(n.id));
  return {
    ...graph,
    nodes,
    edges: graph.edges.filter((e) => !gone.has(e.source) && !gone.has(e.target)),
    ...(graph.groups && { groups: pruneGroups(graph.groups, new Set(nodes.map((n) => n.id))) }),
  };
}

// ---------------------------------------------------------------------------------------------- documents

/** Use another file for a document. Its settings stay, unless the new file is another kind (then they would not fit). */
export function replaceDocumentFile(graph: Graph, nodeId: string, file: StoredFile, files: Record<string, StoredFile>): Graph {
  return withNode(graph, nodeId, (node) => {
    const config = node.config as DocumentSourceConfig;
    const before = config.fileId ? files[config.fileId]?.name : undefined;
    const sameKind = before !== undefined && docKind(before) === docKind(file.name);
    return { ...node, config: sameKind ? { ...config, fileId: file.id } : { fileId: file.id } };
  });
}

export function setDocumentOptions(graph: Graph, nodeId: string, patch: Partial<DocumentSourceConfig>): Graph {
  return withNode(graph, nodeId, (node) => ({ ...node, config: { ...(node.config as DocumentSourceConfig), ...patch } }));
}

/** How a deck is brought in (see `PptxOptions.content`): "slides" (the default) leaves no setting behind. */
export function setPptxMode(graph: Graph, nodeId: string, content: PptxContentMode | undefined): Graph {
  return withNode(graph, nodeId, (node) => {
    const config = node.config as DocumentSourceConfig;
    const { content: _old, ...rest } = config.pptx ?? {};
    const pptx = content && content !== 'slides' ? { ...rest, content } : rest;
    return { ...node, config: { ...config, pptx: Object.keys(pptx).length ? pptx : undefined } };
  });
}

/** Full slides: in reading order, or as on the slide. */
export function setPptxLayout(graph: Graph, nodeId: string, layout: PptxLayout): Graph {
  return withNode(graph, nodeId, (node) => {
    const config = node.config as DocumentSourceConfig;
    const { layout: _old, ...rest } = config.pptx ?? {};
    const pptx = layout === 'slide' ? { ...rest, layout } : rest;
    return { ...node, config: { ...config, pptx: Object.keys(pptx).length ? pptx : undefined } };
  });
}

/**
 * Add a document. In an empty project it becomes the main document of a new page. Otherwise it is added at the end
 * of every page (the pages show it after their own document).
 */
export function addDocument(graph: Graph, file: StoredFile): { graph: Graph; nodeId: string } {
  const nodeId = nextNodeId(graph, 'documentSource');
  const outputs = graph.nodes.filter((n) => n.type === 'output');
  const lowest = graph.nodes.reduce((y, n) => Math.max(y, n.position?.y ?? 0), 0);
  const source: GraphNode = { id: nodeId, type: 'documentSource', name: file.name, config: { fileId: file.id }, position: { x: 40, y: outputs.length ? lowest + 180 : 120 } };
  if (!outputs.length) {
    const outputId = nextNodeId({ ...graph, nodes: [...graph.nodes, source] }, 'output');
    const output: GraphNode = { id: outputId, type: 'output', name: 'Page', config: nodeRegistry.output.defaultConfig(), position: { x: 360, y: 120 } };
    const next = { ...graph, nodes: [...graph.nodes, source, output] };
    return { graph: { ...next, edges: [...next.edges, edge(next, nodeId, 'document', outputId, 'document')] }, nodeId };
  }
  const next = { ...graph, nodes: [...graph.nodes, source] };
  const added: GraphEdge[] = [];
  for (const o of outputs) added.push(edge(next, nodeId, 'document', o.id, 'document', added));
  return { graph: { ...next, edges: [...next.edges, ...added] }, nodeId };
}

export function removeDocument(graph: Graph, nodeId: string): Graph {
  return withoutNodes(graph, [nodeId]);
}

// ---------------------------------------------------------------------------------------------- variant helpers

/** "" (the node's own settings) and every page variant the node has or is before. */
function variantKeys(graph: Graph, node: GraphNode): string[] {
  const after = pagesAfter(graph, node.id).map(outputVariant);
  return [...new Set(['', ...after, ...Object.keys(node.variants ?? {})])];
}

/**
 * Change one config key per page variant: `fn` gets the key's current value as that variant sees it and returns the
 * new one. The node's own settings take the "" result; variants store only what then differs.
 */
function mapPerVariant<C extends object, K extends keyof C>(graph: Graph, node: GraphNode, key: K, fn: (value: C[K], variant: string) => C[K]): GraphNode {
  const keys = variantKeys(graph, node);
  const desired = new Map(keys.map((k) => [k, fn(variantConfig<C>(node, k || undefined)[key], k)]));
  const base = { ...(node.config as C), [key]: desired.get('') };
  let next: GraphNode = { ...node, config: base };
  for (const k of keys) {
    if (!k) continue;
    const wanted = { ...variantConfig<C>(node, k), [key]: desired.get(k) };
    next = withVariantSettings(next, k, variantDifference(base, wanted));
  }
  if (next.variants && !Object.keys(next.variants).length) delete next.variants;
  return next;
}

// ---------------------------------------------------------------------------------------------- items

type Items = InsertItem[] | undefined;

function mapItems(graph: Graph, nodeId: string, fn: (items: InsertItem[], variant: string) => InsertItem[]): Graph {
  const node = nodeById(graph, nodeId);
  if (!node) return graph;
  const updated = mapPerVariant<ObjectNodeConfig, 'items'>(graph, node, 'items', (items: Items, v) => fn(items ?? [], v));
  return bypassIfEmpty(withNode(graph, nodeId, () => updated), nodeId);
}

/** Change an item's content (`pageKey`: only for pages of that variant; undefined: wherever it is). */
export function updateItemContent(graph: Graph, nodeId: string, itemId: string, patch: Partial<ItemContent> | ItemContent, pageKey?: string): Graph {
  return mapItems(graph, nodeId, (items, v) =>
    pageKey !== undefined && v !== pageKey
      ? items
      : items.map((i) => (i.id === itemId ? { ...i, content: ('kind' in patch && patch.kind !== i.content.kind ? patch : { ...i.content, ...patch }) as ItemContent } : i)),
  );
}

/** Change an item's own fields (name, optional) on every page. */
export function updateItem(graph: Graph, nodeId: string, itemId: string, patch: Partial<Omit<InsertItem, 'id' | 'content'>>): Graph {
  return mapItems(graph, nodeId, (items) => items.map((i) => (i.id === itemId ? { ...i, ...patch } : i)));
}

export function removeItem(graph: Graph, nodeId: string, itemId: string): Graph {
  return mapItems(graph, nodeId, (items) => items.filter((i) => i.id !== itemId));
}

/** Move an item earlier (-1) or later (+1), on every page. */
export function moveItem(graph: Graph, nodeId: string, itemId: string, delta: -1 | 1): Graph {
  return mapItems(graph, nodeId, (items) => {
    const i = items.findIndex((x) => x.id === itemId);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= items.length) return items;
    const copy = [...items];
    [copy[i], copy[j]] = [copy[j], copy[i]];
    return copy;
  });
}

/**
 * Which pages an item is on, by page variant ("" for pages with the nodes' own settings). It is added where it is
 * missing (a copy of it from another page) and taken out elsewhere.
 */
export function setItemPages(graph: Graph, nodeId: string, itemId: string, variants: string[]): Graph {
  const node = nodeById(graph, nodeId);
  if (!node) return graph;
  const keys = variantKeys(graph, node);
  const template = keys.map((k) => variantConfig<ObjectNodeConfig>(node, k || undefined).items?.find((i) => i.id === itemId)).find(Boolean);
  if (!template) return graph;
  return mapItems(graph, nodeId, (items, v) => {
    const has = items.some((i) => i.id === itemId);
    if (variants.includes(v) && !has) return [...items, structuredClone(template)];
    if (!variants.includes(v) && has) return items.filter((i) => i.id !== itemId);
    return items;
  });
}

/** An Insert node whose items are all gone and that only took a document: take it out, joining its input to its outputs. */
function bypassIfEmpty(graph: Graph, nodeId: string): Graph {
  const node = nodeById(graph, nodeId);
  if (!node || node.type !== 'object') return graph;
  const configs = [node.config, ...Object.values(node.variants ?? {})] as Partial<ObjectNodeConfig>[];
  if (configs.some((c) => c.items?.length)) return graph;
  if (!(node.config as ObjectNodeConfig).items) return graph;
  const into = graph.edges.filter((e) => e.target === nodeId);
  const where = into.find((e) => e.targetPort === 'where');
  if (!where || into.length !== 1 || nodeById(graph, where.source)?.type === 'selector') return graph;
  const out = graph.edges.filter((e) => e.source === nodeId);
  const rest = withoutNodes(graph, [nodeId]);
  const added: GraphEdge[] = [];
  for (const e of out) added.push(edge(rest, where.source, where.sourcePort, e.target, e.targetPort, added));
  return { ...rest, edges: [...rest.edges, ...added] };
}

// ---------------------------------------------------------------------------------------------- single content

/** Change an Insert node's single content (`pageKey`: only for pages of that variant). */
export function updateNodeContent(graph: Graph, nodeId: string, patch: Partial<InsertContent>, pageKey?: string): Graph {
  const node = nodeById(graph, nodeId);
  if (!node) return graph;
  const updated = mapPerVariant<ObjectNodeConfig, 'content'>(graph, node, 'content', (content, v) =>
    pageKey !== undefined && v !== pageKey ? content : ({ ...content, ...patch } as InsertContent),
  );
  return withNode(graph, nodeId, () => updated);
}

// ---------------------------------------------------------------------------------------------- new additions

export interface NewAddition {
  content: ItemContent;
  place: AdditionPlace;
  /** The pages it goes on (Output ids). */
  pageIds: string[];
  label?: string;
}

/**
 * Add an image, video, text or embed to some pages, as an item of an Insert node before them. It reuses an Insert
 * node with items that is before all those pages (when the other pages after it can be told apart by their page
 * variant), else adds one just before each page's document.
 */
export function addAddition(graph: Graph, addition: NewAddition, registry: NodeRegistry = nodeRegistry): { graph: Graph; nodeIds: string[]; itemId: string } {
  const pages = addition.pageIds.map((id) => nodeById(graph, id)).filter((n): n is GraphNode => n?.type === 'output');
  if (!pages.length) return { graph, nodeIds: [], itemId: '' };
  const wanted = new Set(pages.map(outputVariant));
  const itemFor = (id: string): InsertItem => {
    const item: InsertItem = 'point' in addition.place
      ? { id, selector: { mode: 'point', point: addition.place.point }, place: addition.place.point.place, point: addition.place.point, content: addition.content }
      : { id, selector: addition.place.selector, place: addition.place.place, content: addition.content };
    return addition.label ? { ...item, label: addition.label } : item;
  };

  // An Insert node with items before every chosen page, whose other pages have other variants.
  const candidates = graph.nodes.filter((n) => {
    if (n.type !== 'object' || !(n.config as ObjectNodeConfig).items) return false;
    const after = pagesAfter(graph, n.id);
    if (!pages.every((p) => after.includes(p))) return false;
    return after.filter((p) => !pages.includes(p)).every((p) => !wanted.has(outputVariant(p)));
  });
  // The one closest to the pages (fewest pages after it, then latest in the graph).
  const reuse = candidates.sort((a, b) => pagesAfter(graph, a.id).length - pagesAfter(graph, b.id).length || graph.nodes.indexOf(b) - graph.nodes.indexOf(a))[0];
  if (reuse) {
    const itemId = nextItemId(reuse);
    const g = mapItems(graph, reuse.id, (items, v) => (wanted.has(v) ? [...items, itemFor(itemId)] : items));
    return { graph: g, nodeIds: [reuse.id], itemId };
  }

  // A new Insert node before each page's document (one per distinct source).
  let g = graph;
  const nodeIds: string[] = [];
  const itemId = 'item-1';
  const bySource = new Map<string, GraphEdge[]>();
  for (const page of pages) {
    const into = g.edges.filter((e) => e.target === page.id && e.targetPort === 'document');
    const last = into[into.length - 1];
    if (!last) continue;
    const key = `${last.source}|${last.sourcePort}`;
    bySource.set(key, [...(bySource.get(key) ?? []), last]);
  }
  for (const edges of bySource.values()) {
    const { source, sourcePort } = edges[0];
    const id = nextNodeId(g, 'object');
    const from = nodeById(g, source);
    const to = nodeById(g, edges[0].target);
    const position = { x: ((from?.position?.x ?? 0) + (to?.position?.x ?? 280)) / 2, y: (to?.position?.y ?? 120) + 170 };
    const node: GraphNode = {
      id,
      type: 'object',
      name: 'Added in Simple view',
      config: { ...(registry.object.defaultConfig() as ObjectNodeConfig), items: [itemFor(itemId)] },
      position,
    };
    const gone = new Set(edges.map((e) => e.id));
    const kept = { ...g, nodes: [...g.nodes, node], edges: g.edges.filter((e) => !gone.has(e.id)) };
    const added: GraphEdge[] = [edge(kept, source, sourcePort, id, 'where')];
    for (const e of edges) added.push(edge(kept, id, 'document', e.target, e.targetPort, added));
    g = { ...kept, edges: [...kept.edges, ...added] };
    nodeIds.push(id);
  }
  return { graph: g, nodeIds, itemId };
}

function nextItemId(node: GraphNode): string {
  const used = new Set([node.config, ...Object.values(node.variants ?? {})].flatMap((c) => ((c as Partial<ObjectNodeConfig>).items ?? []).map((i) => i.id)));
  let i = used.size + 1;
  while (used.has(`item-${i}`)) i++;
  return `item-${i}`;
}

// ---------------------------------------------------------------------------------------------- pages

/**
 * A new page: a copy of another page's Output (same document, same format) making its own page variant, so
 * additions can differ on it. Returns the new Output's id.
 */
export function addPage(graph: Graph, name: string, fromOutputId: string): { graph: Graph; outputId?: string; error?: string } {
  const from = nodeById(graph, fromOutputId);
  if (!from || from.type !== 'output') return { graph, error: 'Choose a page to start from' };
  const clean = cleanVariantName(name);
  if (!clean) return { graph, error: 'Give the page a name' };
  const taken = graph.nodes.some((n) => n.type === 'output' && (outputVariant(n).toLowerCase() === clean.toLowerCase() || (n.name ?? '').trim().toLowerCase() === clean.toLowerCase()));
  if (taken) return { graph, error: `There is already a page called “${clean}”` };
  const id = nextNodeId(graph, 'output');
  const lowest = graph.nodes.filter((n) => n.type === 'output').reduce((y, n) => Math.max(y, n.position?.y ?? 0), 0);
  const node: GraphNode = {
    id,
    type: 'output',
    name: clean,
    config: { ...(from.config as OutputConfig), variant: clean },
    position: { x: from.position?.x ?? 600, y: lowest + 150 },
  };
  const next = { ...graph, nodes: [...graph.nodes, node] };
  const added: GraphEdge[] = [];
  for (const e of graph.edges.filter((x) => x.target === from.id)) added.push(edge(next, e.source, e.sourcePort, id, e.targetPort, added));
  return { graph: { ...next, edges: [...next.edges, ...added] }, outputId: id };
}

/** Remove a page (its Output), and the nodes that only it used. Refuses the last page. */
export function removePage(graph: Graph, outputId: string): Graph {
  const outputs = graph.nodes.filter((n) => n.type === 'output');
  if (outputs.length <= 1 || !outputs.some((o) => o.id === outputId)) return graph;
  // Nodes whose only page this is (but never documents: they stay in the project).
  const only = graph.nodes.filter((n) => {
    if (n.type === 'documentSource' || n.id === outputId) return false;
    const after = new Set(downstreamOf(graph, n.id));
    const pages = outputs.filter((o) => after.has(o.id));
    return pages.length === 1 && pages[0].id === outputId;
  });
  return withoutNodes(graph, [outputId, ...only.map((n) => n.id)]);
}

export function renamePage(graph: Graph, outputId: string, name: string): Graph {
  return withNode(graph, outputId, (n) => ({ ...n, name: name.trim() || undefined }));
}

export function setPageOptions(graph: Graph, outputId: string, patch: Partial<OutputConfig>): Graph {
  return withNode(graph, outputId, (n) => ({ ...n, config: { ...(n.config as OutputConfig), ...patch } }));
}

// ---------------------------------------------------------------------------------------------- start from

/**
 * "Text into page code": a developer's HTML (kept with its scripts and styles) filled with text from another document
 * (e.g. Word) by a Fill template node, then one page. The slots are matched afterwards ("Match by name").
 */
export function startTextIntoCode(code: StoredFile, text: StoredFile): Graph {
  const nodes: GraphNode[] = [
    { id: 'code', type: 'documentSource', name: `Page code (${code.name})`, config: { fileId: code.id, html: { keepCode: true } }, position: { x: 40, y: 40 } },
    { id: 'text', type: 'documentSource', name: `Text (${text.name})`, config: { fileId: text.id }, position: { x: 40, y: 220 } },
    { id: 'fill', type: 'fillTemplate', name: 'Fill the page code', config: { rows: [] }, position: { x: 340, y: 120 } },
    { id: 'page', type: 'output', name: 'Page', config: { ...(nodeRegistry.output.defaultConfig() as OutputConfig), strict: true }, position: { x: 640, y: 120 } },
  ];
  const edges: GraphEdge[] = [
    { id: 'e1', source: 'code', sourcePort: 'document', target: 'fill', targetPort: 'template' },
    { id: 'e2', source: 'text', sourcePort: 'document', target: 'fill', targetPort: 'content' },
    { id: 'e3', source: 'fill', sourcePort: 'document', target: 'page', targetPort: 'document' },
  ];
  return { nodes, edges };
}

/** "One document → pages": a document and one page. */
export function startOneDocument(file: StoredFile): Graph {
  return addDocument({ nodes: [], edges: [] }, file).graph;
}

export function setFillRows(graph: Graph, nodeId: string, rows: FillRow[]): Graph {
  return withNode(graph, nodeId, (n) => ({ ...n, config: { ...(n.config as { rows: FillRow[] }), rows } }));
}

// ---------------------------------------------------------------------------------------------- update from new version

/**
 * "Update a page from a new version": a page made by hand (kept with its scripts and styles), the document it was made
 * from and that document's new version, into "Update from new version", then one strict page.
 */
export function startUpdateFromVersion(page: StoredFile, original: StoredFile, updated: StoredFile): Graph {
  const nodes: GraphNode[] = [
    { id: 'page', type: 'documentSource', name: `Page (${page.name})`, config: { fileId: page.id, html: { keepCode: true } }, position: { x: 40, y: 40 } },
    { id: 'original', type: 'documentSource', name: `Original (${original.name})`, config: { fileId: original.id }, position: { x: 40, y: 220 } },
    { id: 'updated', type: 'documentSource', name: `New version (${updated.name})`, config: { fileId: updated.id }, position: { x: 40, y: 400 } },
    { id: 'update', type: 'update', name: 'Update the page', config: {}, position: { x: 340, y: 200 } },
    { id: 'result', type: 'output', name: 'Updated page', config: { ...(nodeRegistry.output.defaultConfig() as OutputConfig), strict: true }, position: { x: 640, y: 200 } },
  ];
  const edges: GraphEdge[] = [
    { id: 'e1', source: 'page', sourcePort: 'document', target: 'update', targetPort: 'page' },
    { id: 'e2', source: 'original', sourcePort: 'document', target: 'update', targetPort: 'original' },
    { id: 'e3', source: 'updated', sourcePort: 'document', target: 'update', targetPort: 'updated' },
    { id: 'e4', source: 'update', sourcePort: 'document', target: 'result', targetPort: 'document' },
  ];
  return { nodes, edges };
}

/** Set (or clear) what to do with one of an Update node's changes. */
export function setUpdateDecision(graph: Graph, nodeId: string, key: string, decision: UpdateDecision | undefined): Graph {
  return withNode(graph, nodeId, (n) => {
    const { decisions: old, ...rest } = n.config as UpdateNodeConfig;
    const decisions = { ...old };
    if (decision) decisions[key] = decision;
    else delete decisions[key];
    return { ...n, config: Object.keys(decisions).length ? { ...rest, decisions } : rest };
  });
}

/**
 * After a round of changes: the updated page becomes the page (`page`, the saved result) and the new version becomes
 * the original, so the next new version is compared with this one. Decisions are cleared (they were for these changes).
 */
export function makeNewBaseline(graph: Graph, updateId: string, page: StoredFile): Graph | undefined {
  // The Document Sources behind the inputs (straight, or through a Selector picking part of them).
  const into = (port: string) => documentSourceInto(graph, updateId, port)?.id;
  const pageId = into('page');
  const originalId = into('original');
  const updated = graph.nodes.find((n) => n.id === into('updated'));
  if (!pageId || !originalId || updated?.type !== 'documentSource') return undefined;
  const updatedConfig = updated.config as DocumentSourceConfig;
  let next = withNode(graph, pageId, (n) => ({ ...n, config: { ...(n.config as DocumentSourceConfig), fileId: page.id } }));
  next = withNode(next, originalId, (n) => ({ ...n, config: { ...updatedConfig } }));
  return setUpdateDecisionsCleared(next, updateId);
}

function setUpdateDecisionsCleared(graph: Graph, nodeId: string): Graph {
  return withNode(graph, nodeId, (n) => {
    const { decisions: _cleared, ...rest } = n.config as UpdateNodeConfig;
    return { ...n, config: rest };
  });
}
