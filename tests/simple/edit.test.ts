import { describe, expect, it } from 'vitest';
import { serialize, storeFile, type CmsDocument, type InsertionPoint, type ObjectNodeConfig } from '../../src/engine';
import { createAnchor, indexDocument } from '../../src/engine';
import {
  addAddition, addDocument, addPage, moveItem, removeDocument, removeItem, removePage, replaceDocumentFile, setDocumentOptions, setItemPages,
  updateItemContent,
} from '../../src/simple/edit';
import { createEditorStore } from '../../src/store/editor-store';
import { sampleHtml } from '../../src/samples';
import { openExample, summaryOf, type Store } from './helpers';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const pageHtml = (store: Store, id: string) => store.getState().baseResults[id]?.outputs.html as string;
const undoSteps = (store: Store) => store.temporal.getState().pastStates.length;

/** Apply an edit the way the Simple view does: one undo step. */
async function apply(store: Store, graph: ReturnType<typeof addPage>['graph'], files: ReturnType<typeof storeFile>[] = []) {
  const before = undoSteps(store);
  store.getState().applyGraph(graph, files);
  await store.getState().whenIdle();
  expect(undoSteps(store)).toBe(before + 1);
}

describe('documents', () => {
  it('replaces a Word file and keeps its style map', async () => {
    const store = await openExample('ge16-scrolly');
    const { graph, files } = store.getState();
    const old = files['scrolly-text'];
    const file = storeFile('new-text.docx', old.data);
    await apply(store, replaceDocumentFile(graph, 'text', file, files), [file]);
    const node = store.getState().graph.nodes.find((n) => n.id === 'text')!;
    expect(node.config).toMatchObject({ fileId: file.id, docx: { styleMap: expect.any(Array) } });
    expect(summaryOf(store).documents[1].fileName).toBe('new-text.docx');
    store.getState().undo();
    expect((store.getState().graph.nodes.find((n) => n.id === 'text')!.config as { fileId: string }).fileId).toBe('scrolly-text');
  });

  it('drops the settings when the new file is another kind', async () => {
    const store = await openExample('ge16-scrolly');
    const file = storeFile('other.html', '<p>x</p>');
    const graph = replaceDocumentFile(store.getState().graph, 'text', file, store.getState().files);
    expect(graph.nodes.find((n) => n.id === 'text')!.config).toEqual({ fileId: file.id });
  });

  it('starts a project from a document, adds a second one at the end, and removes it', async () => {
    const store = createEditorStore({ storage: null, evaluateDelay: 0 });
    const first = storeFile('guide.html', sampleHtml());
    const a = addDocument(store.getState().graph, first);
    await apply(store, a.graph, [first]);
    let s = summaryOf(store);
    expect(s.documents.map((d) => d.role)).toEqual(['Main document']);
    expect(s.pages.map((p) => [p.name, p.downloadable])).toEqual([['Page', true]]);

    const second = storeFile('more.html', '<h2>More</h2><p>Extra words.</p>');
    const b = addDocument(store.getState().graph, second);
    await apply(store, b.graph, [second]);
    s = summaryOf(store);
    expect(s.documents.map((d) => d.role)).toEqual(['Main document', 'Added at the end of the page']);
    expect(pageHtml(store, s.pages[0].outputId)).toContain('Extra words.');

    await apply(store, removeDocument(store.getState().graph, b.nodeId));
    expect(pageHtml(store, s.pages[0].outputId)).not.toContain('Extra words.');
  });

  it('changes simple options (keep code)', async () => {
    const store = await openExample('ge16-scrolly');
    const graph = setDocumentOptions(store.getState().graph, 'code', { html: { keepCode: false } });
    await apply(store, graph);
    expect(pageHtml(store, 'page')).not.toMatch(/<script(?! data-snippet)/);
  });
});

describe('additions', () => {
  it('changes a picture on one page only, leaving the video on the other', async () => {
    const store = await openExample('two-outputs');
    await apply(store, updateItemContent(store.getState().graph, 'media', 'item-dawn', { alt: 'Sunrise over the beds' }, ''));
    const a = summaryOf(store).additions.find((x) => x.itemId === 'item-dawn')!;
    expect(a.uses.map((u) => [u.content?.kind, u.content && 'alt' in u.content ? u.content.alt : undefined])).toEqual([
      ['image', 'Sunrise over the beds'],
      ['video', undefined],
    ]);
    expect(pageHtml(store, 'static')).toContain('Sunrise over the beds');
  });

  it('changes a caption on every page', async () => {
    const store = await openExample('two-outputs');
    await apply(store, updateItemContent(store.getState().graph, 'media', 'item-hives', { caption: 'Hives in June.' }));
    expect(pageHtml(store, 'static')).toContain('Hives in June.');
    expect(pageHtml(store, 'interactive')).toContain('Hives in June.');
  });

  it('removes and reorders items on every page', async () => {
    const store = await openExample('two-outputs');
    await apply(store, moveItem(store.getState().graph, 'media', 'item-rain', -1));
    expect(summaryOf(store).additions.filter((a) => a.nodeId === 'media').map((a) => a.itemId)).toEqual(['item-dawn', 'item-rain', 'item-hives']);
    await apply(store, removeItem(store.getState().graph, 'media', 'item-dawn'));
    const media = summaryOf(store).additions.filter((a) => a.nodeId === 'media');
    expect(media.map((a) => a.itemId)).toEqual(['item-rain', 'item-hives']);
    expect(pageHtml(store, 'interactive')).not.toContain('The beds at dawn in May.');
  });

  it('takes an item off one page', async () => {
    const store = await openExample('two-outputs');
    await apply(store, setItemPages(store.getState().graph, 'media', 'item-rain', ['interactive']));
    const a = summaryOf(store).additions.find((x) => x.itemId === 'item-rain')!;
    expect(a.uses.map((u) => u.content?.kind)).toEqual([undefined, 'video']);
    expect(pageHtml(store, 'static')).not.toContain('Autumn rain filling the ponds.');
    expect(pageHtml(store, 'interactive')).toContain('Autumn rain filling the ponds.');
  });

  it('adds a picture to both pages of "Two outputs" in the existing Insert node', async () => {
    const store = await openExample('two-outputs');
    const file = storeFile('extra.png', PNG);
    const r = addAddition(store.getState().graph, {
      content: { kind: 'image', fileId: file.id, alt: 'An extra picture' },
      place: { selector: { mode: 'all', scope: 'document' }, place: 'after' },
      pageIds: ['static', 'interactive'],
    });
    expect(r.nodeIds).toEqual(['media']);
    await apply(store, r.graph, [file]);
    expect(pageHtml(store, 'static')).toContain('An extra picture');
    expect(pageHtml(store, 'interactive')).toContain('An extra picture');
    expect(summaryOf(store).additions.find((a) => a.itemId === r.itemId)?.where).toBe('At the end of the page');
  });

  it('adds a picture at a point picked in the interactive scrolly page with a new Insert node, and removing it takes the node out', async () => {
    const store = await openExample('ge16-scrolly');
    const doc = store.getState().baseResults.fill.outputs.document as CmsDocument;
    const ix = indexDocument(doc);
    const at = ix.text.text.indexOf('Malaysia');
    expect(at).toBeGreaterThan(-1);
    const point: InsertionPoint = { anchor: createAnchor(ix, { kind: 'text', start: at, end: at + 8 }), place: 'after' };
    const file = storeFile('picked.png', PNG);
    const r = addAddition(store.getState().graph, { content: { kind: 'image', fileId: file.id, alt: 'Picked spot' }, place: { point }, pageIds: ['page'] });
    expect(r.nodeIds).toHaveLength(1);
    await apply(store, r.graph, [file]);
    expect(pageHtml(store, 'page')).toContain('Picked spot');
    expect(pageHtml(store, 'static')).not.toContain('Picked spot');
    const added = summaryOf(store).additions.find((a) => a.nodeId === r.nodeIds[0])!;
    expect(added).toMatchObject({ kind: 'image', where: 'After “Malaysia”', status: 'ok' });

    await apply(store, removeItem(store.getState().graph, r.nodeIds[0], r.itemId));
    const g = store.getState().graph;
    expect(g.nodes.some((n) => n.id === r.nodeIds[0])).toBe(false);
    expect(g.edges.some((e) => e.source === 'fill' && e.target === 'page')).toBe(true);
    expect(pageHtml(store, 'page')).not.toContain('Picked spot');
  });

  it('adds to the static scrolly page in its pictures node', async () => {
    const store = await openExample('ge16-scrolly');
    const r = addAddition(store.getState().graph, {
      content: { kind: 'text', text: 'A note at the end.' },
      place: { selector: { mode: 'all', scope: 'document' }, place: 'after' },
      pageIds: ['static'],
    });
    expect(r.nodeIds).toEqual(['static-pictures']);
    await apply(store, r.graph);
    expect(pageHtml(store, 'static')).toContain('A note at the end.');
  });
});

describe('pages', () => {
  it('adds a page as a new variant, then removes it', async () => {
    const store = await openExample('two-outputs');
    const r = addPage(store.getState().graph, 'Newsletter', 'static');
    expect(r.error).toBeUndefined();
    await apply(store, r.graph);
    let s = summaryOf(store);
    expect(s.pages.map((p) => [p.name, p.variant])).toEqual([
      ['Static page', ''],
      ['Interactive page', 'interactive'],
      ['Newsletter', 'Newsletter'],
    ]);
    expect(pageHtml(store, r.outputId!)).toContain('The beds at dawn in May.');
    // Now it can have its own items.
    await apply(store, setItemPages(store.getState().graph, 'media', 'item-dawn', ['', 'interactive']));
    expect(pageHtml(store, r.outputId!)).not.toContain('The beds at dawn in May.');
    expect(pageHtml(store, 'static')).toContain('The beds at dawn in May.');

    expect(addPage(store.getState().graph, 'newsletter', 'static').error).toMatch(/already/);
    await apply(store, removePage(store.getState().graph, r.outputId!));
    s = summaryOf(store);
    expect(s.pages).toHaveLength(2);
  });

  it('removing a page removes the nodes only it used', async () => {
    const store = await openExample('ge16-scrolly');
    const g = removePage(store.getState().graph, 'static');
    expect(g.nodes.map((n) => n.id).sort()).toEqual(['code', 'fill', 'page', 'text']);
    expect(removePage(g, 'page')).toBe(g); // never the last page
  });
});

it('never changes the graph it is given', async () => {
  const store = await openExample('two-outputs');
  const graph = store.getState().graph;
  const before = JSON.stringify(graph);
  updateItemContent(graph, 'media', 'item-dawn', { alt: 'x' });
  removeItem(graph, 'media', 'item-dawn');
  addPage(graph, 'X', 'static');
  addAddition(graph, { content: { kind: 'text', text: 'x' }, place: { selector: { mode: 'all' }, place: 'after' }, pageIds: ['static'] });
  expect(JSON.stringify(graph)).toBe(before);
  expect((graph.nodes.find((n) => n.id === 'media')!.config as ObjectNodeConfig).items).toHaveLength(3);
  void serialize;
});
