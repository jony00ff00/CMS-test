// Accepted places (picked by hand, or suggested by Claude) as part of the graph: a text place becomes a Selector
// "selected by hand" on the page, connected to the update node's Picked text input; a string in the page's code is
// stored on the node. Pure: (graph, …) → graph.
import { createAnchor } from '../anchors';
import type { Graph, GraphNode } from '../graph';
import { hashString } from '../hash';
import type { CmsDocument } from '../types';
import { shorten } from './units';
import type { UpdatePin } from '../nodes/update';
import type { MatchSuggestion } from './suggest';

/** Where the page comes from: the node and port behind the update node's Page input (through a Selector there). */
export function pageSourceOf(graph: Graph, updateId: string): { nodeId: string; port: string } | undefined {
  const into = (id: string, port: string) => graph.edges.find((e) => e.target === id && e.targetPort === port);
  let edge = into(updateId, 'page');
  // A Selector at Page: its own input is the page's document.
  for (let i = 0; edge && i < 10; i++) {
    const source = graph.nodes.find((n) => n.id === edge!.source);
    if (source?.type !== 'selector' || edge.sourcePort !== 'selection') break;
    edge = into(source.id, 'document');
  }
  return edge && { nodeId: edge.source, port: edge.sourcePort };
}

export interface PinPlace {
  change?: string;
  original: { text: string; slide?: number };
  target: MatchSuggestion['target'];
  via: 'hand' | 'claude';
  reason?: string;
  replacement?: string;
}

/**
 * Add pins to an update node: one Selector per text place (named "Replace: <old text>", placed under the node), a
 * stored pin per code string. A pin already there for the same original text is replaced (with its Selector).
 */
export function addPins(graph: Graph, updateId: string, page: CmsDocument, places: PinPlace[]): { graph: Graph; selectors: string[]; error?: string } {
  const update = graph.nodes.find((n) => n.id === updateId);
  if (!update) return { graph, selectors: [], error: `No node ${updateId}` };
  const source = places.some((p) => p.target.kind === 'range') ? pageSourceOf(graph, updateId) : undefined;
  if (places.some((p) => p.target.kind === 'range') && !source) return { graph, selectors: [], error: 'Connect the page first' };
  const config = (update.config ?? {}) as { pins?: UpdatePin[] };
  const same = (a: UpdatePin['original'], b: PinPlace['original']) => a.text === b.text && a.slide === b.slide;
  const replaced = (config.pins ?? []).filter((p) => places.some((q) => same(p.original, q.original)));
  const goneSelectors = new Set(replaced.flatMap((p) => (p.target.kind === 'selector' ? [p.target.nodeId] : [])));
  let nodes = graph.nodes.filter((n) => !goneSelectors.has(n.id));
  let edges = graph.edges.filter((e) => !goneSelectors.has(e.source) && !goneSelectors.has(e.target));
  const pins = (config.pins ?? []).filter((p) => !replaced.includes(p));
  const taken = new Set(nodes.map((n) => n.id));
  const selectors: string[] = [];
  const base = update.position ?? { x: 0, y: 0 };
  const existing = edges.filter((e) => e.target === updateId && e.targetPort === 'targets').length;
  places.forEach((place) => {
    const id = `pin-${hashString(`${place.original.slide ?? ''}\u0000${place.original.text}`)}`;
    const pinId = id;
    if (place.target.kind === 'code') {
      pins.push({ id: pinId, original: place.original, target: { kind: 'code', text: place.target.text, ...(place.target.occurrence && { occurrence: place.target.occurrence }) }, via: place.via, ...(place.reason && { reason: place.reason }), ...(place.replacement !== undefined && { replacement: place.replacement }) });
      return;
    }
    let nodeId = id;
    for (let n = 2; taken.has(nodeId); n++) nodeId = `${id}-${n}`;
    taken.add(nodeId);
    const anchor = createAnchor(page, { kind: 'text', start: place.target.start, end: place.target.end }, { id: `${nodeId}-a` });
    const k = existing + selectors.length;
    const node: GraphNode = {
      id: nodeId,
      type: 'selector',
      name: `Replace: ${shorten(place.original.text, 32)}`,
      config: { mode: 'manual', anchors: [anchor] },
      position: { x: base.x - 280, y: base.y + 180 + k * 110 },
    };
    nodes = [...nodes, node];
    edges = [
      ...edges,
      { id: `${source!.nodeId}>${nodeId}.document`, source: source!.nodeId, sourcePort: source!.port, target: nodeId, targetPort: 'document' },
      { id: `${nodeId}>${updateId}.targets`, source: nodeId, sourcePort: 'selection', target: updateId, targetPort: 'targets' },
    ];
    selectors.push(nodeId);
    pins.push({ id: pinId, original: place.original, target: { kind: 'selector', nodeId }, via: place.via, ...(place.reason && { reason: place.reason }), ...(place.replacement !== undefined && { replacement: place.replacement }) });
  });
  nodes = nodes.map((n) => (n.id === updateId ? { ...n, config: { ...config, pins } } : n));
  const groups = graph.groups && goneSelectors.size ? graph.groups.map((g) => ({ ...g, nodeIds: g.nodeIds.filter((id) => !goneSelectors.has(id)) })).filter((g) => g.nodeIds.length) : graph.groups;
  return { graph: { ...graph, nodes, edges, ...(groups && { groups }) }, selectors };
}

/** Take a pin out (and its Selector). */
export function removePin(graph: Graph, updateId: string, pinId: string): Graph {
  const update = graph.nodes.find((n) => n.id === updateId);
  const config = (update?.config ?? {}) as { pins?: UpdatePin[] };
  const pin = config.pins?.find((p) => p.id === pinId);
  if (!update || !pin) return graph;
  const gone = pin.target.kind === 'selector' ? pin.target.nodeId : undefined;
  const pins = config.pins!.filter((p) => p !== pin);
  return {
    ...graph,
    nodes: graph.nodes.filter((n) => n.id !== gone).map((n) => (n.id === updateId ? { ...n, config: withPins(config, pins) } : n)),
    edges: graph.edges.filter((e) => e.source !== gone && e.target !== gone),
    ...(graph.groups && { groups: graph.groups.map((g) => ({ ...g, nodeIds: g.nodeIds.filter((id) => id !== gone) })).filter((g) => g.nodeIds.length) }),
  };
}

/** Suggestions as places to pin. */
export const suggestionPlaces = (suggestions: MatchSuggestion[]): PinPlace[] =>
  suggestions.map((s) => ({ change: s.change, original: s.original, target: s.target, via: 'claude', reason: s.reason, ...(s.replacement !== undefined && { replacement: s.replacement }) }));

function withPins<T extends { pins?: UpdatePin[] }>(config: T, pins: UpdatePin[]): T {
  const { pins: _old, ...rest } = config;
  return (pins.length ? { ...rest, pins } : rest) as T;
}
