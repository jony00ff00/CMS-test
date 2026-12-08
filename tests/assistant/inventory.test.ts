import { describe, expect, it } from 'vitest';
import { buildInventory, describeInventory, fitText, imageSize, shareBudget } from '../../src/assistant/inventory';
import { storeFile } from '../../src/engine';
import { fixture, PNG, project } from './helpers';

describe('the project inventory', () => {
  it('knows what a document holds, as its Document Source reads it (code kept)', async () => {
    const { graph, files, results } = await project();
    const inv = await buildInventory(graph, files, results);
    const guide = inv.documents.find((d) => d.name === 'guide.html')!;
    expect(guide.nodeIds).toEqual(['source']);
    expect(guide.outline).toEqual([{ level: 1, text: 'Garden guide' }, { level: 2, text: 'Watering' }, { level: 2, text: 'Prices' }]);
    expect(guide.classes).toEqual(expect.arrayContaining([['intro', 1], ['tip', 1]]));
    expect(guide.ids).toEqual(['top']);
    expect(guide.tables).toEqual([{ caption: 'Seed prices', headers: ['Seed', 'Price'], rows: 2 }]);
    expect(guide.images).toEqual([{ number: 1, name: 'beds.jpg', alt: 'Raised beds', frame: 'figure (caption “Our beds”)' }]);
    // The Document Source keeps the code ("Keep its scripts and styles").
    expect(guide.elements).toMatchObject({ scripts: 1, links: 1, linkDomains: ['garden.example.org'] });
    expect(guide.text).toContain('Water in the morning.');
    expect(guide.sectionStarts).toHaveLength(3);
  });

  it('lists uploaded pictures with their size in pixels and who uses them, and the nodes’ state', async () => {
    const { graph, files, results } = await project();
    const used = { ...graph, nodes: [...graph.nodes, { id: 'ins', type: 'object', config: { content: { kind: 'image', fileId: 'picture-file', alt: 'Beds' } } }] };
    const inv = await buildInventory(used, files, results);
    expect(inv.media).toEqual([{ fileId: 'picture-file', name: 'beds.png', kind: 'image', size: PNG.byteLength, width: 2, height: 2, usedBy: ['ins'] }]);
    expect(inv.nodes.find((n) => n.id === 'out')).toMatchObject({ status: 'ok', problems: [] });
    expect(inv.nodes.find((n) => n.id === 'ins')).toMatchObject({ status: 'not run' });
  });

  it('reads files no node has read yet, and says which cannot be read', async () => {
    const deck = storeFile('deck.pptx', new Uint8Array(fixture('sample.pptx')), 'deck');
    const broken = storeFile('broken.docx', new Uint8Array([1, 2, 3]), 'broken');
    const inv = await buildInventory({ nodes: [], edges: [] }, { deck, broken });
    const d = inv.documents.find((x) => x.name === 'deck.pptx')!;
    expect(d.slides!.length).toBeGreaterThan(1);
    expect(d.slides![0]).toMatchObject({ number: 1, included: true });
    expect(d.nodeIds).toEqual([]);
    expect(inv.documents.find((x) => x.name === 'broken.docx')!.error).toBeTruthy();
  });

  it('describes it for the model: names and counts always, the text between markers, cut to fit', async () => {
    const { graph, files, results } = await project();
    const inv = await buildInventory(graph, files, results);
    const full = describeInventory(inv, { textBudget: 10_000 });
    expect(full).toContain('### guide.html (html');
    expect(full).toContain('Headings: h1 “Garden guide”; h2 “Watering”; h2 “Prices”');
    expect(full).toContain('Tables: 1. “Seed prices” columns “Seed”, “Price”, 2 rows');
    expect(full).toContain('Images: 1. beds.jpg alt “Raised beds” in figure');
    expect(full).toContain('Code and embedded: 1 script(s)');
    expect(full).toContain('<<<DOCUMENT TEXT guide.html\nGarden guide\nPlant in spring.');
    expect(full).toContain('- beds.png (image, 2×2 px');
    const short = describeInventory(inv, { textBudget: 0 });
    expect(short).toContain('Headings:');
    expect(short).toMatch(/\[Shortened: \d+ of \d+ characters not shown/);
  });

  it('keeps each section’s start when the text does not fit, and shares the budget fairly', () => {
    const text = `A heading\n${'a'.repeat(500)}\nB heading\n${'b'.repeat(500)}`;
    const cut = fitText({ text, sectionStarts: [0, text.indexOf('B heading')] }, 300);
    expect(cut).toContain('A heading');
    expect(cut).toContain('B heading');
    expect(cut.length).toBeLessThan(420);
    expect(shareBudget([10, 1000, 1000], 610)).toEqual([10, 300, 300]);
    expect(shareBudget([10, 20], 1000)).toEqual([10, 20]);
  });

  it('reads picture sizes from PNG, GIF and SVG headers', () => {
    expect(imageSize(storeFile('a.png', PNG))).toEqual({ width: 2, height: 2 });
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 3, 0, 5, 0, 0, 0]);
    expect(imageSize(storeFile('a.gif', gif))).toEqual({ width: 3, height: 5 });
    expect(imageSize(storeFile('a.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"></svg>'))).toEqual({ width: 40, height: 20 });
    expect(imageSize(storeFile('a.bin', new Uint8Array([1, 2, 3])))).toEqual({});
  });
});
