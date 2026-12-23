// PowerPoint L6: new decks from any document and a slide template.
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { buildFromTemplate, GraphEvaluator, importPptx, importSource, nodeRegistry, parseHtml, serialize, storeFile, withoutDeckKeys, type Graph } from '../../src/engine';
import { imageSize } from '../../src/engine/pptx-template';
import { PNG_BASE64, TEMPLATE_DECK } from '../../src/samples';
import { fixture } from './helpers';

const template = () => new Uint8Array(fixture('template.pptx'));
const zipOf = (data: Uint8Array) => JSZip.loadAsync(data);
const html = (body: string) => parseHtml(body);
const read = async (data: Uint8Array) => serialize(withoutDeckKeys(await importPptx(data, { fileName: 'deck.pptx' })));

describe('a new deck from a slide template (L6)', () => {
  it('splits a Word document into slides with layouts chosen for them', async () => {
    const doc = await importSource({ name: 'sample.docx', data: fixture('sample.docx') }, {});
    const out = await buildFromTemplate(doc, template(), 'template.pptx');
    expect(out.warnings).toEqual([]);
    expect(out.slides).toBe(3);
    expect(out.layouts).toEqual({ 'Title Slide': 1, 'Title and Content': 2 });
    expect([out.pictures, out.tables]).toEqual([1, 1]);
    const deck = await importPptx(out.data);
    expect(deck.meta.pptx!.slides.map((s) => s.layout)).toEqual(['Title Slide', 'Title and Content', 'Title and Content']);
    // The template's own example slide is not in the new deck.
    expect(serialize(deck)).not.toContain(TEMPLATE_DECK.exampleSlide);
  });

  it('fills the placeholders: title, subtitle, bullets and numbered lists with their levels', async () => {
    const out = await buildFromTemplate(
      html('<h1>The garden year</h1><p>Notes from the club</p><h2>Spring</h2><ul><li>Sow <strong>beans</strong><ul><li>in rows</li></ul></li><li>Water <a href="https://example.com/">well</a></li></ul><h2>Steps</h2><ol><li>Dig</li><li>Plant</li></ol>'),
      template(),
    );
    const page = await read(out.data);
    expect(page).toContain('<h1>The garden year</h1><p class="subtitle">Notes from the club</p>');
    expect(page).toContain('<h2>Spring</h2><ul><li>Sow <strong>beans</strong><ul><li>in rows</li></ul></li><li>Water <a href="https://example.com/">well</a></li></ul>');
    expect(page).toContain('<h2>Steps</h2><ol><li>Dig</li><li>Plant</li></ol>');
    const zip = await zipOf(out.data);
    const slide2 = await zip.file('ppt/slides/slide2.xml')!.async('string');
    // Placeholders take their place and look from the layout.
    expect(slide2).toContain('<p:ph type="title"/>');
    expect(slide2).not.toMatch(/<p:sp>(?:(?!<\/p:sp>).)*<p:ph type="title"\/>(?:(?!<\/p:sp>).)*<a:xfrm>/s);
    expect(await zip.file('ppt/slides/_rels/slide2.xml.rels')!.async('string')).toContain('Target="https://example.com/" TargetMode="External"');
  });

  it('uses the section and picture layouts, and slide breaks the document already has', async () => {
    const picture = `<figure><img src="data:image/png;base64,${PNG_BASE64}" alt="Logo"></figure>`;
    const out = await buildFromTemplate(
      html(`<section class="slide" data-layout="Section Header"><h2>Part two</h2></section><section class="slide"><h2>Our logo</h2>${picture}<p>It is small.</p></section><section class="slide"><h2>On its own</h2></section><section class="slide" data-layout="Title Only"><h2>Just a title</h2></section>`),
      template(),
    );
    // A heading on its own is a section header; a layout named on the slide wins.
    expect(out.layouts).toEqual({ 'Section Header': 2, 'Picture with Caption': 1, 'Title Only': 1 });
    expect(out.pictures).toBe(1);
    const zip = await zipOf(out.data);
    expect(Object.keys(zip.files).filter((f) => /^ppt\/media\/./.test(f))).toHaveLength(1);
    const slide2 = await zip.file('ppt/slides/slide2.xml')!.async('string');
    expect(slide2).toContain('<p:ph type="pic" idx="1"/>');
    expect(slide2).toContain('descr="Logo"');
  });

  it('writes tables as PowerPoint tables, with merged cells', async () => {
    const out = await buildFromTemplate(html('<h2>Plan</h2><table><thead><tr><th>When</th><th>What</th></tr></thead><tbody><tr><td colspan="2">All year</td></tr><tr><td>May</td><td>Plant</td></tr></tbody></table>'), template());
    expect(out.tables).toBe(1);
    const page = await read(out.data);
    expect(page).toContain('<thead><tr><th>When</th><th>What</th></tr></thead>');
    expect(page).toContain('<tr><td colspan="2">All year</td></tr><tr><td>May</td><td>Plant</td></tr>');
  });

  it('writes speaker notes onto notes pages', async () => {
    const out = await buildFromTemplate(html('<section class="slide"><h2>Hello</h2><p>World</p><aside class="speaker-notes"><p>Say hello.</p></aside></section>'), template());
    expect(await read(out.data)).toContain('<aside class="speaker-notes"><p>Say hello.</p></aside>');
  });

  it('turns a template (.potx) into a deck, and warns about what it cannot bring', async () => {
    const zip = await zipOf(template());
    const types = await zip.file('[Content_Types].xml')!.async('string');
    zip.file('[Content_Types].xml', types.replace('presentationml.presentation.main+xml', 'presentationml.template.main+xml'));
    const potx = await zip.generateAsync({ type: 'uint8array' });
    const out = await buildFromTemplate(html('<h2>Web</h2><p><img src="https://example.com/a.png" alt="A"></p><video src="https://example.com/v.mp4"></video>'), potx, 'brand.potx');
    const written = await (await zipOf(out.data)).file('[Content_Types].xml')!.async('string');
    expect(written).toContain('presentationml.presentation.main+xml');
    expect(written).not.toContain('template.main+xml');
    expect(out.warnings.length).toBeGreaterThanOrEqual(2);
    expect(out.warnings.join('\n')).toMatch(/web/i);
  });

  it('says so when the document is empty', async () => {
    const out = await buildFromTemplate(html(''), template());
    expect(out.slides).toBe(0);
    expect(out.warnings).toContain('The document is empty, so the deck has no slides');
  });

  it('knows the size of PNG pictures', () => {
    const png = Uint8Array.from(atob(PNG_BASE64), (c) => c.charCodeAt(0));
    expect(imageSize(png)!.width).toBeGreaterThan(0);
  });

  it('is the Output’s “PowerPoint deck” with a slide template', async () => {
    const word = storeFile('sample.docx', fixture('sample.docx'));
    const tpl = storeFile('template.pptx', template());
    const files = { [word.id]: word, [tpl.id]: tpl };
    const graph = (config: object): Graph => ({
      nodes: [
        { id: 'src', type: 'documentSource', position: { x: 0, y: 0 }, config: { fileId: word.id } },
        { id: 'out', type: 'output', position: { x: 0, y: 0 }, config: { format: 'pptx', ...config } },
      ],
      edges: [{ id: 'e', source: 'src', sourcePort: 'document', target: 'out', targetPort: 'document' }],
    });
    const result = await new GraphEvaluator(nodeRegistry).evaluate(graph({ template: { fileId: tpl.id, name: 'template.pptx' } }), { files });
    const out = result.results.out;
    expect(out.status).toBe('ok');
    expect(out.info).toMatchObject({ format: 'pptx', template: 'template.pptx', slides: 3, fileName: 'sample.pptx' });
    expect(String(out.info!.layouts)).toContain('Title Slide × 1');
    expect((await importPptx(out.outputs.pptx as Uint8Array)).meta.pptx!.slideCount).toBe(3);
    // Without a template a Word document cannot be written back into a deck.
    const none = await new GraphEvaluator(nodeRegistry).evaluate(graph({}), { files });
    expect(none.results.out.status).toBe('error');
    expect(none.results.out.message).toMatch(/choose a slide template/);
  });
});
