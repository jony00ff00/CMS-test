import { describe, expect, it } from 'vitest';
import { storeFile, type DocumentSourceConfig } from '../../src/engine';
import { addDocument, setPageOptions, setPptxLayout, setPptxMode, startOneDocument } from '../../src/simple/edit';
import { pageContent, pageFileName } from '../../src/simple/model';
import { createEditorStore } from '../../src/store/editor-store';
import { fixture } from '../engine/helpers';

const deck = () => storeFile('garden.pptx', new Uint8Array(fixture('sample.pptx')));

describe('decks in the Simple view', () => {
  it('sets how a deck is brought in, leaving no setting for full slides', () => {
    const { graph, nodeId } = addDocument({ nodes: [], edges: [] }, deck());
    const text = setPptxMode(graph, nodeId, 'text');
    expect((text.nodes.find((n) => n.id === nodeId)!.config as DocumentSourceConfig).pptx).toEqual({ content: 'text' });
    const back = setPptxMode(setPptxMode(text, nodeId, 'textImages'), nodeId, 'slides');
    expect((back.nodes.find((n) => n.id === nodeId)!.config as DocumentSourceConfig).pptx).toBeUndefined();
    // Other slide settings stay.
    const withNotes = { ...graph, nodes: graph.nodes.map((n) => (n.id === nodeId ? { ...n, config: { ...(n.config as object), pptx: { includeNotes: false } } } : n)) };
    expect((setPptxMode(withNotes, nodeId, 'text').nodes.find((n) => n.id === nodeId)!.config as DocumentSourceConfig).pptx).toEqual({ includeNotes: false, content: 'text' });
  });

  it('shows full slides in reading order or as on the slide', () => {
    const { graph, nodeId } = addDocument({ nodes: [], edges: [] }, deck());
    const config = (g: typeof graph) => (g.nodes.find((n) => n.id === nodeId)!.config as DocumentSourceConfig).pptx;
    const drawn = setPptxLayout(setPptxMode(graph, nodeId, 'slides'), nodeId, 'slide');
    expect(config(drawn)).toEqual({ layout: 'slide' });
    expect(config(setPptxLayout(drawn, nodeId, 'flow'))).toBeUndefined();
  });

  it('saves a page as the deck with the changes written back', async () => {
    const file = deck();
    const store = createEditorStore({ evaluateDelay: 1, storage: null });
    const graph = startOneDocument(file);
    const output = graph.nodes.find((n) => n.type === 'output')!;
    store.getState().applyGraph(setPageOptions(graph, output.id, { format: 'pptx' }), [file]);
    await store.getState().whenIdle();
    const result = store.getState().baseResults[output.id];
    expect(result.status).toBe('ok');
    expect(pageFileName(output, 'garden.pptx', 'pptx')).toBe('garden.edited.pptx');
    const content = pageContent(result, 'pptx')!;
    expect(content.type).toBe('application/vnd.openxmlformats-officedocument.presentationml.presentation');
    expect(content.content).toBeInstanceOf(Uint8Array);
  });

  it('saves a Word page as a new deck from a slide template', async () => {
    const word = storeFile('notes.docx', fixture('sample.docx'));
    const template = storeFile('brand.pptx', fixture('template.pptx'));
    const store = createEditorStore({ evaluateDelay: 1, storage: null });
    const graph = startOneDocument(word);
    const output = graph.nodes.find((n) => n.type === 'output')!;
    store.getState().applyGraph(setPageOptions(graph, output.id, { format: 'pptx', template: { fileId: template.id, name: template.name } }), [word, template]);
    await store.getState().whenIdle();
    const result = store.getState().baseResults[output.id];
    expect(result.status).toBe('ok');
    expect(result.info).toMatchObject({ template: 'brand.pptx', slides: 3 });
    const node = store.getState().graph.nodes.find((n) => n.id === output.id)!;
    expect(pageFileName(node, 'notes.docx', 'pptx')).toBe('notes.pptx');
    expect(pageContent(result, 'pptx')!.content).toBeInstanceOf(Uint8Array);
  });

  it('the node editor keeps the bring-in choice with the file, and other slide settings', async () => {
    const store = createEditorStore({ evaluateDelay: 1, storage: null });
    store.getState().applyGraph(addDocument({ nodes: [], edges: [] }, deck()).graph, [deck()]);
    const id = store.getState().graph.nodes.find((n) => n.type === 'documentSource')!.id;
    store.getState().updateConfig<DocumentSourceConfig>(id, (c) => ({ ...c, pptx: { includeHidden: true } }));
    store.getState().chooseFile(id, 'other.pptx', new Uint8Array(fixture('sample.pptx')), { content: 'textImages' });
    expect((store.getState().graph.nodes.find((n) => n.id === id)!.config as DocumentSourceConfig).pptx).toEqual({ includeHidden: true, content: 'textImages' });
    store.getState().chooseFile(id, 'again.pptx', new Uint8Array(fixture('sample.pptx')), {});
    expect((store.getState().graph.nodes.find((n) => n.id === id)!.config as DocumentSourceConfig).pptx).toEqual({ includeHidden: true });
  });
});
