// The Simple view's picture of a project: what the documents are, what is added to them, and which pages come out.
// Pure: it reads a graph and its results and never changes them (edits are in edit.ts).
import {
  downstreamOf, isRepeatRow, outputVariant, topologicalSort, variantConfig, type CmsDocument, type DocumentSourceConfig, type FillReport, type FillRow,
  type Graph, type GraphNode, type InsertContent, type InsertionPoint, type InsertItem, type NodeResult, type ObjectNodeConfig, type ObjectPlace,
  type OutputConfig, type SelectorConfig, type SnippetNodeConfig, type StoredFile, type UpdateChange, type UpdateNodeConfig,
  PPTX_MIME,
} from '../engine';

export type DocKind = 'html' | 'docx' | 'pptx' | 'json' | 'other';
export type SimpleStep = 'documents' | 'additions' | 'pages';

export interface SimpleDocument {
  nodeId: string;
  /** The node's name, or the file's. */
  name: string;
  fileId?: string;
  fileName?: string;
  kind: DocKind;
  /** What the document is for, in plain words ("Page code (HTML template)", "Text (from Word)", "Main document"). */
  role: string;
  roleKind: 'template' | 'content' | 'main' | 'copied' | 'extra';
  status: 'ok' | 'waiting' | 'error' | 'none';
  message?: string;
  warnings: string[];
  config: DocumentSourceConfig;
  /** Names of the pages it ends up in. */
  pages: string[];
}

export interface FillSummaryRow {
  id: string;
  /** "Kicker", "Steps (one per “Step” section)". */
  label: string;
  status: 'ok' | 'problem' | 'warning' | 'unknown';
  detail: string;
}

export interface FillSummary {
  nodeId: string;
  name: string;
  rows: FillSummaryRow[];
}

/** One page variant (or the nodes' own settings, key ""), and the pages that use it. */
export interface PageGroup {
  key: string;
  pageIds: string[];
  names: string[];
}

export interface AdditionUse {
  pageId: string;
  page: string;
  /** What it adds on this page (undefined: not on this page). For snippets: the snippet's name. */
  content?: InsertContent;
  snippetName?: string;
  status: 'ok' | 'problem' | 'warning' | 'waiting';
  message?: string;
}

export type AdditionKind = 'image' | 'video' | 'text' | 'code' | 'embed' | 'content' | 'snippet' | 'removal';

export interface Addition {
  /** `nodeId` or `nodeId:itemId`. */
  key: string;
  nodeId: string;
  itemId?: string;
  /** Position among the node's items (in its own settings), for reordering. */
  itemIndex?: number;
  kind: AdditionKind;
  title: string;
  /** The item's own name, when it has one. */
  label?: string;
  /** "After the first paragraph", "Before the section “Rainfall”". */
  where: string;
  /** Every page after the node, and what it adds there. */
  uses: AdditionUse[];
  /** Whether it differs between pages (e.g. a picture on one, a video on another). */
  differs: boolean;
  status: 'ok' | 'problem' | 'warning' | 'waiting';
  /** The item's own fields can be changed here (otherwise "Change in node editor"). */
  editable: boolean;
  optional?: boolean;
}

export interface PageProblem {
  nodeId: string;
  node: string;
  text: string;
  step: SimpleStep | 'advanced';
}

export interface SimplePage {
  outputId: string;
  name: string;
  /** Page variant ("" for the nodes' own settings). */
  variant: string;
  format: 'html' | 'json' | 'slides' | 'pptx';
  strict: boolean;
  status: NodeResult['status'] | 'none';
  message?: string;
  problems: PageProblem[];
  /** The file name to download as. */
  fileName: string;
  downloadable: boolean;
  /** Why it cannot be downloaded. */
  reason?: string;
}

export interface AdvancedNode {
  nodeId: string;
  name: string;
  type: string;
  summary: string;
}

/** An "Update from new version" node: the changes it made in the page, and what needs the user. */
export interface UpdateSummary {
  nodeId: string;
  name: string;
  changes: UpdateChange[];
  decisions: NonNullable<UpdateNodeConfig['decisions']>;
  /** Changes made in the page, and changes that need the user (problems). */
  applied: number;
  problems: number;
  /** How many of the original's pieces of text were recognised in the page. */
  found?: number;
  /** Of those, how many only in the page's scripts' strings. */
  foundInCode?: number;
  units?: number;
  /** The node's own state: waiting for its documents, or an error. */
  message?: string;
  /** The pages it feeds (Output ids). */
  pageIds: string[];
}

export interface ProjectSummary {
  documents: SimpleDocument[];
  fill?: FillSummary;
  update?: UpdateSummary;
  additions: Addition[];
  pages: SimplePage[];
  pageGroups: PageGroup[];
  /** Nodes the Simple view does not show as a document, addition or page. */
  advanced: AdvancedNode[];
}

export interface Results {
  base: Record<string, NodeResult>;
  variants: Record<string, Record<string, NodeResult>>;
}

const TYPE_NAMES: Record<string, string> = {
  documentSource: 'Document',
  selector: 'Selector',
  snippet: 'Snippet',
  object: 'Insert',
  output: 'Output',
  extractor: 'Extractor',
  connector: 'Connector',
  fillTemplate: 'Fill template',
  update: 'Update from new version',
};

export const nodeName = (node: GraphNode | undefined, fallback = '') => node?.name?.trim() || fallback || node?.id || '';

export function docKind(fileName: string | undefined): DocKind {
  const ext = fileName?.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'html' || ext === 'htm' || ext === 'xhtml') return 'html';
  if (ext === 'docx' || ext === 'pptx' || ext === 'json') return ext;
  return 'other';
}

/** A node's result as a page variant sees it. */
export function resultFor(results: Results, nodeId: string, variant: string): NodeResult | undefined {
  return (variant ? results.variants[variant]?.[nodeId] : undefined) ?? results.base[nodeId];
}

/** The Outputs after a node (or the node itself, if it is one), in graph order. */
export function pagesAfter(graph: Graph, nodeId: string): GraphNode[] {
  const after = new Set([nodeId, ...downstreamOf(graph, nodeId)]);
  return graph.nodes.filter((n) => n.type === 'output' && after.has(n.id));
}

const incoming = (graph: Graph, id: string, port?: string) => graph.edges.filter((e) => e.target === id && (!port || e.targetPort === port));
const nodeById = (graph: Graph, id: string) => graph.nodes.find((n) => n.id === id);

/** Nodes that pass on part of a document (an Update input may come through one of them). */
const PASSES_ON = new Set(['selector', 'extractor', 'connector']);

/**
 * The Document Source behind an input of a node: straight, or through Selectors, Extractors or Connectors (e.g. a
 * Selector picking the part of the page an Update changes).
 */
export function documentSourceInto(graph: Graph, nodeId: string, port: string): GraphNode | undefined {
  let edge = graph.edges.find((e) => e.target === nodeId && e.targetPort === port);
  for (let hops = 0; edge && hops < 10; hops++) {
    const from = nodeById(graph, edge.source);
    if (!from || from.type === 'documentSource') return from;
    if (!PASSES_ON.has(from.type)) return undefined;
    const id = from.id;
    edge = graph.edges.find((e) => e.target === id);
  }
  return undefined;
}

export function describeProject(graph: Graph, results: Results, files: Record<string, StoredFile> = {}): ProjectSummary {
  const order = safeOrder(graph);
  const outputs = order.filter((n) => n.type === 'output');
  const pages = outputs.map((o) => describePage(graph, o, results));
  // Two pages would download as the same file: name them after the pages.
  const counts = new Map<string, number>();
  for (const p of pages) counts.set(p.fileName, (counts.get(p.fileName) ?? 0) + 1);
  for (const page of pages) {
    if ((counts.get(page.fileName) ?? 0) > 1) page.fileName = page.fileName.replace(/((\.slides)?\.html|\.edited\.json|(\.edited)?\.pptx)$/, `-${slug(page.name)}$1`);
  }
  const pageGroups = groupPages(outputs);

  const documents: SimpleDocument[] = [];
  const additions: Addition[] = [];
  const advanced: AdvancedNode[] = [];
  let fill: FillSummary | undefined;
  let update: UpdateSummary | undefined;
  const describedSelectors = new Set<string>();

  for (const node of order) {
    if (node.type === 'documentSource') documents.push(describeDocument(graph, node, results, files));
    else if (node.type === 'fillTemplate' && !fill) fill = describeFill(node, results);
    else if (node.type === 'update' && !update) update = describeUpdate(graph, node, results);
    else if (node.type === 'object') {
      const found = describeInsert(graph, node, results);
      additions.push(...found);
      for (const e of incoming(graph, node.id, 'where')) describedSelectors.add(e.source);
    } else if (node.type === 'snippet') {
      additions.push(describeSnippet(graph, node, results));
      for (const e of incoming(graph, node.id, 'selection')) describedSelectors.add(e.source);
    }
  }
  for (const node of order) {
    if (['documentSource', 'object', 'snippet', 'output'].includes(node.type)) continue;
    if (node.type === 'fillTemplate' && fill?.nodeId === node.id) continue;
    if (node.type === 'update' && update?.nodeId === node.id) continue;
    if (node.type === 'selector' && describedSelectors.has(node.id)) continue;
    advanced.push({ nodeId: node.id, name: nodeName(node), type: TYPE_NAMES[node.type] ?? node.type, summary: summarise(node) });
  }
  return { documents, fill, ...(update && { update }), additions, pages, pageGroups, advanced };
}

function safeOrder(graph: Graph): GraphNode[] {
  try {
    return topologicalSort(graph).map((id) => nodeById(graph, id)).filter((n): n is GraphNode => !!n);
  } catch {
    return graph.nodes;
  }
}

/** Pages that share settings (the same variant) go together. */
export function groupPages(outputs: GraphNode[]): PageGroup[] {
  const groups = new Map<string, PageGroup>();
  for (const o of outputs) {
    const key = outputVariant(o);
    const g = groups.get(key) ?? { key, pageIds: [], names: [] };
    g.pageIds.push(o.id);
    g.names.push(nodeName(o));
    groups.set(key, g);
  }
  return [...groups.values()];
}

// ---------------------------------------------------------------------------------------------- documents

function describeDocument(graph: Graph, node: GraphNode, results: Results, files: Record<string, StoredFile>): SimpleDocument {
  const config = (node.config ?? {}) as DocumentSourceConfig;
  const file = config.fileId ? files[config.fileId] : undefined;
  const result = results.base[node.id];
  const doc = result?.outputs.document as CmsDocument | undefined;
  const fileName = file?.name ?? doc?.meta.fileName;
  const kind = docKind(fileName);
  const { role, roleKind } = documentRole(graph, node, kind);
  return {
    nodeId: node.id,
    name: node.name?.trim() || fileName || node.id,
    fileId: config.fileId,
    fileName,
    kind,
    role,
    roleKind,
    status: !config.fileId ? 'none' : result?.status === 'ok' ? 'ok' : result?.status === 'error' ? 'error' : 'waiting',
    message: result?.message,
    warnings: result?.warnings ?? [],
    config,
    pages: pagesAfter(graph, node.id).map((o) => nodeName(o)),
  };
}

const KIND_WORDS: Record<DocKind, string> = { html: 'HTML', docx: 'Word', pptx: 'PowerPoint', json: 'JSON', other: 'a file' };

function documentRole(graph: Graph, node: GraphNode, kind: DocKind): Pick<SimpleDocument, 'role' | 'roleKind'> {
  const out = graph.edges.filter((e) => e.source === node.id);
  // Into an Update through a Selector (or Extractor / Connector): the same role.
  for (const t of graph.nodes) {
    if (t.type !== 'update') continue;
    for (const port of ['page', 'original', 'updated']) {
      if (graph.edges.some((e) => e.source === node.id && e.target === t.id)) continue;
      if (documentSourceInto(graph, t.id, port)?.id !== node.id) continue;
      if (port === 'page') return { role: 'Page (made by hand)', roleKind: 'main' };
      return { role: `${port === 'original' ? 'Original version' : 'New version'} (${KIND_WORDS[kind]})`, roleKind: 'content' };
    }
  }
  for (const e of out) {
    const target = nodeById(graph, e.target);
    if (target?.type === 'fillTemplate' && e.targetPort === 'template') return { role: 'Page code (HTML template)', roleKind: 'template' };
    if (target?.type === 'fillTemplate' && e.targetPort === 'content') return { role: `Text (from ${KIND_WORDS[kind]})`, roleKind: 'content' };
    if (target?.type === 'update' && e.targetPort === 'page') return { role: 'Page (made by hand)', roleKind: 'main' };
    if (target?.type === 'update' && e.targetPort === 'original') return { role: `Original version (${KIND_WORDS[kind]})`, roleKind: 'content' };
    if (target?.type === 'update' && e.targetPort === 'updated') return { role: `New version (${KIND_WORDS[kind]})`, roleKind: 'content' };
  }
  // Copied into another document (an Insert's content, maybe through an Extractor or Connector).
  const copied = (id: string, seen = new Set<string>()): boolean =>
    graph.edges.some((e) => {
      if (e.source !== id || seen.has(e.target)) return false;
      seen.add(e.target);
      const t = nodeById(graph, e.target);
      if (t?.type === 'object' && e.targetPort === 'content') return true;
      return (t?.type === 'extractor' || t?.type === 'connector') && copied(t.id, seen);
    });
  if (copied(node.id)) return { role: 'Part of it is copied into the page', roleKind: 'copied' };
  // Straight into an Output that has other documents too, after them.
  const intoOutput = out.find((e) => nodeById(graph, e.target)?.type === 'output');
  if (intoOutput && incoming(graph, intoOutput.target, 'document')[0]?.source !== node.id) return { role: 'Added at the end of the page', roleKind: 'extra' };
  return { role: 'Main document', roleKind: 'main' };
}

// ---------------------------------------------------------------------------------------------- fill template

function describeFill(node: GraphNode, results: Results): FillSummary {
  const rows = ((node.config as { rows?: FillRow[] })?.rows ?? []) as FillRow[];
  const report = (results.base[node.id]?.outputs.report as FillReport[] | undefined) ?? [];
  return {
    nodeId: node.id,
    name: nodeName(node),
    rows: rows.map((row) => {
      const r = report.find((x) => x.id === row.id);
      const label = isRepeatRow(row) ? `${humanise(row.id)} (one per ${describeItem(row.items)})` : humanise(row.id);
      const status = !r ? 'unknown' : r.problem ? 'problem' : r.warning ? 'warning' : 'ok';
      const detail = !r
        ? 'Not filled yet'
        : r.problem ?? r.warning ?? (isRepeatRow(row) ? `${r.filled} ${r.filled === 1 ? 'item' : 'items'}` : r.filled ? 'Filled' : 'Nothing to fill');
      return { id: row.id, label, status, detail };
    }),
  };
}

const UPDATE_PROBLEMS = new Set(['not-found', 'low-confidence', 'conflict', 'not-placed']);

function describeUpdate(graph: Graph, node: GraphNode, results: Results): UpdateSummary {
  const result = results.base[node.id];
  const changes = result?.status === 'ok' ? ((result.outputs.report as UpdateChange[] | undefined) ?? []) : [];
  const info = (result?.info ?? {}) as { found?: number; foundInCode?: number; units?: number };
  const after = new Set(downstreamOf(graph, node.id));
  return {
    nodeId: node.id,
    name: nodeName(node),
    changes,
    decisions: (node.config as UpdateNodeConfig)?.decisions ?? {},
    applied: changes.filter((c) => c.status === 'applied').length,
    problems: changes.filter((c) => UPDATE_PROBLEMS.has(c.status)).length,
    ...(typeof info.found === 'number' && { found: info.found, units: info.units, ...(info.foundInCode && { foundInCode: info.foundInCode }) }),
    ...(result && result.status !== 'ok' && { message: result.message ?? (result.status === 'error' ? 'Error' : 'Waiting…') }),
    pageIds: graph.nodes.filter((n) => n.type === 'output' && after.has(n.id)).map((n) => n.id),
  };
}

const describeItem = (selector: SelectorConfig) => (selector.mode === 'heading' && selector.text ? `“${clip(selector.text)}” section` : describeTarget(selector));

const humanise = (id: string) => {
  const words = id.replace(/[-_]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : id;
};

// ---------------------------------------------------------------------------------------------- additions

/** Additions made by an Insert node: one per item, or the node's single content (or a removal). */
function describeInsert(graph: Graph, node: GraphNode, results: Results): Addition[] {
  const outputs = pagesAfter(graph, node.id);
  const own = node.config as ObjectNodeConfig;
  const configs = outputs.map((o) => variantConfig<ObjectNodeConfig>(node, outputVariant(o)));
  const hasItems = configs.some((c) => c.items?.length) || !!own.items?.length;

  if (hasItems) {
    // Every item id on any page, in the order of the node's own settings, then others.
    const ids: string[] = [];
    for (const c of [own, ...configs]) for (const i of c.items ?? []) if (!ids.includes(i.id)) ids.push(i.id);
    return ids.map((itemId) => {
      const uses = outputs.map((o, p): AdditionUse => {
        const items = configs[p].items ?? [];
        const index = items.findIndex((i) => i.id === itemId);
        const item = items[index];
        const variant = outputVariant(o);
        if (!item) return { pageId: o.id, page: nodeName(o), status: 'ok' };
        return { pageId: o.id, page: nodeName(o), content: item.content, ...itemStatus(resultFor(results, node.id, variant), index) };
      });
      const item = (own.items ?? []).find((i) => i.id === itemId) ?? configs.flatMap((c) => c.items ?? []).find((i) => i.id === itemId)!;
      const present = uses.filter((u) => u.content);
      return {
        key: `${node.id}:${itemId}`,
        nodeId: node.id,
        itemId,
        itemIndex: (own.items ?? []).findIndex((i) => i.id === itemId),
        kind: contentKind(item.content),
        title: describeContent(item.content),
        label: item.label?.trim() || undefined,
        where: describeItemPlace(item),
        uses,
        differs: new Set(present.map((u) => JSON.stringify(u.content))).size > 1 || (present.length > 0 && present.length < uses.length),
        status: worst(present.map((u) => u.status)),
        editable: true,
        optional: item.optional,
      };
    });
  }

  // One thing: what comes into Where says where.
  const whereEdge = incoming(graph, node.id, 'where')[0];
  const whereNode = whereEdge && nodeById(graph, whereEdge.source);
  const contentEdge = incoming(graph, node.id, 'content')[0];
  const place: ObjectPlace | undefined = own.place ?? (whereEdge?.sourcePort === 'selection' ? 'replace' : undefined);
  const removal = own.content.kind === 'selection' && !contentEdge && (place === 'replace' || place === 'inside');
  const target = whereNode ? whereNode.name?.trim() || describeSelectorNode(whereNode) : undefined;
  let where: string;
  if (!whereNode) where = 'On its own';
  else if (whereNode.type === 'selector') {
    const sel = whereNode.config as SelectorConfig & { place?: ObjectPlace };
    const effective = place ?? sel.place ?? 'after';
    where = sel.mode === 'point' ? describePoint(sel.point, place) : `${PLACE_WORDS[effective]} ${lower(target!)}`;
  } else where = own.point ? describePoint(own.point, place) : 'Not placed yet';

  let title: string;
  if (removal) title = `Leaves out ${lower(target ?? 'what was selected')}`;
  else if (own.content.kind === 'selection') {
    const from = contentEdge && nodeById(graph, contentEdge.source);
    title = `Content from ${from ? nodeName(from) : 'another document'}`;
  } else title = node.name?.trim() || describeContent(own.content);
  const uses = outputs.map((o): AdditionUse => {
    const r = resultFor(results, node.id, outputVariant(o));
    return { pageId: o.id, page: nodeName(o), content: configs[outputs.indexOf(o)].content, ...nodeStatus(r) };
  });
  return [
    {
      key: node.id,
      nodeId: node.id,
      kind: removal ? 'removal' : contentKind(own.content),
      title,
      where: removal ? 'Wherever it is on the page' : where,
      uses,
      differs: new Set(uses.map((u) => JSON.stringify(u.content))).size > 1,
      status: worst(uses.map((u) => u.status)),
      editable: !removal && own.content.kind !== 'selection',
    },
  ];
}

function describeSnippet(graph: Graph, node: GraphNode, results: Results): Addition {
  const outputs = pagesAfter(graph, node.id);
  const edge = incoming(graph, node.id, 'selection')[0];
  const from = edge && nodeById(graph, edge.source);
  const where = !from
    ? 'Not connected'
    : from.type === 'selector'
      ? `On ${lower(from.name?.trim() || describeSelectorNode(from))}`
      : 'Around the whole page';
  const name = (c: SnippetNodeConfig) => (c.custom ? `Own look (${c.custom.className || 'custom'})` : c.snippet?.name ?? 'Snippet');
  const uses = outputs.map((o): AdditionUse => {
    const c = variantConfig<SnippetNodeConfig>(node, outputVariant(o));
    return { pageId: o.id, page: nodeName(o), snippetName: name(c), ...nodeStatus(resultFor(results, node.id, outputVariant(o))) };
  });
  return {
    key: node.id,
    nodeId: node.id,
    kind: 'snippet',
    title: node.name?.trim() || name(node.config as SnippetNodeConfig),
    where,
    uses,
    differs: new Set(uses.map((u) => u.snippetName)).size > 1,
    status: worst(uses.map((u) => u.status)),
    editable: false,
  };
}

function itemStatus(result: NodeResult | undefined, index: number): Pick<AdditionUse, 'status' | 'message'> {
  if (!result) return { status: 'waiting', message: 'Not made yet' };
  if (result.status !== 'ok') return { status: result.status === 'error' ? 'problem' : 'waiting', message: result.message };
  const prefix = new RegExp(`^Item ${index + 1}( \\(|:)`);
  const problem = result.problems?.find((p) => prefix.test(p));
  if (problem) return { status: 'problem', message: withoutItemPrefix(problem) };
  const warning = result.warnings.find((w) => prefix.test(w));
  if (warning) return { status: 'warning', message: withoutItemPrefix(warning) };
  return { status: 'ok' };
}

const withoutItemPrefix = (text: string) => {
  const t = text.replace(/^Item \d+( \([^)]*\))?: /, '');
  return t[0]?.toUpperCase() + t.slice(1);
};

function nodeStatus(result: NodeResult | undefined): Pick<AdditionUse, 'status' | 'message'> {
  if (!result) return { status: 'waiting', message: 'Not made yet' };
  if (result.status === 'error' || result.status === 'blocked') return { status: 'problem', message: result.message };
  if (result.status === 'waiting') return { status: 'waiting', message: result.message };
  if (result.problems?.length) return { status: 'problem', message: result.problems[0] };
  if (result.warnings.length) return { status: 'warning', message: result.warnings[0] };
  return { status: 'ok' };
}

const RANK = { ok: 0, waiting: 1, warning: 2, problem: 3 } as const;
function worst(statuses: Addition['status'][]): Addition['status'] {
  return statuses.reduce<Addition['status']>((w, s) => (RANK[s] > RANK[w] ? s : w), 'ok');
}

export function contentKind(content: InsertContent): AdditionKind {
  switch (content.kind) {
    case 'image':
    case 'imageUrl':
      return 'image';
    case 'video':
      return 'video';
    case 'videoUrl':
      return 'embed';
    case 'text':
      return 'text';
    case 'code':
      return 'code';
    default:
      return 'content';
  }
}

/** "Picture: The vegetable beds at dawn", "Video", "Text: “Lorem…”". */
export function describeContent(content: InsertContent): string {
  const short = (s: string, n = 48) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
  switch (content.kind) {
    case 'image':
    case 'imageUrl':
      return content.alt?.trim() ? `Picture: ${short(content.alt.trim())}` : 'Picture';
    case 'video':
      return content.caption?.trim() ? `Video: ${short(content.caption.trim())}` : 'Video';
    case 'videoUrl':
      return content.url ? `Video from ${hostOf(content.url)}` : 'Video';
    case 'text':
      return content.text.trim() ? `Text: “${short(content.text.trim().replace(/\s+/g, ' '), 40)}”` : 'Text';
    case 'code':
      return content.render === 'html' ? 'HTML code' : 'Code block';
    default:
      return 'Content from another document';
  }
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'a link';
  }
};

// ---------------------------------------------------------------------------------------------- places

export const PLACE_WORDS: Record<ObjectPlace, string> = {
  before: 'Before',
  after: 'After',
  start: 'At the start of',
  end: 'At the end of',
  replace: 'In place of',
  inside: 'Inside',
};

const lower = (s: string) => (/^[A-Z][a-z]/.test(s) && !/^[A-Z][a-z]+[A-Z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

export function describeItemPlace(item: Pick<InsertItem, 'selector' | 'place' | 'point'>): string {
  if (item.point) return describePoint(item.point);
  return describePlace(item.selector, item.place);
}

/** "After the first paragraph", "Before the section “Rainfall”", "Before step “tie”". */
export function describePlace(selector: SelectorConfig, place: ObjectPlace): string {
  if (selector.mode === 'point') return describePoint(selector.point, place);
  if (selector.mode === 'all' && (selector.scope ?? 'document') === 'document') {
    if (place === 'before' || place === 'start') return 'At the start of the page';
    if (place === 'after' || place === 'end') return 'At the end of the page';
  }
  return `${PLACE_WORDS[place]} ${describeTarget(selector)}`;
}

export function describePoint(point: InsertionPoint | undefined, place?: ObjectPlace): string {
  if (!point) return 'Not placed yet';
  const p = place && place !== 'replace' && place !== 'inside' ? place : point.place;
  const a = point.anchor;
  let target: string;
  if (a.image) target = a.image.alt ? `the picture “${clip(a.image.alt)}”` : `picture ${a.image.number}`;
  else if (a.semantic) target = `the heading “${clip(a.semantic.headingText)}”`;
  else if (a.textQuote?.exact) target = `“${clip(a.textQuote.exact.replace(/\s+/g, ' '))}”`;
  else target = 'the place picked';
  return `${PLACE_WORDS[p]} ${target}`;
}

const clip = (s: string, n = 40) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

const TAG_WORDS: Record<string, [string, string]> = {
  p: ['paragraph', 'paragraphs'],
  h1: ['main title', 'main titles'],
  h2: ['heading', 'headings'],
  h3: ['subheading', 'subheadings'],
  table: ['table', 'tables'],
  img: ['picture', 'pictures'],
  figure: ['figure', 'figures'],
  ul: ['list', 'lists'],
  ol: ['numbered list', 'numbered lists'],
  blockquote: ['quote', 'quotes'],
  section: ['section', 'sections'],
  li: ['list item', 'list items'],
};

/** What a selector picks, in a few words ("the first paragraph", "every table", "the section “Rainfall”"). */
export function describeTarget(selector: SelectorConfig): string {
  switch (selector.mode) {
    case 'css': {
      const css = selector.selector.trim();
      if (/^h1\s*\+\s*p$/i.test(css)) return 'the first paragraph';
      const step = /\[data-step=["']?([^"'\]]+)["']?\]/.exec(css);
      if (step) return `step “${step[1]}”`;
      const words = TAG_WORDS[css.toLowerCase()];
      if (words) return `every ${words[0]}`;
      return `“${clip(css, 60)}”`;
    }
    case 'heading':
      return selector.text ? `the section “${clip(selector.text)}”` : 'every section';
    case 'all':
      return (selector.scope ?? 'document') === 'document' ? 'the whole page' : 'every block';
    case 'regex':
      return `text matching “${clip(selector.pattern)}”`;
    case 'jsonField':
      return `the field ${selector.path}`;
    case 'slide':
      return selector.slides ? `slides ${selector.slides}` : 'every slide';
    case 'image':
      return selector.images ? `pictures ${selector.images}` : selector.text ? `pictures “${selector.text}”` : 'every picture';
    case 'manual':
      return selector.anchors.length === 1 ? 'the part picked by hand' : `${selector.anchors.length} parts picked by hand`;
    case 'point':
      return 'the place picked';
  }
}

function describeSelectorNode(node: GraphNode): string {
  return node.type === 'selector' ? describeTarget(node.config as SelectorConfig) : nodeName(node);
}

function summarise(node: GraphNode): string {
  if (node.type === 'selector' || node.type === 'extractor') return `Picks ${describeTarget(node.config as SelectorConfig)}`;
  if (node.type === 'fillTemplate') return 'Puts text into page code';
  if (node.type === 'update') return 'Makes the new version’s changes in the page';
  if (node.type === 'connector') return 'Passes its input on';
  return TYPE_NAMES[node.type] ?? node.type;
}

// ---------------------------------------------------------------------------------------------- pages

const STEP_OF: Record<string, SimpleStep> = { documentSource: 'documents', fillTemplate: 'documents', object: 'additions', snippet: 'additions' };

function describePage(graph: Graph, output: GraphNode, results: Results): SimplePage {
  const config = (output.config ?? {}) as OutputConfig;
  const result = results.base[output.id];
  const format = config.format ?? 'html';
  const problems: PageProblem[] = (result?.upstreamProblems ?? []).map((p) => {
    const node = nodeById(graph, p.nodeId);
    const step = node ? (STEP_OF[node.type] ?? (node.type === 'selector' && feedsAddition(graph, node.id) ? 'additions' : 'advanced')) : 'advanced';
    return { nodeId: p.nodeId, node: nodeName(node, p.nodeId), text: p.problem, step };
  });
  for (const p of result?.problems ?? []) problems.push({ nodeId: output.id, node: nodeName(output), text: p, step: 'pages' });
  const input = incoming(graph, output.id, 'document')[0];
  const doc = input ? (resultFor(results, input.source, outputVariant(output))?.outputs[input.sourcePort] as CmsDocument | undefined) : undefined;
  const fileName = pageFileName(output, doc?.meta.fileName, format);
  // Ready only once the result holds the chosen format (just after the format changed it may still be the old one).
  const ok = result?.status === 'ok' && !!pageContent(result, format);
  const blocked = !!config.strict && problems.length > 0;
  return {
    outputId: output.id,
    name: nodeName(output),
    variant: outputVariant(output),
    format,
    strict: !!config.strict,
    status: result?.status ?? 'none',
    message: result?.message,
    problems,
    fileName,
    downloadable: ok && !blocked,
    reason: !result ? 'Not made yet' : !ok ? (result.message ?? 'Not made yet') : blocked ? `Fix the ${problems.length === 1 ? 'problem' : `${problems.length} problems`} first` : undefined,
  };
}

function feedsAddition(graph: Graph, id: string) {
  return graph.edges.some((e) => e.source === id && ['object', 'snippet'].includes(nodeById(graph, e.target)?.type ?? ''));
}

/** "garden-year.html", "garden-year-interactive.html", "deck.slides.html", "data.edited.json". */
export function pageFileName(output: GraphNode, sourceName: string | undefined, format: SimplePage['format']): string {
  const base = (sourceName ?? 'page').replace(/\.[^.]+$/, '') || 'page';
  const variant = outputVariant(output);
  const suffix = variant ? `-${variant.toLowerCase().replace(/\s+/g, '-')}` : '';
  if (format === 'json') return `${base}${suffix}.edited.json`;
  if (format === 'pptx') return `${base}${suffix}${(output.config as OutputConfig).template ? '' : '.edited'}.pptx`;
  return `${base}${suffix}${format === 'slides' ? '.slides' : ''}.html`;
}

const slug = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'page';

/** The page's content to download (undefined when there is none yet). */
export function pageContent(result: NodeResult | undefined, format: SimplePage['format']): { content: string | Uint8Array; type: string } | undefined {
  if (result?.status !== 'ok') return undefined;
  if (format === 'pptx') return ArrayBuffer.isView(result.outputs.pptx) ? { content: result.outputs.pptx as Uint8Array, type: PPTX_MIME } : undefined;
  if (format === 'json') return typeof result.outputs.json === 'string' ? { content: result.outputs.json, type: 'application/json' } : undefined;
  return typeof result.outputs.html === 'string' ? { content: result.outputs.html, type: 'text/html' } : undefined;
}

/** How far along the project is, for the progress strip. */
export function progressOf(summary: ProjectSummary): Record<SimpleStep, 'todo' | 'done' | 'attention'> {
  const docs = summary.documents;
  const documents = !docs.length || docs.every((d) => d.status === 'none') ? 'todo' : docs.some((d) => d.status === 'error' || d.status === 'none') || summary.fill?.rows.some((r) => r.status === 'problem') ? 'attention' : 'done';
  const additions =
    summary.additions.some((a) => a.status === 'problem') || summary.update?.problems ? 'attention' : summary.additions.length || summary.update?.changes.length ? 'done' : 'todo';
  const pages = !summary.pages.length ? 'todo' : summary.pages.some((p) => p.problems.length || p.status === 'error') ? 'attention' : summary.pages.some((p) => p.downloadable) ? 'done' : 'todo';
  return { documents, additions, pages };
}
