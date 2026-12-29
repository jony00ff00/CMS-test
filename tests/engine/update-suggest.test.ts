import { describe, expect, it } from 'vitest';
import {
  addPins, GraphEvaluator, matchRequest, nodeRegistry, pageBlocks, parseHtml, readMatchAnswer, removePin, serialize, storeFile,
  suggestionPlaces, type GraphNode,
} from '../../src/engine';

const deck = (slides: string[][]) =>
  parseHtml(slides.map((s, i) => `<section class="slide" data-slide="${i + 1}"><h2>${s[0]}</h2>${s.slice(1).map((p) => `<p>${p}</p>`).join('')}</section>`).join(''));

const original = deck([['Brine', 'Mine pumps waste brine down 38 wells', 'Tap water turns salty', 'Farmers sue the mine', 'Data: state survey 2024']]);
const updated = deck([['Brine', 'Mine pumps waste brine down 41 wells', 'Tap water turns brackish', 'Farmers sue the mine', 'Data: state survey 2025']]);
// Reworded by hand, and a line a script writes in other words.
const pageHtml = `<h1>Brine</h1><p>Pumped underground: waste brine, 38 wells</p><p>Farmers sue the mine</p><p>Source: survey, 2024</p>
<div id="chart"></div><script>const LABELS = ['Our taps now run salty', 'Wells'];</script>`;
const page = parseHtml(pageHtml, { keepCode: true });

describe('a request for Claude', () => {
  it('lists the changes not placed, with their neighbours, the page’s blocks and its scripts’ strings', () => {
    const request = matchRequest(page, original, updated, {}, 'page.html')!;
    expect(request.format).toBe('node-cms-update-matches-request');
    expect(request.page.blocks.map((b) => b.text)).toEqual(['Brine', 'Pumped underground: waste brine, 38 wells', 'Farmers sue the mine', 'Source: survey, 2024']);
    expect(request.page.code.map((c) => c.text)).toEqual(['Our taps now run salty', 'Wells']);
    const olds = request.changes.map((c) => c.old);
    expect(olds).toEqual(['Mine pumps waste brine down 38 wells', 'Tap water turns salty', 'Data: state survey 2024']);
    const taps = request.changes[1];
    expect(taps).toMatchObject({ kind: 'changed', new: 'Tap water turns brackish', slide: { number: 1, title: 'Brine' }, after: { text: 'Farmers sue the mine', block: 'b3' } });
    // The same page and changes give the same id.
    expect(matchRequest(page, original, updated, {}, 'page.html')!.id).toBe(request.id);
    expect(request.instructions).toContain('Leave out a change rather than guess');
  });

  it('is undefined when every change was placed', () => {
    const same = parseHtml('<h2>Brine</h2><p>Mine pumps waste brine down 38 wells</p><p>Tap water turns salty</p><p>Farmers sue the mine</p><p>Data: state survey 2024</p>');
    expect(matchRequest(same, original, updated)).toBeUndefined();
  });
});

describe('reading Claude’s answer', () => {
  const request = matchRequest(page, original, updated)!;
  const [wells, taps, data] = request.changes;

  it('keeps pairs that name a change and a real place, a part by its exact text', () => {
    const { suggestions, errors } = readMatchAnswer(request, page, {
      format: 'node-cms-update-matches',
      version: 1,
      request: request.id,
      matches: [
        { change: wells.id, target: 'b2', reason: 'Same fact: brine into 38 wells', confidence: 0.9 },
        { change: taps.id, target: 'c1', reason: 'The chart label says the taps run salty', confidence: 0.8 },
        { change: data.id, target: 'b4', text: 'survey, 2024', reason: 'The source line', confidence: 0.7 },
      ],
    });
    expect(errors).toEqual([]);
    expect(suggestions.map((s) => s.target)).toEqual([
      { kind: 'range', ...range('Pumped underground: waste brine, 38 wells'), text: 'Pumped underground: waste brine, 38 wells' },
      { kind: 'code', text: 'Our taps now run salty', occurrence: 0 },
      { kind: 'range', ...range('survey, 2024'), text: 'survey, 2024' },
    ]);
  });

  it('leaves out and explains pairs that do not fit', () => {
    const { suggestions, errors } = readMatchAnswer(request, page, {
      request: 'other',
      matches: [
        { change: 'nope', target: 'b2', reason: 'x' },
        { change: wells.id, target: 'b99', reason: 'x' },
        { change: taps.id, target: 'b3', text: 'not there', reason: 'x' },
        { change: data.id, target: 'b2', reason: 'x' },
        { change: data.id, target: 'b4', reason: 'x' },
      ],
    });
    expect(errors).toEqual([
      'The answer was made for another request (the page or the changes have changed since): its pairs were checked against the page as it is now',
      'Match 1: “nope” is not one of the changes asked about',
      'Match 2: “b99” is not a block or string of the page',
      'Match 3: “not there” is not in block b3',
      'Match 5: the change “Data: state survey 2024” is matched twice; the first one is kept',
    ]);
    expect(suggestions).toHaveLength(1);
    expect(readMatchAnswer(request, page, { nothing: true }).errors).toEqual(['The answer has no list of matches']);
  });
});

const range = (text: string) => {
  const b = pageBlocks(page).find((x) => x.text.includes(text))!;
  const start = b.start + b.text.indexOf(text);
  return { start, end: start + text.length };
};

describe('accepted suggestions in the graph', () => {
  const files = {
    page: storeFile('page.html', pageHtml, 'page'),
    original: storeFile('march.html', serialize(original), 'original'),
    updated: storeFile('april.html', serialize(updated), 'updated'),
  };
  const node = (id: string, type: string, config?: unknown, position = { x: 600, y: 200 }): GraphNode => ({ id, type, config: config ?? nodeRegistry[type].defaultConfig(), position });
  const graph = {
    nodes: [
      node('page', 'documentSource', { fileId: 'page', html: { keepCode: true } }),
      node('original', 'documentSource', { fileId: 'original' }),
      node('updated', 'documentSource', { fileId: 'updated' }),
      node('update', 'update'),
      node('out', 'output'),
    ],
    edges: [
      { id: 'e1', source: 'page', sourcePort: 'document', target: 'update', targetPort: 'page' },
      { id: 'e2', source: 'original', sourcePort: 'document', target: 'update', targetPort: 'original' },
      { id: 'e3', source: 'updated', sourcePort: 'document', target: 'update', targetPort: 'updated' },
      { id: 'e4', source: 'update', sourcePort: 'document', target: 'out', targetPort: 'document' },
    ],
  };

  it('become Selectors on the page and code pins, and the update makes every change', async () => {
    const evaluator = new GraphEvaluator(nodeRegistry);
    const before = await evaluator.evaluate(graph, { files });
    const pageDoc = before.results.page.outputs.document as typeof page;
    const request = matchRequest(pageDoc, before.results.original.outputs.document as typeof page, before.results.updated.outputs.document as typeof page)!;
    const [wells, taps, data] = request.changes;
    const { suggestions } = readMatchAnswer(request, pageDoc, {
      matches: [
        { change: wells.id, target: 'b2', reason: 'Same fact', confidence: 0.9 },
        { change: taps.id, target: 'c1', reason: 'The chart label', confidence: 0.8 },
        { change: data.id, target: 'b4', text: 'survey, 2024', reason: 'The source line', confidence: 0.7 },
      ],
    });
    const { graph: pinned, selectors } = addPins(graph, 'update', pageDoc, suggestionPlaces(suggestions));
    expect(selectors).toHaveLength(2);
    expect(pinned.nodes.find((n) => n.id === selectors[0])).toMatchObject({ type: 'selector', name: 'Replace: Mine pumps waste brine down 38…', config: { mode: 'manual' } });
    expect(pinned.edges.filter((e) => e.targetPort === 'targets')).toHaveLength(2);
    const after = await evaluator.evaluate(pinned, { files });
    const r = after.results.update;
    expect(r.status).toBe('ok');
    expect(r.info).toMatchObject({ applied: 3, pins: 3 });
    const html = after.results.out.outputs.html as string;
    expect(html).toContain('<p>Mine pumps waste brine down 41 wells</p>');
    expect(html).toContain('<p>Source: Data: state survey 2025</p>');
    expect(html).toContain("'Tap water turns brackish'");
    expect((r.outputs.report as { reason?: string }[]).map((c) => c.reason)).toEqual(['Suggested by Claude: Same fact', 'Suggested by Claude: The chart label', 'Suggested by Claude: The source line']);

    // Picking again replaces the pin and its Selector; removing one takes its Selector out.
    const again = addPins(pinned, 'update', pageDoc, [{ original: { text: wells.old, slide: 1 }, target: { kind: 'range', ...range('Brine'), text: 'Brine' }, via: 'hand' }]);
    expect(again.graph.nodes.filter((n) => n.type === 'selector')).toHaveLength(2);
    const pins = (again.graph.nodes.find((n) => n.id === 'update')!.config as { pins: { id: string; target: { kind: string } }[] }).pins;
    const code = pins.find((p) => p.target.kind === 'code')!;
    const removed = removePin(again.graph, 'update', pins.find((p) => p.target.kind === 'selector')!.id);
    expect(removed.nodes.filter((n) => n.type === 'selector')).toHaveLength(1);
    const left = removePin(removed, 'update', code.id);
    const last = (left.nodes.find((n) => n.id === 'update')!.config as { pins: { id: string }[] }).pins;
    expect(last).toHaveLength(1);
    expect(removePin(left, 'update', last[0].id).nodes.find((n) => n.id === 'update')!.config).toEqual({});
  });
});

describe('what is not asked', () => {
  it('leaves out text already found in the page’s scripts (a removal there only waits for Apply anyway)', () => {
    const o = deck([['Brine', 'Farmers sue the mine', 'Tap water turns salty']]);
    const u = deck([['Brine', 'Farmers sue the mine']]);
    const p = parseHtml(`<h1>Brine</h1><p>Farmers sue the mine</p><script>const LABELS = ['Tap water turns salty'];</script>`, { keepCode: true });
    expect(matchRequest(p, o, u)).toBeUndefined();
  });
});
