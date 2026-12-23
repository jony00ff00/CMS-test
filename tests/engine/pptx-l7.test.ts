// PowerPoint L7: video and sound, charts drawn from their data, SmartArt from its saved drawing, speaker notes written
// back, and slides from another deck.
import JSZip from 'jszip';
import type { Element, ElementContent, Root } from 'hast';
import { describe, expect, it } from 'vitest';
import { buildTextIndex, chartSvg, combineDocuments, exportPptx, GraphEvaluator, importPptx, nodeRegistry, readChart, serialize, storeFile, withoutDeckKeys, type CmsDocument, type Graph } from '../../src/engine';
import { MEDIA_DECK } from '../../src/samples';
import { fixture } from './helpers';

const media = () => new Uint8Array(fixture('media.pptx'));
const sample = () => new Uint8Array(fixture('sample.pptx'));
const all = (n: Root | Element, out: Element[] = []): Element[] => {
  if (n.type === 'element') out.push(n);
  for (const c of n.children as ElementContent[]) if (c.type === 'element') all(c, out);
  return out;
};
const slideEl = (doc: CmsDocument, n: number) => all(doc.tree).find((e) => e.tagName === 'section' && Number(e.properties.dataSlide) === n)!;
const text = (value: string): ElementContent => ({ type: 'text', value });
const el = (tagName: string, children: ElementContent[], properties: Element['properties'] = {}): Element => ({ type: 'element', tagName, properties, children });
const parts = async (data: Uint8Array) => Object.keys((await JSZip.loadAsync(data)).files);

describe('video and sound (L7)', () => {
  it('brings a video with its poster and a sound as HTML media, with their files as assets', async () => {
    const doc = await importPptx(media(), { fileName: 'media.pptx' });
    const html = serialize(withoutDeckKeys(doc));
    expect(html).toMatch(/<figure class="slide-media"><video src="asset:(pptx-[a-z0-9]+)" controls playsinline preload="metadata" poster="asset:pptx-[a-z0-9]+"><\/video><\/figure>/);
    expect(html).toMatch(/<figure class="slide-media"><audio src="asset:pptx-[a-z0-9]+" controls><\/audio><\/figure>/);
    const types = Object.values(doc.assets).map((a) => a.contentType).sort();
    expect(types).toEqual(['audio/wav', 'image/png', 'video/mp4']);
    expect(Object.values(doc.assets).find((a) => a.contentType === 'video/mp4')!.base64).toBe(MEDIA_DECK.mp4);
    // The exported page carries the files themselves (the poster too).
    const page = serialize(doc, { fullDocument: true, inlineAssets: true });
    expect(page).toContain(`src="data:video/mp4;base64,${MEDIA_DECK.mp4}"`);
    expect(page).toMatch(/poster="data:image\/png;base64,/);
    expect(doc.meta.pptx!.slides[0].shapes!.find((s) => s.kind === 'media')).toBeTruthy();
  });

  it('keeps the media in the deck written back, and removes a video taken off the page', async () => {
    const doc = await importPptx(media(), { fileName: 'media.pptx' });
    const same = await exportPptx(doc, media());
    expect(await parts(same.data)).toContain('ppt/media/media-1-1.mp4');
    const video = all(doc.tree).find((e) => e.tagName === 'figure' && String(e.properties.className).includes('slide-media'))!;
    const section = slideEl(doc, 1);
    section.children = section.children.filter((c) => c !== video);
    const out = await exportPptx(doc, media());
    expect(out.removed).toBe(1);
    const again = await importPptx(out.data, { fileName: 'media.pptx' });
    expect(serialize(again)).not.toContain('<video');
    expect(serialize(again)).toContain('<audio');
  });
});

describe('charts drawn from their data (L7)', () => {
  it('reads line and pie charts, with the colours they were given', async () => {
    const zip = await JSZip.loadAsync(media());
    const { DOMParser } = await import('@xmldom/xmldom');
    const read = async (part: string) => readChart(new DOMParser().parseFromString(await zip.file(part)!.async('string'), 'application/xml').documentElement as never)!;
    const names = Object.keys(zip.files).filter((n) => /^ppt\/charts\/chart\d+\.xml$/.test(n)).sort();
    const [line, pie] = await Promise.all(names.map(read));
    expect(line).toMatchObject({ kind: 'line', title: MEDIA_DECK.lineTitle, categories: ['Jan', 'Feb', 'Mar', 'Apr'] });
    expect(line.series.map((s) => [s.name, s.values])).toEqual([
      ['2025', [12, 18, 25, 31]],
      ['2026', [15, 22, 30, 41]],
    ]);
    expect(pie).toMatchObject({ kind: 'pie', categories: ['Kept', 'Given away', 'Sold'] });
    const svg = chartSvg(line, 640, 320, ['#111111'], true);
    expect(svg.match(/<polyline /g)).toHaveLength(2);
    expect(svg).toContain(MEDIA_DECK.lineTitle);
    expect(svg).toContain('>40<');
    const pieSvg = chartSvg(pie, 400, 400, ['#aa0000', '#00aa00', '#0000aa'], false);
    expect(pieSvg.match(/<path /g)).toHaveLength(3);
    expect(pieSvg).toContain('>50%<');
  });

  it('draws bars, stacked and side by side, with an axis from round numbers', () => {
    const data = { kind: 'bar' as const, horizontal: false, grouping: 'stacked' as const, title: '', categories: ['A', 'B'], series: [{ name: 'x', values: [3, 4] }, { name: 'y', values: [5, 9] }] };
    const svg = chartSvg(data, 600, 300, ['#123456', '#654321'], false);
    expect(svg.match(/<rect [^>]*fill="#123456"/g)!.length).toBeGreaterThanOrEqual(2);
    expect(svg).toContain('>15<');
    const side = chartSvg({ ...data, grouping: 'clustered', horizontal: true }, 600, 300, ['#123456', '#654321'], false);
    expect(side).toContain('>10<');
  });

  it('shows the drawing as a picture, keeps the data as a table, and colours from the deck', async () => {
    const doc = await importPptx(media(), { fileName: 'media.pptx', layout: 'slide' });
    const html = serialize(doc);
    expect(html.match(/class="slide-chart-drawing" role="img"/g)).toHaveLength(2);
    expect(html).toContain(`aria-label="Chart: ${MEDIA_DECK.pieTitle}"`);
    // The drawing is a background, so the page's text is the table's (the same as without the drawing).
    const withoutDrawings = { ...doc, tree: JSON.parse(JSON.stringify(doc.tree), (k, v) => (Array.isArray(v) ? v.filter((c) => !String(c?.properties?.className ?? '').includes('slide-chart-drawing')) : v)) };
    expect(buildTextIndex(doc.tree).text).toBe(buildTextIndex(withoutDrawings.tree).text);
    expect(html).toContain('%231f77b4');
    expect(doc.meta.styles!.join('')).toContain('.slide-chart-drawing');
  });
});

describe('SmartArt from its saved drawing (L7)', () => {
  it('draws its shapes as on the slide, with its text still in the page once', async () => {
    const doc = await importPptx(media(), { fileName: 'media.pptx', layout: 'slide' });
    const slide = serialize({ ...doc, tree: { type: 'root', children: [slideEl(doc, 5)] } });
    expect(slide).toContain('class="slide-smartart pptx-box');
    expect(slide).toContain('pptx-drawn');
    expect(slide.match(/class="pptx-deco [^"]+" aria-hidden="true"/g)).toHaveLength(3);
    const css = doc.meta.styles!.join('');
    for (const word of MEDIA_DECK.smartArt) expect(css).toContain(`content:"${word}"`);
    expect(css).toContain('#2e8b57');
    expect(doc.meta.warnings).toEqual([]);
    const pageText = buildTextIndex(doc.tree).text;
    expect(pageText.split('Sprout')).toHaveLength(2);
  });

  it('stays a list (with a warning) when reading the deck in order', async () => {
    const doc = await importPptx(media(), { fileName: 'media.pptx' });
    expect(serialize(withoutDeckKeys(doc))).toContain('<div class="slide-smartart"><ul><li>Seed</li><li>Sprout</li><li>Flower</li></ul></div>');
    expect(serialize(doc)).not.toContain('pptx-deco');
    expect(doc.meta.warnings).toEqual(['Slide 5: SmartArt is shown as a list of its text']);
  });
});

describe('speaker notes written back (L7)', () => {
  const addNotes = (doc: CmsDocument, n: number, words: string) => {
    const section = slideEl(doc, n);
    section.children.push(el('aside', [el('p', [text(words)])], { className: ['speaker-notes'] }));
  };

  it('writes new notes into a slide’s empty notes page', async () => {
    const doc = await importPptx(sample(), { fileName: 'sample.pptx' });
    addNotes(doc, 1, 'Welcome everyone.');
    const out = await exportPptx(doc, sample());
    expect(out.added).toBe(1);
    const again = await importPptx(out.data, { fileName: 'sample.pptx' });
    expect(serialize(withoutDeckKeys({ ...again, tree: { type: 'root', children: [slideEl(again, 1)] } }))).toContain('<aside class="speaker-notes"><p>Welcome everyone.</p></aside>');
    // The slide itself is unchanged.
    expect(serialize(withoutDeckKeys(again))).toContain('<h2>Field Guide to Node Gardens</h2><p>A short tour in slides</p>');
  });

  it('makes a notes page for a slide that has none', async () => {
    const zip = await JSZip.loadAsync(sample());
    const relsPath = 'ppt/slides/_rels/slide1.xml.rels';
    zip.file(relsPath, (await zip.file(relsPath)!.async('string')).replace(/<Relationship [^>]*notesSlide"?[^>]*\/>/, ''));
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const doc = await importPptx(bytes, { fileName: 'sample.pptx' });
    addNotes(doc, 1, 'A note with <b>no</b> page.');
    const out = await exportPptx(doc, bytes);
    expect(out.notesAdded).toBe(1);
    const written = await JSZip.loadAsync(out.data);
    expect(await written.file(relsPath)!.async('string')).toContain('notesSlide');
    const again = await importPptx(out.data, { fileName: 'sample.pptx' });
    expect(serialize(again)).toContain('A note with &#x3C;b>no&#x3C;/b> page.');
  });

  it('adds notes text without a key to the notes it belongs to, never to the slide', async () => {
    const doc = await importPptx(sample(), { fileName: 'sample.pptx' });
    const aside = all(slideEl(doc, 3)).find((e) => e.tagName === 'aside')!;
    aside.children.push(el('p', [text('And mention the discount.')]));
    const out = await exportPptx(doc, sample());
    const again = await importPptx(out.data, { fileName: 'sample.pptx' });
    const slide3 = serialize(withoutDeckKeys({ ...again, tree: { type: 'root', children: [slideEl(again, 3)] } }));
    expect(slide3).toContain('<aside class="speaker-notes"><p>Talk about pricing.</p><p>And mention the discount.</p></aside>');
    expect(slide3).toContain('<li>The pro plan adds snippets</li></ul>');
  });
});

describe('slides from another deck (L7)', () => {
  async function merged() {
    const a = await importPptx(sample(), { fileName: 'sample.pptx' });
    const b = await importPptx(media(), { fileName: 'media.pptx' });
    // The first two slides of the sample, then the media deck's video and chart slides.
    const keep = (doc: CmsDocument, numbers: number[]) => ({ ...doc, tree: { type: 'root' as const, children: numbers.map((n) => slideEl(doc, n)) } });
    return { doc: combineDocuments([keep(a, [1, 2]), keep(b, [1, 3])]), b };
  }

  it('copies their slides with their layouts, masters, themes, media and charts', async () => {
    const { doc, b } = await merged();
    expect(doc.meta.pptx!.source!.name).toBe('sample.pptx');
    const out = await exportPptx(doc, sample(), { decks: { [b.meta.pptx!.source!.hash]: { name: 'media.pptx', data: media() } } });
    expect(out.slidesFromOtherDecks).toBe(2);
    expect(out.slides).toBe(2 + 2 + 1); // two kept + two copied + the sample's hidden slide (not brought in, so it stays)
    const files = await parts(out.data);
    expect(files.filter((f) => /^ppt\/slideMasters\/slideMaster\d+\.xml$/.test(f))).toHaveLength(2);
    expect(files.filter((f) => /^ppt\/theme\/theme\d+\.xml$/.test(f)).length).toBeGreaterThanOrEqual(2);
    expect(files.some((f) => /^ppt\/media\/media-1-1\d*\.mp4$/.test(f))).toBe(true);
    const zip = await JSZip.loadAsync(out.data);
    const pres = await zip.file('ppt/presentation.xml')!.async('string');
    const ids = [...pres.matchAll(/<p:sldMasterId id="(\d+)"/g)].map((m) => Number(m[1]));
    const layoutIds: number[] = [];
    for (const f of files.filter((f) => /^ppt\/slideMasters\/slideMaster\d+\.xml$/.test(f))) {
      layoutIds.push(...[...(await zip.file(f)!.async('string')).matchAll(/<p:sldLayoutId id="(\d+)"/g)].map((m) => Number(m[1])));
    }
    const relIds = [...(await zip.file('ppt/_rels/presentation.xml.rels')!.async('string')).matchAll(/Id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(relIds).size).toBe(relIds.length);
    const every = [...ids, ...layoutIds];
    expect(new Set(every).size).toBe(every.length);
    expect(Math.min(...every)).toBeGreaterThanOrEqual(2147483648);
    const types = await zip.file('[Content_Types].xml')!.async('string');
    for (const f of files.filter((f) => /^ppt\/(slides|charts|slideMasters|slideLayouts|theme)\/[^/]+\.xml$/.test(f))) expect(types).toContain(`PartName="/${f}"`);

    const again = await importPptx(out.data, { fileName: 'merged.pptx' });
    const html = serialize(withoutDeckKeys(again));
    expect(html.indexOf('Field Guide to Node Gardens')).toBeLessThan(html.indexOf(MEDIA_DECK.videoTitle));
    expect(html.indexOf(MEDIA_DECK.videoTitle)).toBeLessThan(html.indexOf('Chart: Visitors'));
    expect(html).toContain('<video');
    expect(again.meta.warnings.filter((w) => !/hidden|left out|chart|SmartArt/.test(w))).toEqual([]);
  });

  it('writes edits made to a copied slide', async () => {
    const { doc, b } = await merged();
    const p = all(doc.tree).find((e) => e.tagName === 'p' && e.children.some((c) => c.type === 'text' && c.value === MEDIA_DECK.videoTitle))!;
    p.children = [text('A very short film')];
    const out = await exportPptx(doc, sample(), { decks: { [b.meta.pptx!.source!.hash]: { name: 'media.pptx', data: media() } } });
    expect(out.changed).toBe(1);
    expect(serialize(await importPptx(out.data))).toContain('A very short film');
  });

  it('warns when the other deck is not there, and leaves its slides out', async () => {
    const { doc } = await merged();
    const out = await exportPptx(doc, sample());
    expect(out.slidesFromOtherDecks).toBe(0);
    expect(out.warnings).toContain('Slide 1 comes from a deck that is not in the project any more: left out');
  });

  it('works from two Document Sources into one Output', async () => {
    const files = Object.fromEntries([storeFile('sample.pptx', sample()), storeFile('media.pptx', media())].map((f) => [f.id, f]));
    const [s, m] = Object.keys(files);
    const graph: Graph = {
      nodes: [
        { id: 'a', type: 'documentSource', position: { x: 0, y: 0 }, config: { fileId: s } },
        { id: 'b', type: 'documentSource', position: { x: 0, y: 0 }, config: { fileId: m } },
        { id: 'out', type: 'output', position: { x: 0, y: 0 }, config: { format: 'pptx', combine: 'append' } },
      ],
      edges: [
        { id: 'e1', source: 'a', sourcePort: 'document', target: 'out', targetPort: 'document' },
        { id: 'e2', source: 'b', sourcePort: 'document', target: 'out', targetPort: 'document' },
      ],
    };
    const result = await new GraphEvaluator(nodeRegistry).evaluate(graph, { files });
    const out = result.results.out;
    expect(out.status).toBe('ok');
    expect(out.info).toMatchObject({ slidesFromOtherDecks: 5 });
    const again = await importPptx(out.outputs.pptx as Uint8Array);
    expect(again.meta.pptx!.slides.filter((s) => s.included)).toHaveLength(14 + 5);
  });
});
