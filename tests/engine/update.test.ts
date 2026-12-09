import { describe, expect, it } from 'vitest';
import {
  diffVersions, documentUnits, GraphEvaluator, importPptx, locateUnits, nodeRegistry, normalizeText, normalizedOffset, pageText, parseHtml,
  insertionPointAt, serialize, storeFile, updateFromVersion, wordDiff, type CmsDocument, type GraphEdge, type GraphNode,
} from '../../src/engine';
import { fixture } from './helpers';

/** A deck as the .pptx importer makes it: one section per slide, a title, bullets. */
const deck = (slides: (string | string[])[][]) =>
  parseHtml(
    slides
      .map((s, i) => `<section class="slide" data-slide="${i + 1}"><h2>${s[0]}</h2><ul>${s.slice(1).map((b) => `<li>${b}</li>`).join('')}</ul></section>`)
      .join(''),
  );
const body = (doc: CmsDocument) => serialize(doc);
const apply = (diff: string, a: string, ops = wordDiff(a, diff)) => {
  let out = a;
  for (const op of [...ops].reverse()) out = out.slice(0, op.start) + op.text + out.slice(op.end);
  return out;
};

describe('normalising text', () => {
  it('ignores case, quotes, dashes, spacing and bullets, and maps offsets back', () => {
    const n = normalizeText('  • “Hello”  — World’s ');
    expect(n.text).toBe('"hello" - world\'s');
    expect(n.map).toHaveLength(n.text.length + 1);
    expect(n.map[1]).toBe(5); // h
    expect(normalizedOffset(n, 5)).toBe(1);
    expect(normalizeText('Go… now').text).toBe('go... now');
  });

  it('word diff changes only the words that changed', () => {
    expect(wordDiff('Revenue grew 12% in Q3', 'Revenue grew 15% in Q4')).toEqual([
      { start: 13, end: 15, text: '15' },
      { start: 20, end: 22, text: 'Q4' },
    ]);
    // Words separated by a space only are one change.
    expect(wordDiff('a big red ball', 'a small blue ball')).toEqual([{ start: 2, end: 9, text: 'small blue' }]);
    // Insertions in the middle and at the end.
    expect(apply('grew quickly 12%', 'grew 12%')).toBe('grew quickly 12%');
    expect(wordDiff('Revenue grew', 'Revenue grew fast')).toEqual([{ start: 12, end: 12, text: ' fast' }]);
    expect(apply('Revenue', 'Revenue grew fast')).toBe('Revenue');
    // A number's parts are one change.
    expect(wordDiff('€2,400', '€3,600')).toEqual([{ start: 1, end: 6, text: '3,600' }]);
    // Quote styles and spacing are not changes.
    expect(wordDiff('It’s  fine', "It's fine")).toEqual([]);
    expect(apply('one three', 'one two three')).toBe('one three');
  });
});

describe('units and differences', () => {
  it('splits a deck into units by slide, with titles and table cells', async () => {
    const doc = await importPptx(new Uint8Array(fixture('update-original.pptx')));
    const u = documentUnits(doc);
    expect(u.hasSlides).toBe(true);
    expect(u.groups.map((g) => g.slide?.title)).toEqual(['Garden club plan', 'This year’s goals', 'Budget', 'Volunteer days', 'Last year', 'Contact']);
    expect(u.groups[0].units.map((x) => [x.text, x.part])).toEqual([['Garden club plan', 'title'], ['Spring meeting, March 2026', 'body']]);
    expect(u.groups[2].units.filter((x) => x.part === 'table').map((x) => x.text)).toEqual(['Item', 'Cost', 'Trees', '€2,400', 'Tools', '€800', 'Seeds', '€300']);
  });

  it('leaves speaker notes out unless asked', () => {
    const doc = parseHtml('<section class="slide" data-slide="1"><h2>T</h2><p>Body</p><aside class="speaker-notes"><p>Say hi</p></aside></section>');
    expect(documentUnits(doc).units.map((u) => u.text)).toEqual(['T', 'Body']);
    expect(documentUnits(doc, { includeNotes: true }).units.map((u) => [u.text, u.part])).toEqual([['T', 'title'], ['Body', 'body'], ['Say hi', 'notes']]);
  });

  it('finds changed, removed and added units, slide by slide', () => {
    const a = deck([['Plan', 'One', 'Two apples a day', 'Three'], ['Gone', 'Bye now'], ['End', 'Thanks']]);
    const b = deck([['Plan', 'One', 'Two pears a day', 'Four and more'], ['End', 'Thanks'], ['New', 'Hello']]);
    const d = diffVersions(documentUnits(a), documentUnits(b));
    expect(d.changes.map((c) => [c.kind, c.kind === 'added' ? c.new.text : c.old.text])).toEqual([
      ['changed', 'Two apples a day'],
      ['removed', 'Three'],
      ['added', 'Four and more'],
      ['removed', 'Gone'],
      ['removed', 'Bye now'],
      ['added', 'New'],
      ['added', 'Hello'],
    ]);
    expect(d.changes.filter((c) => c.kind === 'removed' && c.slideRemoved).length).toBe(2);
    expect(d.changes.filter((c) => c.kind === 'added' && c.slideAdded).length).toBe(2);
    expect(d.unchanged).toBe(4);
    const added = d.changes[2];
    expect(added.kind === 'added' && [added.after?.text, added.before?.text]).toEqual(['Three', undefined]);
    // Keys are stable: the same change gives the same key.
    expect(diffVersions(documentUnits(a), documentUnits(b)).changes.map((c) => c.key)).toEqual(d.changes.map((c) => c.key));
  });

  it('pairs slides that moved, with a warning, and compares them', () => {
    const a = deck([['Alpha', 'a1'], ['Beta', 'b1'], ['Gamma', 'g1']]);
    const b = deck([['Gamma', 'g2 changed'], ['Alpha', 'a1'], ['Beta', 'b1']]);
    const d = diffVersions(documentUnits(a), documentUnits(b));
    expect(d.warnings).toEqual(['Slide 1 “Gamma” moved (it was slide 3): the page keeps its own order']);
    expect(d.changes.map((c) => c.kind)).toEqual(['removed', 'added']); // "g1" → "g2 changed" are too different to pair
    expect(d.slides.filter((s) => s.moved)).toHaveLength(1);
  });

  it('compares documents without slides as one run of text', () => {
    const a = parseHtml('<h1>Notes</h1><p>Water once a week.</p><p>Feed in spring.</p>');
    const b = parseHtml('<h1>Notes</h1><p>Water twice a week.</p><p>Feed in spring.</p><p>Prune in autumn.</p>');
    const d = diffVersions(documentUnits(a), documentUnits(b));
    expect(d.changes.map((c) => c.kind)).toEqual(['changed', 'added']);
  });
});

describe('locating units in a page', () => {
  const units = (doc: CmsDocument) => documentUnits(doc).units;

  it('keeps the order: a common text is taken where it fits', () => {
    const original = parseHtml('<h2>Morning</h2><p>Yes</p><h2>Evening</h2><p>Yes</p>');
    const page = parseHtml('<div><b>Morning</b> <i>Yes</i></div><div><b>Evening</b> <i>Yes</i></div>');
    const text = pageText(documentUnits(page).ix.text.text);
    const locs = locateUnits(text, units(original));
    expect(locs.map((l) => l && text.raw.slice(l.start, l.end))).toEqual(['Morning', 'Yes', 'Evening', 'Yes']);
    expect(locs[1]!.start).toBeLessThan(locs[2]!.start);
    expect(locs[3]!.start).toBeGreaterThan(locs[2]!.start);
  });

  it('finds reworded text roughly, text out of order as moved, and reports what is missing', () => {
    const original = parseHtml('<p>First Saturday of every month</p><p>Meet at the north gate at nine</p><p>Bring gloves and water</p><p>Totally absent sentence here</p>');
    const page = parseHtml('<p>Bring gloves and water</p><p>First Saturday of every month</p><p>We meet by the north gate at nine</p>');
    const text = pageText(documentUnits(page).ix.text.text);
    const locs = locateUnits(text, units(original));
    expect(locs.map((l) => l?.how)).toEqual(['exact', 'fuzzy', 'moved', undefined]);
    expect(locs[1]!.confidence).toBeGreaterThan(0.8);
    expect(text.raw.slice(locs[1]!.start, locs[1]!.end)).toContain('meet by the north gate at nine');
  });
});

describe('updating a page from a new version', () => {
  it('changes only the changed words, keeping the page’s markup', () => {
    const original = deck([['Results', 'Revenue grew 12% in Q3', 'Costs stayed flat']]);
    const updated = deck([['Results', 'Revenue grew 15% in Q3', 'Costs stayed flat']]);
    const page = parseHtml('<h1 class="big">Results</h1><p>Revenue grew <strong>12%</strong> in Q3 — a record.</p><p class="x">Costs stayed flat</p>');
    const r = updateFromVersion(page, original, updated);
    expect(body(r.document)).toBe('<h1 class="big">Results</h1><p>Revenue grew <strong>15%</strong> in Q3 — a record.</p><p class="x">Costs stayed flat</p>');
    expect(r.changes).toMatchObject([{ kind: 'changed', status: 'applied', how: 'exact', confidence: 1, slide: { number: 1, title: 'Results' } }]);
    expect(r.problems).toEqual([]);
    expect(body(page)).toContain('12%'); // the input is unchanged
  });

  it('adds words at the end and removes blocks or text', () => {
    const original = parseHtml('<p>Revenue grew</p><ul><li>Keep me</li><li>Drop me</li></ul><p>Lead. Drop this too. Tail.</p>');
    const updated = parseHtml('<p>Revenue grew fast</p><ul><li>Keep me</li></ul><p>Lead.</p><p>Tail.</p>');
    const page = parseHtml('<p><em>Revenue grew</em></p><ol><li><span>Drop me</span></li><li>Keep me</li></ol><p>Lead. Drop this too. Tail.</p>');
    const r = updateFromVersion(page, original, updated);
    expect(r.changes.map((c) => [c.kind, c.status])).toEqual([
      ['changed', 'applied'],
      ['removed', 'applied'],
      ['removed', 'applied'],
      ['added', 'applied'],
      ['added', 'applied'],
    ]);
    // The new paragraphs take the place of the one that went, as copies of its element.
    expect(body(r.document)).toBe('<p><em>Revenue grew fast</em></p><ol><li>Keep me</li></ol><p>Lead.</p><p>Tail.</p>');
    expect(r.changes[3].message).toBe('Added (a copy of the page’s p in place of “Lead. Drop this too. Tail.”)');
  });

  it('removes text inside a block that holds more, with its space', () => {
    const original = parseHtml('<p>Alpha</p><p>Beta gamma</p>');
    const updated = parseHtml('<p>Alpha</p>');
    const page = parseHtml('<p>Alpha · Beta gamma and more</p>');
    expect(body(updateFromVersion(page, original, updated).document)).toBe('<p>Alpha · and more</p>');
  });

  it('works on the PowerPoint fixtures: changes, removals, a reworded line and new slides', async () => {
    const original = await importPptx(new Uint8Array(fixture('update-original.pptx')));
    const updated = await importPptx(new Uint8Array(fixture('update-updated.pptx')));
    const page = parseHtml(fixture('update-page.html').toString(), { keepCode: true });
    const r = updateFromVersion(page, original, updated);
    const out = body(r.document);
    expect(out).toContain('<p class="subtitle">Spring meeting, April 2026</p>');
    expect(out).toContain('<li>Plant <strong>60</strong> new trees along the river</li>');
    expect(out).not.toContain('seed library');
    expect(out).toContain('<td>€3,600</td>');
    expect(out).toContain('<td>€350</td>');
    expect(out).toContain('<td>€800</td>');
    expect(out).toContain('<p>Second Saturday of every month</p>');
    // Reworded in the page where the deck changed: left alone, as a problem.
    expect(out).toContain('<p>We meet at the north gate at 9 am</p>');
    // The removed slide's section goes as a whole.
    expect(out).not.toContain('last-year');
    // A new bullet: a copy of its neighbour's <li> (without the <strong> of the old text).
    expect(out).toContain('<li>Double the number of volunteers</li><li>Start a compost project</li></ol>');
    // A new slide: a copy of the slide before it (its section, without its id), filled in order, extra paragraphs gone.
    expect(out).toContain('</section><section><h2>Workshops</h2><p>Pruning, 12 April</p><p>Composting, 3 May</p></section><footer>');
    // The page's own parts stay.
    expect(out).toContain('<p class="intro">Everything we agreed at the spring meeting, in one page.</p>');
    expect(out).toContain("document.getElementById('year')");
    expect(out).toContain('<h1>Garden club <em>plan</em></h1>');
    expect(r.problems).toEqual(['Slide 4 “Volunteer days”: “Meet at the north gate at 9:00” changed, but the page’s wording differs there']);
    expect(r.changes.filter((c) => c.kind === 'added').map((c) => c.message)).toEqual([
      'Added (a copy of the page’s li in place of “Open the seed library in May”)',
      'Added with its slide (a copy of slide 4’s section)',
      'Added with its slide (a copy of slide 4’s section)',
      'Added with its slide (a copy of slide 4’s section)',
    ]);
    // Where the new text is in the result, for the "Changes" view.
    expect(r.changed.document).toBe(r.document);
    expect(r.changed.matches.map((m) => m.text)).toEqual([
      'Spring meeting, April 2026', 'Plant 60 new trees along the river', 'Start a compost project', '€3,600', '€350',
      'Second Saturday of every month', 'Workshops', 'Pruning, 12 April', 'Composting, 3 May',
    ]);
    expect(r.changes.find((c) => c.status === 'conflict')?.message).toBe('The page says it differently (“We meet at the north gate at 9 am”): not changed');
    expect(r.found).toBeGreaterThanOrEqual(r.units - 1);
    expect(r.warnings).toEqual([]);
    // The recognised parts, for the preview: offsets in the page's own text.
    const ix = documentUnits(page).ix;
    expect(r.recognised.document).toBe(page);
    expect(r.recognised.matches.map((m) => ix.text.text.slice(m.match.start, (m.match as { end: number }).end)).slice(0, 3)).toEqual([
      'Garden club plan',
      'Spring meeting, March 2026',
      'This year’s goals',
    ]);
  });

  it('adds new bullets next to one of the same kind, in order, and leaves them out when nothing fits', () => {
    const original = deck([['Plan', 'Alpha item', 'Beta item']]);
    const updated = deck([['Plan', 'Alpha item', 'New one', 'New two', 'Beta item', 'New last']]);
    const page = parseHtml('<h1>Plan</h1><div class="row"><span class="tick">✓</span> <b>Alpha</b> item</div><div class="row">Beta item</div>');
    const r = updateFromVersion(page, original, updated);
    expect(body(r.document)).toBe(
      '<h1>Plan</h1><div class="row"><span class="tick">✓</span> <b>Alpha</b> item</div>' +
        '<div class="row"><span class="tick">✓</span> <b>New one</b></div><div class="row"><span class="tick">✓</span> <b>New two</b></div>' +
        '<div class="row">Beta item</div><div class="row">New last</div>',
    );
    // A new title-like piece with no other heading on the slide to copy: listed, not guessed.
    const noTwin = updateFromVersion(parseHtml('<p>Plan</p><p>Alpha item</p>'), deck([['Plan', 'Alpha item']]), parseHtml('<section class="slide" data-slide="1"><h2>Plan</h2><h3>Sub</h3><ul><li>Alpha item</li></ul></section>'));
    expect(noTwin.changes).toMatchObject([{ kind: 'added', status: 'not-placed', message: 'New text: no piece of the same kind was found next to it in the page' }]);
  });

  it('adds new text where it was picked, as a copy of the block there', () => {
    const original = deck([['T', 'One']]);
    const updated = deck([['T', 'One'], ['Other', 'Fresh']]);
    const page = parseHtml('<article><p class="lead">One</p><aside><p>Page-only box</p></aside></article>');
    let r = updateFromVersion(page, original, updated);
    // No slide in the page to copy for the new one.
    expect(r.changes.map((c) => c.status)).toEqual(['not-placed', 'not-placed']);
    const point = insertionPointAt(page, page ? documentUnits(page).ix.text.text.indexOf('Page-only') : 0, 'before')!;
    const decisions = Object.fromEntries(r.changes.map((c) => [c.key, { action: 'place' as const, point }]));
    r = updateFromVersion(page, original, updated, { decisions });
    expect(body(r.document)).toBe('<article><p class="lead">One</p><aside><p>Other</p><p>Fresh</p><p>Page-only box</p></aside></article>');
    expect(r.changes.map((c) => c.message)).toEqual(['Added where you picked (before a p)', 'Added where you picked (before a p)']);
    expect(r.problems).toEqual([]);
  });

  it('follows decisions and options: skip, apply anyway, report removals, minimum confidence', () => {
    const original = deck([['T', 'Meet at the north gate at nine', 'Old line to drop']]);
    const updated = deck([['T', 'Meet at the south gate at nine']]);
    const page = parseHtml('<p>T</p><p>Let us meet by the north gate at nine</p><p>Old line to drop</p>');
    let r = updateFromVersion(page, original, updated, { minConfidence: 0.95 });
    const changed = r.changes.find((c) => c.kind === 'changed')!;
    expect(changed.status).toBe('low-confidence');
    expect(r.problems[0]).toMatch(/found only roughly \(\d+% sure\)/);
    r = updateFromVersion(page, original, updated, { minConfidence: 0.95, decisions: { [changed.key]: { action: 'apply' } } });
    expect(body(r.document)).toContain('Let us meet by the south gate at nine');
    r = updateFromVersion(page, original, updated, { removed: 'report', decisions: { [changed.key]: { action: 'skip' } } });
    expect(r.changes.map((c) => c.status)).toEqual(['skipped', 'skipped']);
    expect(body(r.document)).toBe(body(page));
    expect(r.problems).toEqual([]);
  });

  it('warns when the page has little of the original’s text', () => {
    const original = deck([['A', 'one thing', 'two things', 'three things', 'four things']]);
    const updated = deck([['A', 'one thing', 'two things', 'three things', 'five things']]);
    const r = updateFromVersion(parseHtml('<p>Something else entirely</p>'), original, updated);
    expect(r.warnings[0]).toMatch(/^Only 0 of the original’s 5 pieces of text were found in the page/);
  });

  it('is quick enough on a long page', () => {
    const slides = Array.from({ length: 60 }, (_, i) => [`Slide title ${i}`, `First point about topic ${i} and more words`, `Second point ${i}: details follow here`, `Third point ${i}`]);
    const original = deck(slides);
    const updated = deck(slides.map((s, i) => (i % 5 ? s : [s[0], s[1].replace('more', 'many more'), s[2], s[3]])));
    const page = parseHtml(slides.map((s) => `<article><h3>${s[0]}</h3>${s.slice(1).map((p) => `<p>Intro. ${p}</p>`).join('')}<p>Page-only note.</p></article>`).join(''));
    const t = performance.now();
    const r = updateFromVersion(page, original, updated);
    expect(performance.now() - t).toBeLessThan(1500);
    expect(r.changes.filter((c) => c.status === 'applied')).toHaveLength(12);
  });
});

describe('Update from new version node', () => {
  const files = {
    page: storeFile('update-page.html', fixture('update-page.html').toString(), 'page'),
    original: storeFile('update-original.pptx', new Uint8Array(fixture('update-original.pptx')), 'original'),
    updated: storeFile('update-updated.pptx', new Uint8Array(fixture('update-updated.pptx')), 'updated'),
  };
  const node = (id: string, type: string, config?: unknown): GraphNode => ({ id, type, config: config ?? nodeRegistry[type].defaultConfig() });
  const edge = (source: string, target: string, targetPort: string): GraphEdge => ({ id: `${source}>${target}.${targetPort}`, source, sourcePort: 'document', target, targetPort });

  it('updates the page in a graph, with problems on the Output, and reruns only what changed', async () => {
    const graph = {
      nodes: [
        node('page', 'documentSource', { fileId: 'page', html: { keepCode: true } }),
        node('original', 'documentSource', { fileId: 'original' }),
        node('updated', 'documentSource', { fileId: 'updated' }),
        node('update', 'update'),
        node('out', 'output'),
      ],
      edges: [edge('page', 'update', 'page'), edge('original', 'update', 'original'), edge('updated', 'update', 'updated'), edge('update', 'out', 'document')],
    };
    const evaluator = new GraphEvaluator(nodeRegistry);
    const first = await evaluator.evaluate(graph, { files });
    const r = first.results;
    expect(r.update.status).toBe('ok');
    expect(r.update.info).toMatchObject({ changes: 14, applied: 13, units: 24 });
    expect(r.update.problems).toHaveLength(1);
    expect(r.out.upstreamProblems?.map((p) => p.nodeId)).toEqual(['update']);
    expect(r.out.outputs.html as string).toContain('Spring meeting, April 2026');
    expect(r.out.outputs.html as string).toContain("document.getElementById('year')");
    // A decision reruns the node, not the sources.
    const key = (r.update.outputs.report as { key: string; status: string }[]).find((c) => c.status === 'conflict')!.key;
    graph.nodes[3] = node('update', 'update', { decisions: { [key]: { action: 'skip' } } });
    const second = await evaluator.evaluate(graph, { files });
    expect(second.ran.sort()).toEqual(['out', 'update']);
    expect(second.results.update.problems).toBeUndefined();
  });

  const sel = (id: string, config: unknown): GraphNode => node(id, 'selector', config);
  const fromSelection = (source: string, target: string, targetPort: string): GraphEdge => ({ id: `${source}>${target}.${targetPort}`, source, sourcePort: 'selection', target, targetPort });
  const base = () => [
    node('page', 'documentSource', { fileId: 'page', html: { keepCode: true } }),
    node('original', 'documentSource', { fileId: 'original' }),
    node('updated', 'documentSource', { fileId: 'updated' }),
    node('update', 'update'),
    node('out', 'output'),
  ];

  it('takes a Selector at Page: only the selected parts of the page change, the rest is left as it is', async () => {
    const graph = {
      nodes: [...base(), sel('part', { mode: 'css', selector: '#goals' })],
      edges: [
        edge('page', 'part', 'document'), fromSelection('part', 'update', 'page'),
        edge('original', 'update', 'original'), edge('updated', 'update', 'updated'), edge('update', 'out', 'document'),
      ],
    };
    const { results: r } = await new GraphEvaluator(nodeRegistry).evaluate(graph, { files });
    expect(r.update.status).toBe('ok');
    const html = r.out.outputs.html as string;
    // Inside the goals section: changed, removed and added.
    expect(html).toContain('<strong>60</strong> new trees');
    expect(html).not.toContain('Open the seed library');
    expect(html).toContain('Start a compost project');
    // A new slide would go next to the section, outside it: left out.
    expect(html).not.toContain('Workshops');
    // Outside it: as it was, and not a problem.
    expect(html).toContain('Spring meeting, March 2026');
    expect(html).toContain('€2,400');
    expect(r.update.problems).toBeUndefined();
    const report = r.update.outputs.report as { status: string; message: string; new?: string }[];
    expect(report.find((c) => c.new === 'Spring meeting, April 2026')).toMatchObject({ status: 'not-in-page', message: expect.stringMatching(/^Outside the selected part/) });
    expect(r.update.info).toMatchObject({ pageParts: 1 });
    expect((r.update.info as { outside: number }).outside).toBeGreaterThan(3);
    // The rest of the page, its script included, is still there.
    expect(html).toContain("document.getElementById('year')");
  });

  it('takes Selectors at Original and New version: only the selected slides are compared', async () => {
    const graph = {
      nodes: [...base(), sel('old', { mode: 'slide', slides: '3' }), sel('new', { mode: 'slide', slides: '3' })],
      edges: [
        edge('page', 'update', 'page'),
        edge('original', 'old', 'document'), fromSelection('old', 'update', 'original'),
        edge('updated', 'new', 'document'), fromSelection('new', 'update', 'updated'),
        edge('update', 'out', 'document'),
      ],
    };
    const { results: r } = await new GraphEvaluator(nodeRegistry).evaluate(graph, { files });
    expect(r.update.status).toBe('ok');
    const html = r.out.outputs.html as string;
    // The budget slide's changes only.
    expect(html).toContain('€3,600');
    expect(html).toContain('€350');
    expect(html).toContain('Spring meeting, March 2026');
    expect(html).toContain('<strong>40</strong> new trees');
    const report = r.update.outputs.report as { slide?: { number: number } }[];
    expect(report.length).toBe(2);
    expect(report.every((c) => c.slide?.number === 3)).toBe(true);
  });
});

describe('updating only part of a page (scope)', () => {
  it('changes text inside the ranges only and reports the rest as outside', () => {
    const page = parseHtml('<h2>Goals</h2><p>Plant 40 trees</p><h2>Other</h2><p>Plant 40 bulbs</p>');
    const original = parseHtml('<p>Plant 40 trees</p><p>Plant 40 bulbs</p>');
    const updated = parseHtml('<p>Plant 60 trees</p><p>Plant 60 bulbs</p>');
    const full = updateFromVersion(page, original, updated);
    expect(body(full.document)).toContain('60 bulbs');
    const r = updateFromVersion(page, original, updated, { scope: [{ start: 0, end: 'Goals\nPlant 40 trees'.length }] });
    expect(body(r.document)).toContain('Plant 60 trees');
    expect(body(r.document)).toContain('Plant 40 bulbs');
    expect(r.problems).toEqual([]);
    expect(r.changes.map((c) => c.status).sort()).toEqual(['applied', 'not-in-page']);
    // A part with none of the original's text.
    const none = updateFromVersion(page, original, updated, { scope: [{ start: 0, end: 5 }] });
    expect(none.warnings).toContain('None of the original’s text was found in the selected part of the page');
  });
});
