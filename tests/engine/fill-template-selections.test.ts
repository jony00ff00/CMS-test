import { describe, expect, it } from 'vitest';
import {
  connect, edgeError, fillTemplate, GraphEvaluator, nodeRegistry, parseHtml, runSelector, serialize, storeFile, type GraphEdge, type GraphNode,
} from '../../src/engine';

const TEMPLATE = `<header><p class="gs-kicker">Old kicker</p><h2>Old title</h2></header>
<div class="steps"><article class="step"><h3>A</h3><div class="card"><p>old a</p></div></article></div>
<footer><p>Old credit</p></footer>`;
const TEXT = `<p class="kicker">New kicker</p><p class="title">New title</p><h2>Step 1</h2><p>One</p><h2>Step 2</h2><p>Two</p><p class="credit">By the desk</p>`;
const html = (d: { tree: unknown }) => serialize(d as never);

describe('fillTemplate with connected selections', () => {
  it('uses one Selector’s matches as slots and another’s as content, and leaves no marks', async () => {
    const template = parseHtml(TEMPLATE);
    const content = parseHtml(TEXT);
    const selections = {
      title: runSelector(template, { mode: 'css', selector: 'header h2' }),
      newTitle: runSelector(content, { mode: 'css', selector: '.title' }),
      footer: runSelector(template, { mode: 'css', selector: 'footer p' }),
      credit: runSelector(content, { mode: 'regex', pattern: 'By the desk', flags: '' }),
    };
    const r = await fillTemplate(
      template,
      content,
      {
        rows: [
          { id: 'a', slot: '', slotInput: 'title', from: { mode: 'css', selector: '' }, fromInput: 'newTitle' },
          // A slot by CSS, content from a Selector; a slot from a Selector, content by CSS.
          { id: 'b', slot: '.gs-kicker', from: { mode: 'css', selector: '' }, fromInput: 'credit' },
          { id: 'c', slot: '', slotInput: 'footer', from: { mode: 'css', selector: '.kicker' } },
        ],
      },
      { selections },
    );
    const out = html(r.document);
    expect(out).toContain('<h2>New title</h2>');
    expect(out).toContain('<p class="gs-kicker">By the desk</p>');
    expect(out).toContain('<footer><p>New kicker</p></footer>');
    expect(out).not.toContain('cms-fill');
    expect(r.problems).toEqual([]);
    expect(r.report.map((x) => x.filled)).toEqual([1, 1, 1]);
  });

  it('marks selected text in the template as a slot and takes the span out again', async () => {
    const template = parseHtml('<p>Hello NAME, welcome.</p>');
    const r = await fillTemplate(
      template,
      parseHtml('<p>Ada</p>'),
      { rows: [{ id: 'a', slot: '', slotInput: 'name', from: { mode: 'all', scope: 'document' } }] },
      { selections: { name: runSelector(template, { mode: 'regex', pattern: 'NAME', flags: '' }) } },
    );
    expect(html(r.document)).toBe('<p>Hello Ada, welcome.</p>');
  });

  it('repeats a selected template element per selected item, each slot filled from its own item', async () => {
    const template = parseHtml(TEMPLATE);
    const content = parseHtml(TEXT);
    const r = await fillTemplate(
      template,
      content,
      {
        rows: [
          {
            id: 'steps',
            repeat: '',
            repeatInput: 'card',
            items: { mode: 'all', scope: 'document' },
            itemsInput: 'sections',
            rows: [
              { id: 't', slot: '', slotInput: 'cardTitle', from: { mode: 'css', selector: 'h2' } },
              // A content selection over the whole text: only its matches inside each item are used.
              { id: 'p', slot: '.card', from: { mode: 'css', selector: '' }, fromInput: 'paragraphs' },
            ],
          },
        ],
      },
      {
        selections: {
          card: runSelector(template, { mode: 'css', selector: 'article.step' }),
          cardTitle: runSelector(template, { mode: 'css', selector: 'article h3' }),
          sections: runSelector(content, { mode: 'heading', text: 'Step', includeHeading: true }),
          paragraphs: runSelector(content, { mode: 'regex', pattern: 'One|Two', flags: '', scope: 'block' }),
        },
      },
    );
    const out = html(r.document);
    expect(out.match(/<article/g)).toHaveLength(2);
    expect(out).toContain('<article class="step"><h3>Step 1</h3><div class="card"><p>One</p></div></article>');
    expect(out).toContain('<article class="step"><h3>Step 2</h3><div class="card"><p>Two</p></div></article>');
    expect(out).not.toContain('cms-fill');
    expect(r.problems).toEqual([]);
  });

  it('reports a selection that is not connected, or not of the template', async () => {
    const template = parseHtml(TEMPLATE);
    const r = await fillTemplate(
      template,
      parseHtml(TEXT),
      {
        rows: [
          { id: 'a', slot: '', slotInput: 'gone', from: { mode: 'all', scope: 'document' }, required: true },
          { id: 'b', slot: '', slotInput: 'other', from: { mode: 'all', scope: 'document' } },
          { id: 'c', slot: 'h2', from: { mode: 'css', selector: '' }, fromInput: 'missing' },
        ],
      },
      { selections: { other: runSelector(parseHtml('<h2>x</h2>'), { mode: 'css', selector: 'h2' }) }, nameOf: (id) => `Sel ${id}` },
    );
    expect(r.problems).toEqual(['Slot the selection from “Sel gone”: the selection from “Sel gone” is not connected to Selections']);
    expect(r.warnings).toEqual([
      'Slot the selection from “Sel other”: the selection from “Sel other” is of another document, not the template',
      'Slot “h2”: the selection from “Sel missing” is not connected to Selections',
    ]);
    expect(html(r.document)).toContain('Old title');
  });
});

describe('Fill template node with several Selectors', () => {
  const files = { tpl: storeFile('page.html', TEMPLATE, 'tpl'), text: storeFile('text.html', TEXT, 'text') };
  const node = (id: string, type: string, config?: unknown): GraphNode => ({ id, type, config: config ?? nodeRegistry[type].defaultConfig() });
  const edge = (source: string, sourcePort: string, target: string, targetPort: string): GraphEdge => ({ id: `${source}>${target}.${targetPort}`, source, sourcePort, target, targetPort });
  const graph = () => ({
    nodes: [
      node('tpl', 'documentSource', { fileId: 'tpl' }),
      node('text', 'documentSource', { fileId: 'text' }),
      node('slot', 'selector', { mode: 'css', selector: 'header h2' }),
      node('kicker', 'selector', { mode: 'css', selector: '.gs-kicker' }),
      node('title', 'selector', { mode: 'css', selector: '.title' }),
      node('fill', 'fillTemplate', {
        rows: [
          { id: 'a', slot: '', slotInput: 'slot', from: { mode: 'css', selector: '' }, fromInput: 'title' },
          { id: 'b', slot: '', slotInput: 'kicker', from: { mode: 'css', selector: '.kicker' } },
        ],
      }),
    ],
    edges: [
      edge('tpl', 'document', 'slot', 'document'),
      edge('tpl', 'document', 'kicker', 'document'),
      edge('text', 'document', 'title', 'document'),
      edge('tpl', 'document', 'fill', 'template'),
      edge('text', 'document', 'fill', 'content'),
      edge('slot', 'selection', 'fill', 'selections'),
      edge('kicker', 'selection', 'fill', 'selections'),
      edge('title', 'selection', 'fill', 'selections'),
    ],
  });

  it('takes several Selectors into Selections and lets rows name them', async () => {
    const g = graph();
    const r = (await new GraphEvaluator(nodeRegistry).evaluate(g, { files })).results;
    expect(r.fill.status).toBe('ok');
    const out = html(r.fill.outputs.document as never);
    expect(out).toContain('<h2>New title</h2>');
    expect(out).toContain('<p class="gs-kicker">New kicker</p>');
    expect(r.fill.info).toMatchObject({ selections: 3, filled: 2 });
    expect(r.fill.warnings).toEqual([]);
  });

  it('accepts only selections at Selections, several of them, and runs without Content when no row needs it', async () => {
    const g = graph();
    expect(edgeError(g, edge('tpl', 'document', 'fill', 'selections'), nodeRegistry)).toMatch(/Cannot connect a document output/);
    expect(edgeError(g, { ...edge('title', 'selection', 'fill', 'selections'), id: undefined }, nodeRegistry)).toBeTruthy(); // the same connection twice
    const withAnother = connect({ ...g, nodes: [...g.nodes, node('more', 'selector', { mode: 'css', selector: 'p' })] }, edge('more', 'selection', 'fill', 'selections'), nodeRegistry);
    expect('graph' in withAnother && withAnother.graph.edges.filter((e) => e.targetPort === 'selections')).toHaveLength(4);

    const noContent = { ...g, edges: g.edges.filter((e) => e.targetPort !== 'content') };
    let r = (await new GraphEvaluator(nodeRegistry).evaluate(noContent, { files })).results;
    expect(r.fill.status).toBe('waiting'); // row b reads the Content by CSS
    const fill = noContent.nodes.find((n) => n.id === 'fill')!;
    (fill.config as { rows: unknown[] }).rows.pop();
    r = (await new GraphEvaluator(nodeRegistry).evaluate(noContent, { files })).results;
    expect(r.fill.status).toBe('ok');
    expect(html(r.fill.outputs.document as never)).toContain('<h2>New title</h2>');
    expect(r.fill.warnings).toEqual(['No row uses the selection from “kicker”']);
  });

  it('re-runs when a row is pointed at another Selector with the same settings', async () => {
    const g = graph();
    g.nodes.push(node('title2', 'selector', { mode: 'css', selector: '.kicker' }));
    g.edges.push(edge('text', 'document', 'title2', 'document'), edge('title2', 'selection', 'fill', 'selections'));
    const ev = new GraphEvaluator(nodeRegistry);
    await ev.evaluate(g, { files });
    // Swap the two content Selectors' connections: same values, other ids.
    const swapped = { ...g, edges: g.edges.map((e) => (e.source === 'title' && e.target === 'fill' ? { ...e, source: 'title2' } : e.source === 'title2' && e.target === 'fill' ? { ...e, source: 'title' } : e)) };
    const r = (await ev.evaluate(swapped, { files })).results;
    expect(html(r.fill.outputs.document as never)).toContain('<h2>New title</h2>');
  });
});
