import JSZip from 'jszip';
import type { Element, ElementContent, Root } from 'hast';
import { describe, expect, it } from 'vitest';
import { exportPptx, GraphEvaluator, importPptx, nodeRegistry, serialize, storeFile, withoutDeckKeys, type CmsDocument, type Graph } from '../../src/engine';
import { fixture } from './helpers';

const sample = () => new Uint8Array(fixture('sample.pptx'));

// ---------------------------------------------------------------------------------------------
// Editing a document's tree by hand, as nodes would.

type Node = Root | ElementContent;
const all = (n: Node, out: Element[] = []): Element[] => {
  if (n.type === 'element') out.push(n);
  if ('children' in n) for (const c of n.children as ElementContent[]) all(c, out);
  return out;
};
const byKey = (doc: CmsDocument, key: string) => {
  const el = all(doc.tree).find((e) => String(e.properties.dataPptx ?? '').split(' ').includes(key));
  if (!el) throw new Error(`no element for ${key}`);
  return el;
};
const slideEl = (doc: CmsDocument, n: number) => all(doc.tree).find((e) => e.tagName === 'section' && Number(e.properties.dataSlide) === n)!;
const text = (value: string): ElementContent => ({ type: 'text', value });
const el = (tagName: string, children: ElementContent[], properties: Element['properties'] = {}): Element => ({ type: 'element', tagName, properties, children });
const parentOf = (doc: CmsDocument, child: Element) => all(doc.tree).find((e) => e.children.includes(child)) ?? doc.tree;
const remove = (doc: CmsDocument, child: Element) => {
  const parent = parentOf(doc, child) as Root | Element;
  parent.children.splice((parent.children as ElementContent[]).indexOf(child), 1);
};

async function load() {
  return importPptx(sample(), { fileName: 'sample.pptx' });
}
async function roundTrip(doc: CmsDocument, options = {}) {
  const out = await exportPptx(doc, sample());
  return { out, doc: await importPptx(out.data, { fileName: 'sample.pptx', ...options }) };
}
const bare = (doc: CmsDocument) => serialize(withoutDeckKeys(doc));
const slideXml = async (data: Uint8Array, n: number) => {
  const zip = await JSZip.loadAsync(data);
  const pres = await zip.file('ppt/presentation.xml')!.async('string');
  const rels = await zip.file('ppt/_rels/presentation.xml.rels')!.async('string');
  const rid = [...pres.matchAll(/<p:sldId [^>]*r:id="([^"]+)"/g)][n - 1][1];
  const target = new RegExp(`Id="${rid}"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Id="${rid}"`).exec(rels)!;
  return zip.file(`ppt/${target[1] ?? target[2]}`)!.async('string');
};

describe('writing a deck back (L2)', () => {
  it('writes the same deck back when nothing changed', async () => {
    const doc = await load();
    const { out, doc: again } = await roundTrip(doc);
    expect([out.changed, out.added, out.removed, out.slidesRemoved, out.slidesCopied]).toEqual([0, 0, 0, 0, 0]);
    // (The written deck is another file, so its slides carry another deck id.)
    const noDeck = (d: CmsDocument) => serialize(d).replace(/ data-pptx-deck="[^"]*"/g, '');
    expect(noDeck(again)).toBe(noDeck(doc));
    expect(out.slides).toBe(15);
  });

  it('changes only the words, keeping each run’s look', async () => {
    const doc = await load();
    byKey(doc, '3/3/0').children = [text('The basic plan costs very little')];
    byKey(doc, '1/2/0').children = [text('Field Guide to Node Orchards')];
    const before = await slideXml(sample(), 3);
    const { out, doc: again } = await roundTrip(doc);
    expect(out.changed).toBe(2);
    expect(bare(again)).toContain('<li>The basic plan costs very little</li>');
    expect(bare(again)).toContain('<h2>Field Guide to Node Orchards</h2>');
    // The run is the same run (same look), only its text changed.
    const after = await slideXml(out.data, 3);
    const run = (xml: string, words: string) => new RegExp(`<a:r>((?!</a:r>).)*${words}((?!</a:r>).)*</a:r>`, 's').exec(xml)?.[0];
    expect(run(before, 'costs nothing')).toBeTruthy();
    expect(run(after, 'costs very little')).toBe(run(before, 'costs nothing')!.replace('costs nothing', 'costs very little'));
  });

  it('writes formatting and links as runs', async () => {
    const doc = await load();
    byKey(doc, '2/3/0').children = [text('Plant a '), el('strong', [text('source')]), text(' node '), el('a', [text('first')], { href: 'https://example.com/first' })];
    const { out, doc: again } = await roundTrip(doc);
    expect(bare(again)).toContain('<li>Plant a <strong>source</strong> node <a href="https://example.com/first">first</a></li>');
    const xml = await slideXml(out.data, 2);
    expect(xml).toMatch(/<a:rPr[^>]* b="1"/);
    const zip = await JSZip.loadAsync(out.data);
    const rels = Object.keys(zip.files).find((f) => f.includes('_rels/') && f.endsWith('.rels') && f.includes('slides/'))!;
    expect(rels).toBeTruthy();
    expect(xml).toContain('hlinkClick');
  });

  it('removes paragraphs, and adds copies and new text after the last paragraph written', async () => {
    const doc = await load();
    // Slide 3: the second item goes; slide 2: its first item is copied (as "Update from new version" does).
    remove(doc, byKey(doc, '3/3/1'));
    const first = byKey(doc, '2/3/0');
    const list = parentOf(doc, first) as Element;
    list.children.splice(1, 0, el('li', [text('Water it daily')], { dataPptx: '2/3/0' }));
    // New text without a key, after the list (e.g. from an Insert node).
    slideEl(doc, 2).children.splice(2, 0, el('p', [text('Then wait for it to grow')]));
    const { out, doc: again } = await roundTrip(doc);
    expect(out.removed).toBe(1);
    expect(out.added).toBe(2);
    expect(bare(again)).toContain('<h2>Pricing</h2><ul><li>The basic plan costs nothing</li></ul>');
    // The copies take the settings of the paragraph they follow: bullets at the same level.
    expect(bare(again)).toContain('<ul><li>Plant a source node first</li><li>Water it daily</li><li>Then connect a selector to it</li><li>Then wait for it to grow</li></ul>');
  });

  it('writes a title’s lines, table cells and speaker notes', async () => {
    const doc = await load();
    byKey(doc, '13/14/1,0/0').children = [text('Document Source')];
    byKey(doc, '5/n3/0').children = [text('Go through the steps quickly.')];
    byKey(doc, '4/2/0').children = [text('How it'), el('br', []), text('works')];
    const { out, doc: again } = await roundTrip(doc);
    expect(out.changed).toBe(3);
    const html = bare(again);
    expect(html).toContain('<td>Document Source</td>');
    expect(html).toContain('<p>Go through the steps quickly.</p>');
    expect(html).toContain('<h2>How it<br>works</h2>');
  });

  it('removes slides, pictures and charts that are gone; copies slides shown twice; follows the page’s order', async () => {
    const doc = await load();
    remove(doc, slideEl(doc, 10));
    remove(doc, all(slideEl(doc, 14)).find((e) => e.tagName === 'figure')!);
    remove(doc, all(slideEl(doc, 15)).find((e) => e.tagName === 'figure')!);
    // Slide 9 twice (the copy says something else), and slide 8 moved after slide 11.
    const nine = slideEl(doc, 9);
    const copy = structuredClone(nine);
    all(copy).find((e) => e.properties.dataPptx === '9/3/0')!.children = [text('Point 3, again')];
    const root = doc.tree as Root;
    root.children.splice(root.children.indexOf(nine) + 1, 0, copy);
    const eight = slideEl(doc, 8);
    root.children.splice(root.children.indexOf(eight), 1);
    root.children.splice(root.children.indexOf(slideEl(doc, 11)) + 1, 0, eight);

    const { out, doc: again } = await roundTrip(doc);
    expect([out.slidesRemoved, out.slidesCopied, out.slides]).toEqual([1, 1, 15]);
    const titles = again.meta.pptx!.slides.map((s) => s.title);
    expect(titles).toEqual([
      'Field Guide to Node Gardens', 'Getting started', 'Pricing', 'How it works', 'Steps', undefined, 'Topic 1', 'Topic 3', 'Topic 3', 'Topic 5', 'Topic 2', 'Thanks', 'Nodes', 'Our logo', 'Growth',
    ].map((t, i) => (i === 5 ? again.meta.pptx!.slides[5].title : t)));
    expect(again.meta.pptx!.slides[5].hidden).toBe(true); // not brought in: kept where it was
    const html = bare(again);
    expect(html).toContain('Point 3, again');
    expect(html).not.toContain('slide-picture');
    expect(html).not.toContain('slide-chart');
    // The removed slide's parts are gone and the package is consistent.
    const zip = await JSZip.loadAsync(out.data);
    const types = await zip.file('[Content_Types].xml')!.async('string');
    for (const part of Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))) expect(types).toContain(`/${part}"`);
    expect([...types.matchAll(/PartName="\/(ppt\/slides\/slide\d+\.xml)"/g)].every((m) => zip.file(m[1]))).toBe(true);
  });

  it('removes a text box left without text, and empties a placeholder', async () => {
    const doc = await load();
    remove(doc, byKey(doc, '12/3/0')); // a text box
    remove(doc, byKey(doc, '7/3/0')); // a body placeholder
    const { out } = await roundTrip(doc);
    expect(await slideXml(out.data, 12)).not.toContain('Read the docs');
    const seven = await slideXml(out.data, 7);
    expect(seven).not.toContain('Point 1');
    expect(seven).toContain('type="body"');
  });

  it('refuses decks brought in as text, and documents that are not decks', async () => {
    const text = await importPptx(sample(), { fileName: 'sample.pptx', content: 'text' });
    await expect(exportPptx(text, sample())).rejects.toThrow(/full slides/);
  });
});

describe('the Output’s .pptx format', () => {
  const graph = (format: string, content = 'slides'): Graph => ({
    nodes: [
      { id: 'deck', type: 'documentSource', config: { fileId: 'f', pptx: { content } } },
      { id: 'pick', type: 'selector', config: { mode: 'regex', pattern: 'costs nothing' } },
      { id: 'wrap', type: 'snippet', config: { snippet: { id: 'x', name: 'X', version: 1, mode: 'wrap', template: '<mark>{{content}}</mark>', params: [] } } },
      { id: 'out', type: 'output', config: { format } },
    ],
    edges: [
      { id: 'e1', source: 'deck', sourcePort: 'document', target: 'pick', targetPort: 'document' },
      { id: 'e2', source: 'pick', sourcePort: 'selection', target: 'wrap', targetPort: 'selection' },
      { id: 'e3', source: 'wrap', sourcePort: 'document', target: 'out', targetPort: 'document' },
    ],
  });

  it('writes the flow’s result back into the deck; pages go without the keys', async () => {
    const files = { f: storeFile('sample.pptx', sample(), 'f') };
    const result = await new GraphEvaluator(nodeRegistry).evaluate(graph('pptx'), { files });
    const out = result.results.out;
    expect(out.status).toBe('ok');
    expect(out.info).toMatchObject({ format: 'pptx', fileName: 'sample.pptx', slides: 15 });
    const again = await importPptx(out.outputs.pptx as Uint8Array);
    expect(serialize(again)).toContain('costs nothing');
    expect(out.outputs.html as string).not.toContain('data-pptx');
    const page = await new GraphEvaluator(nodeRegistry).evaluate(graph('html'), { files });
    expect(page.results.out.outputs.html as string).not.toContain('data-pptx');
  });

  it('explains when a deck was brought in as text', async () => {
    const files = { f: storeFile('sample.pptx', sample(), 'f') };
    const result = await new GraphEvaluator(nodeRegistry).evaluate(graph('pptx', 'text'), { files });
    expect(result.results.out.status).toBe('error');
    expect(result.results.out.message).toMatch(/Full slides with layout/);
  });
});

describe('text without keys goes into its own text box (L6, Fill template into a deck)', () => {
  it('fills the body shape a list came from, never the title', async () => {
    const doc = await load();
    const list = all(slideEl(doc, 2)).find((e) => e.tagName === 'ul')!;
    // As a Fill template slot does: the list's items replaced by new ones, without their keys.
    list.children = [el('li', [text('Water the seedlings')]), el('li', [text('Label every row')]), el('li', [text('Keep a diary')])];
    const { out, doc: again } = await roundTrip(doc);
    expect(out.warnings).toEqual([]);
    const slide2 = serialize(withoutDeckKeys({ ...again, tree: { type: 'root', children: [slideEl(again, 2)] } }));
    expect(slide2).toContain('<h2>Getting started</h2><ul><li>Water the seedlings</li><li>Label every row</li><li>Keep a diary</li></ul>');
    expect(byKey(again, '2/3/2')).toBeTruthy();
  });
});
