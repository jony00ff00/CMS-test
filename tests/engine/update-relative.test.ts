import { describe, expect, it } from 'vitest';
import { GraphEvaluator, nodeRegistry, parseHtml, serialize, storeFile, updateFromVersion, type GraphEdge, type GraphNode } from '../../src/engine';

/** A deck as the .pptx importer makes it: one section per slide, a title, then paragraphs (or raw HTML). */
const deck = (slides: string[][]) =>
  parseHtml(
    slides
      .map((s, i) => `<section class="slide" data-slide="${i + 1}"><h2>${s[0]}</h2>${s.slice(1).map((p) => (p.startsWith('<') ? p : `<p>${p}</p>`)).join('')}</section>`)
      .join(''),
  );
const table = (rows: string[][]) => `<table>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>`;
const offsets = (page: ReturnType<typeof parseHtml>, text: string) => {
  const raw = serialize(page);
  expect(raw).toContain(text);
  return text;
};

describe('where text sits: between found neighbours (R1)', () => {
  const original = deck([['Garden club', 'We meet every Tuesday.', 'Bring your own gloves and a trowel.', 'Tea is served at four.']]);

  it('guesses the one block between two found neighbours, lists it, and replaces it when applied', () => {
    // The page rewrote the middle line by hand.
    const page = parseHtml('<h1>Garden club</h1><p>We meet every Tuesday.</p><p>Gloves and trowels: bring your own!</p><p>Tea is served at four.</p>');
    const updated = deck([['Garden club', 'We meet every Tuesday.', 'Bring your own gloves, a trowel and a hat.', 'Tea is served at four.']]);
    const r = updateFromVersion(page, original, updated);
    expect(r.changes[0]).toMatchObject({
      status: 'low-confidence',
      how: 'position',
      confidence: 0.6,
      reason: 'Between “We meet every Tuesday.” and “Tea is served at four.”',
      message: 'Probably here: between “We meet every Tuesday.” and “Tea is served at four.” (60% sure): not changed',
    });
    // A guess is not recognised text.
    expect(r.found).toBe(3);
    const applied = updateFromVersion(page, original, updated, { decisions: { [r.changes[0].key]: { action: 'apply' } } });
    expect(applied.changes[0]).toMatchObject({ status: 'applied', message: 'Replaced with the new version (between “We meet every Tuesday.” and “Tea is served at four.”)' });
    expect(serialize(applied.document)).toBe('<h1>Garden club</h1><p>We meet every Tuesday.</p><p>Bring your own gloves, a trowel and a hat.</p><p>Tea is served at four.</p>');
  });

  it('with several blocks between, takes the most alike one, less surely', () => {
    const page = parseHtml('<p>We meet every Tuesday.</p><p>Photos from last year.</p><p>Gloves, trowels: yours to bring</p><p>Tea is served at four.</p>');
    const updated = deck([['Garden club', 'We meet every Tuesday.', 'Bring your own gloves.', 'Tea is served at four.']]);
    const r = updateFromVersion(page, original, updated, { minConfidence: 0.5 });
    expect(r.changes[0]).toMatchObject({ status: 'applied', how: 'position', confidence: 0.5 });
    expect(serialize(r.document)).toContain('<p>Photos from last year.</p><p>Bring your own gloves.</p>');
  });

  it('does not guess without both neighbours, or when the counts do not fit and nothing is alike', () => {
    const page = parseHtml('<p>We meet every Tuesday.</p><p>Photos.</p><p>Maps.</p><p>Tea is served at four.</p>');
    const updated = deck([['Garden club', 'We meet every Tuesday.', 'Bring your own gloves.', 'Tea is served at four.']]);
    expect(updateFromVersion(page, original, updated).changes[0].status).toBe('not-found');
  });
});

describe('where text sits: the same row and column of a table (R2)', () => {
  it('finds a cell by its row and column headings, even when the page writes it differently', () => {
    const rows = (tap: string) => [['', 'Salt (mg/L)', 'Year'], ['Legal limit', '1000', '2020'], ['Dunlow tap', tap, '2023']];
    const original = deck([['Salt in the water', table(rows('2900'))]]);
    const updated = deck([['Salt in the water', table(rows('3100'))]]);
    // The page formats numbers its own way and adds a column.
    const page = parseHtml(
      `<h2>Salt in the water</h2>${table([['', 'Salt (mg/L)', 'Year', 'Note'], ['Legal limit', '1,000', '2020', ''], ['Dunlow tap', '2,900', '2023', 'Tested in May']])}`,
    );
    const r = updateFromVersion(page, original, updated);
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0]).toMatchObject({ status: 'applied', how: 'table', confidence: 0.85, reason: 'In the same row and column of a table (“Dunlow tap” × “Salt (mg/L)”)' });
    const html = serialize(r.document);
    expect(html).toContain('<td>Dunlow tap</td><td>3100</td><td>2023</td><td>Tested in May</td>');
    expect(html).toContain('<td>1,000</td>');
  });
});

describe('places picked for pieces of the original (pins)', () => {
  const original = deck([['Brine', 'Mine pumps waste brine down 38 wells', 'Tap water turns salty']]);
  const updated = deck([['Brine', 'Mine pumps waste brine down 38 wells', 'Tap water turns brackish']]);

  it('replaces the picked text with the new version, whatever the page says there', () => {
    const page = parseHtml('<h1>Brine</h1><p>Mine pumps waste brine down 38 wells</p><p>Our <b>taps</b> now run salty</p>');
    const raw = serialize(page);
    expect(raw).toContain('Our');
    const text = 'Brine\nMine pumps waste brine down 38 wells\nOur taps now run salty';
    const start = text.indexOf('Our');
    const r = updateFromVersion(page, original, updated, {
      pins: [{ original: { text: 'Tap water turns salty', slide: 1 }, target: { kind: 'range', start, end: start + 'Our taps now run salty'.length } }],
    });
    expect(r.changes[0]).toMatchObject({ status: 'applied', how: 'picked', reason: 'Picked by hand', message: 'Replaced the text picked (picked by hand) with the new version' });
    expect(serialize(r.document)).toContain('<p>Tap water turns brackish</p>');
  });

  it('changes only the words when the picked text is still the original’s, and wins over where the text was found', () => {
    // The same line twice: the second is the one meant.
    const page = parseHtml('<p>Mine pumps waste brine down 38 wells</p><p>Tap water turns salty</p><aside><p>Tap water turns salty</p></aside>');
    const text = 'Mine pumps waste brine down 38 wells\nTap water turns salty\nTap water turns salty';
    const start = text.lastIndexOf('Tap');
    const r = updateFromVersion(page, original, updated, { pins: [{ original: { text: 'Tap water turns salty' }, target: { kind: 'range', start, end: start + 21 } }] });
    expect(r.changes[0]).toMatchObject({ status: 'applied', how: 'picked', message: 'Changed (picked by hand)' });
    expect(serialize(r.document)).toBe('<p>Mine pumps waste brine down 38 wells</p><p>Tap water turns salty</p><aside><p>Tap water turns brackish</p></aside>');
  });

  it('picks a string in the page’s code', () => {
    const page = parseHtml(`<p>Mine pumps waste brine down 38 wells</p><script>const STEPS = ['Taps run salty', 'Taps run salty again'];</script>`, { keepCode: true });
    const r = updateFromVersion(page, original, updated, {
      pins: [{ original: { text: 'Tap water turns salty' }, target: { kind: 'code', text: 'Taps run salty again' }, label: 'Suggested by Claude: the step list' }],
    });
    expect(r.changes[0]).toMatchObject({ status: 'applied', inCode: true, how: 'picked', reason: 'Suggested by Claude: the step list' });
    expect(serialize(r.document, { fullDocument: false })).toContain(`['Taps run salty', 'Tap water turns brackish']`);
  });

  it('warns about a pin for text the original does not have', () => {
    const page = parseHtml('<p>Mine pumps waste brine down 38 wells</p>');
    const r = updateFromVersion(page, original, updated, { pins: [{ original: { text: 'Something else' }, target: { kind: 'range', start: 0, end: 4 } }] });
    expect(r.warnings).toContain('“Something else” (picked by hand) is not in the original version');
  });
});

describe('the node’s Picked text input', () => {
  const files = {
    page: storeFile('page.html', '<h1>Brine</h1><p>Mine pumps waste brine down 38 wells</p><p id="taps">Our taps now run salty</p>', 'page'),
    original: storeFile('march.html', serialize(deck([['Brine', 'Mine pumps waste brine down 38 wells', 'Tap water turns salty']])), 'original'),
    updated: storeFile('april.html', serialize(deck([['Brine', 'Mine pumps waste brine down 38 wells', 'Tap water turns brackish']])), 'updated'),
  };
  const node = (id: string, type: string, config?: unknown): GraphNode => ({ id, type, config: config ?? nodeRegistry[type].defaultConfig() });
  const edge = (source: string, target: string, targetPort: string, sourcePort = 'document'): GraphEdge => ({ id: `${source}>${target}.${targetPort}`, source, sourcePort, target, targetPort });
  const graph = (selector: string, pins: unknown[]) => ({
    nodes: [
      node('page', 'documentSource', { fileId: 'page' }),
      node('original', 'documentSource', { fileId: 'original' }),
      node('updated', 'documentSource', { fileId: 'updated' }),
      node('pick', 'selector', { mode: 'css', selector }),
      node('update', 'update', { pins }),
    ],
    edges: [
      edge('page', 'update', 'page'),
      edge('original', 'update', 'original'),
      edge('updated', 'update', 'updated'),
      edge('page', 'pick', 'document'),
      edge('pick', 'update', 'targets', 'selection'),
    ],
  });
  const pin = { id: 'pin-1', original: { text: 'Tap water turns salty', slide: 1 }, target: { kind: 'selector', nodeId: 'pick' }, via: 'claude', reason: 'The last line of the page says the same' };

  it('makes the change at what the connected Selector picks', async () => {
    const r = (await new GraphEvaluator(nodeRegistry).evaluate(graph('#taps', [pin]), { files })).results.update;
    expect(r.status).toBe('ok');
    expect(r.info).toMatchObject({ applied: 1, pins: 1 });
    const report = r.outputs.report as { status: string; reason?: string }[];
    expect(report[0]).toMatchObject({ status: 'applied', reason: 'Suggested by Claude: The last line of the page says the same' });
    expect(serialize(r.outputs.document as never)).toContain('<p id="taps">Tap water turns brackish</p>');
  });

  it('is a problem when the picked text is gone', async () => {
    const r = (await new GraphEvaluator(nodeRegistry).evaluate(graph('#nothing', [pin]), { files })).results.update;
    expect(r.problems).toContain('The text picked for “Tap water turns salty” is gone from the page: pick it again');
  });

  it('warns when the Selector is not connected', async () => {
    const g = graph('#taps', [{ ...pin, target: { kind: 'selector', nodeId: 'other' } }]);
    const r = (await new GraphEvaluator(nodeRegistry).evaluate(g, { files })).results.update;
    expect(r.warnings).toContain('The Selector that picks the text for “Tap water turns salty” is not connected at Picked text');
  });
});

void offsets;
