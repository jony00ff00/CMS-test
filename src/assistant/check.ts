// Runs a planned graph before it is recommended, and compares it with the project as it is: a plan is only
// "ready" when every node it adds or changes works, nothing that worked before breaks or gets new problems, every
// new node is connected on the way to an Output, and what the model said it expected actually happens.
// Pure TS: the engine's own evaluator does the run (on its own cache, so the editor's is untouched).
import {
  downstreamOf, GraphEvaluator, nodeRegistry, textOf, indexDocument,
  type CmsDocument, type Graph, type GraphNode, type NodeRegistry, type NodeResult, type StoredFile,
} from '../engine';
import { digestDocument, shorten } from './inventory';
import type { PlanExpectation, PlannedGraph } from './plan';
import { validateConfig } from './validate';

export type Severity = 'block' | 'needs-you' | 'info';

export interface CheckFinding {
  severity: Severity;
  message: string;
  nodeId?: string;
}

export interface PlanCheck {
  /** ready: recommended as it is; needs-you: works once the person does what the findings say; not-recommended: wrong. */
  verdict: 'ready' | 'needs-you' | 'not-recommended';
  findings: CheckFinding[];
  /** Matches of the Selectors and Extractors the plan touches. */
  selectors: { nodeId: string; label: string; matches: number }[];
  /** Each Output after the plan (and before it, when it was there). */
  outputs: { nodeId: string; label: string; before?: PageSummary; after?: PageSummary }[];
  /** The planned graph's results (for showing what it makes). */
  results: Record<string, NodeResult>;
}

export interface PageSummary {
  characters: number;
  headings: number;
  images: number;
  problems: number;
}

export interface CheckContext {
  registry?: NodeRegistry;
  files: Record<string, StoredFile>;
  /** Defaults to one evaluator kept for the assistant, so checking the same documents again is quick. */
  evaluator?: GraphEvaluator;
}

let shared: GraphEvaluator | undefined;
const assistantEvaluator = () => (shared ??= new GraphEvaluator(nodeRegistry, { cacheSize: 300 }));

const SELECTING = new Set(['selector', 'extractor']);
/** Waiting for something only the person can do (pick a point, choose a file). */
const NEEDS_PERSON = /pick|click|choose|select .* by hand|upload/i;

/** Runs the planned graph and says whether the plan can be recommended. */
export async function checkPlan(start: Graph, planned: PlannedGraph, ctx: CheckContext): Promise<PlanCheck> {
  const registry = ctx.registry ?? nodeRegistry;
  const evaluator = ctx.evaluator ?? assistantEvaluator();
  const graph = planned.graph;
  const findings: CheckFinding[] = [];
  const add = (f: CheckFinding) => {
    if (!findings.some((x) => x.message === f.message)) findings.push(f);
  };
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const label = (id: string) => {
    const n = byId.get(id) ?? start.nodes.find((x) => x.id === id);
    return n ? `${registry[n.type]?.label ?? n.type}${n.name ? ` “${n.name}”` : ''} (${id})` : id;
  };

  // 1. Steps that could not be done.
  for (const e of planned.errors) add({ severity: 'block', message: `A step could not be done: ${e}` });

  // 2. Settings that cannot work, on the nodes the plan adds or changes.
  for (const id of planned.touched) {
    const node = byId.get(id);
    if (!node) continue;
    for (const f of validateConfig(node, { files: ctx.files })) add({ severity: f.severity === 'error' ? 'block' : 'needs-you', message: f.message, nodeId: id });
  }

  // 3. The shape of the flow: new nodes connected, on the way to an Output.
  const outputs = graph.nodes.filter((n) => registry[n.type]?.gathersProblems || n.type === 'output');
  if (graph.nodes.length && !outputs.length) add({ severity: 'block', message: 'There is no Output node: add one at the end of the flow to make the page' });
  const reachesOutput = (id: string) => outputs.some((o) => o.id === id) || downstreamOf(graph, id).some((d) => outputs.some((o) => o.id === d));
  for (const id of planned.added) {
    if (!graph.edges.some((e) => e.source === id || e.target === id)) add({ severity: 'block', message: `${label(id)} is not connected to anything`, nodeId: id });
    else if (!reachesOutput(id)) add({ severity: 'block', message: `${label(id)} does not lead to an Output, so it changes no page: connect it on the way to one`, nodeId: id });
  }

  // 4. Run both (the start graph's results are usually cached) and compare.
  const [before, after] = await Promise.all([evaluator.evaluate(start, { files: ctx.files }), evaluator.evaluate(graph, { files: ctx.files })]);
  const affected = new Set<string>();
  for (const id of planned.touched) {
    affected.add(id);
    for (const d of downstreamOf(graph, id)) affected.add(d);
  }
  const isNeedsYou = (id: string) => findings.some((f) => f.nodeId === id && f.severity === 'needs-you');
  const upstreamOf = (id: string): string[] => {
    const out = new Set<string>();
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop()!;
      for (const e of graph.edges) if (e.target === cur && !out.has(e.source)) {
        out.add(e.source);
        stack.push(e.source);
      }
    }
    return [...out];
  };
  for (const node of graph.nodes) {
    const r = after.results[node.id];
    const was = before.results[node.id];
    if (!r) continue;
    const mine = affected.has(node.id);
    const upstreamWaits = upstreamOf(node.id).some((u) => isNeedsYou(u) || after.results[u]?.status === 'waiting');
    const upstreamFailed = upstreamOf(node.id).some((u) => after.results[u]?.status === 'error');
    if (r.status === 'error') {
      add({ severity: 'block', message: `${label(node.id)} fails: ${r.message ?? 'error'}${!mine ? ' (it worked before the plan)' : ''}`, nodeId: node.id });
    } else if (r.status === 'blocked' && !upstreamFailed) {
      add({ severity: 'block', message: `${label(node.id)} cannot run: ${r.message ?? 'a node before it failed'}`, nodeId: node.id });
    } else if (r.status === 'waiting' && !isNeedsYou(node.id) && !upstreamWaits) {
      const message = r.message ?? 'waiting';
      if (NEEDS_PERSON.test(message)) add({ severity: 'needs-you', message: `${label(node.id)}: ${message}`, nodeId: node.id });
      else if (mine || was?.status === 'ok') add({ severity: 'block', message: `${label(node.id)} waits: ${message}`, nodeId: node.id });
    }
    if (!mine && was?.status === 'ok' && r.status !== 'ok' && r.status !== 'error') {
      add({ severity: 'block', message: `${label(node.id)} worked before the plan and now does not (${r.status})`, nodeId: node.id });
    }
    // New problems (expectations not met, places not found, empty required slots, …).
    const old = new Set(was?.problems ?? []);
    for (const p of r.problems ?? []) if (!old.has(p)) add({ severity: 'block', message: `${label(node.id)}: ${p}`, nodeId: node.id });
    if (mine) {
      const oldWarnings = new Set(was?.warnings ?? []);
      for (const w of r.warnings) if (!oldWarnings.has(w)) add({ severity: 'info', message: `${label(node.id)}: ${w}`, nodeId: node.id });
    }
  }

  // 5. Selectors that find nothing, with what there is to find.
  const selectors: PlanCheck['selectors'] = [];
  for (const id of affected) {
    const node = byId.get(id);
    const r = after.results[id];
    if (!node || !SELECTING.has(node.type) || r?.status !== 'ok' || typeof r.info.matches !== 'number') continue;
    selectors.push({ nodeId: id, label: label(id), matches: r.info.matches });
    const expected = planned.expectations.find((e) => e.nodeId === id)?.expect.matches;
    const zeroWanted = expected === 0 || (typeof expected === 'object' && (expected.max ?? 1) === 0);
    if (r.info.matches === 0 && !zeroWanted) {
      add({ severity: 'block', message: `${label(id)} matches nothing in its document.${hintFor(node, inputDocument(graph, after.results, id))}`, nodeId: id });
    }
  }

  // 6. What the model said it expected.
  for (const { nodeId, expect } of planned.expectations) {
    const r = after.results[nodeId];
    if (r?.status !== 'ok') continue;
    for (const miss of missedExpectations(expect, r)) add({ severity: 'block', message: `${label(nodeId)}: ${miss}`, nodeId });
  }

  const outputSummaries = outputs.map((o) => ({
    nodeId: o.id,
    label: label(o.id),
    ...(before.results[o.id]?.status === 'ok' && { before: pageSummary(before.results[o.id]) }),
    ...(after.results[o.id]?.status === 'ok' && { after: pageSummary(after.results[o.id]) }),
  }));
  const verdict = findings.some((f) => f.severity === 'block') ? 'not-recommended' : findings.some((f) => f.severity === 'needs-you') ? 'needs-you' : 'ready';
  return { verdict, findings, selectors, outputs: outputSummaries, results: after.results };
}

/** The document coming into a node (its first document-like input). */
function inputDocument(graph: Graph, results: Record<string, NodeResult>, id: string): CmsDocument | undefined {
  for (const e of graph.edges) {
    if (e.target !== id) continue;
    const v = results[e.source]?.outputs[e.sourcePort] as { kind?: string; document?: CmsDocument } | undefined;
    if (v?.kind === 'document') return v as CmsDocument;
    if (v?.document?.kind === 'document') return v.document;
  }
  return undefined;
}

/** What a selector could pick instead: the elements, classes and headings the document has. */
function hintFor(node: GraphNode, doc: CmsDocument | undefined): string {
  if (!doc) return ' Connect a document to it.';
  const d = digestDocument(doc);
  const c = node.config as { mode?: string; selector?: string; text?: string };
  const parts: string[] = [];
  if (c.mode === 'heading' || c.mode === 'css') {
    if (d.outline.length) parts.push(`headings ${d.outline.slice(0, 12).map((h) => `h${h.level} “${shorten(h.text, 40)}”`).join(', ')}`);
  }
  if (c.mode === 'css' || !c.mode) {
    if (d.tags.length) parts.push(`elements ${d.tags.slice(0, 14).map(([t, n]) => `${t}×${n}`).join(', ')}`);
    if (d.classes.length) parts.push(`classes ${d.classes.slice(0, 14).map(([x]) => `.${x}`).join(', ')}`);
  }
  if (c.mode === 'slide' && d.slides?.length) parts.push(`slides ${d.slides.map((s) => `${s.number}${s.title ? ` “${shorten(s.title, 30)}”` : ''}`).join(', ')}`);
  if (c.mode === 'jsonField' && d.jsonPaths?.length) parts.push(`fields ${d.jsonPaths.slice(0, 14).join(', ')}`);
  if (c.mode === 'image') parts.push(d.images.length ? `${d.images.length} images` : 'no images');
  return parts.length ? ` The document has ${parts.join('; ')}.` : '';
}

/** Expectations a result does not meet, in words. */
export function missedExpectations(expect: PlanExpectation, r: NodeResult): string[] {
  const out: string[] = [];
  if (expect.matches !== undefined && typeof r.info.matches === 'number') {
    const n = r.info.matches;
    const { min, max } = typeof expect.matches === 'number' ? { min: expect.matches, max: expect.matches } : expect.matches;
    if ((min !== undefined && n < min) || (max !== undefined && n > max)) {
      const want = min === max ? `${min}` : min !== undefined && max !== undefined ? `${min} to ${max}` : min !== undefined ? `at least ${min}` : `at most ${max}`;
      out.push(`expected ${want} match${want === '1' ? '' : 'es'}, found ${n}`);
    }
  }
  if (expect.contains || expect.notContains) {
    const text = resultText(r).toLowerCase();
    if (expect.contains && !text.includes(expect.contains.toLowerCase())) out.push(`expected its result to contain “${expect.contains}”, and it does not`);
    if (expect.notContains && text.includes(expect.notContains.toLowerCase())) out.push(`expected its result not to contain “${expect.notContains}”, and it does`);
  }
  return out;
}

/** The visible text of a node's result (its page, or its document, or what it selected). */
function resultText(r: NodeResult): string {
  const html = r.outputs.html;
  if (typeof html === 'string') return html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
  const doc = (r.outputs.document ?? (r.outputs.selection as { document?: CmsDocument } | undefined)?.document) as CmsDocument | undefined;
  const selection = r.outputs.selection as { matches?: { match: Parameters<typeof textOf>[1] }[]; document?: CmsDocument } | undefined;
  if (selection?.matches && selection.document) {
    const ix = indexDocument(selection.document);
    return selection.matches.map((m) => textOf(ix, m.match)).join('\n');
  }
  return doc?.kind === 'document' ? indexDocument(doc).text.text : '';
}

function pageSummary(r: NodeResult): PageSummary {
  const html = typeof r.outputs.html === 'string' ? r.outputs.html : '';
  const body = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
  return {
    characters: body.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().length,
    headings: (body.match(/<h[1-6][\s>]/gi) ?? []).length,
    images: (body.match(/<img[\s>]/gi) ?? []).length,
    problems: r.upstreamProblems?.length ?? r.problems?.length ?? 0,
  };
}

/** The findings that keep a plan from being recommended, for sending back to the model. */
export function blockingMessages(check: PlanCheck): string[] {
  return check.findings.filter((f) => f.severity === 'block').map((f) => f.message);
}
