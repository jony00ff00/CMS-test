import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { storeFile, suggestFillRows, type CmsDocument } from '../../src/engine';
import { setFillRows, startOneDocument, startTextIntoCode } from '../../src/simple/edit';
import { createEditorStore } from '../../src/store/editor-store';
import { sampleHtml } from '../../src/samples';
import { resultsOf, summaryOf } from './helpers';
import { describeProject } from '../../src/simple/model';

const newStore = () => createEditorStore({ storage: null, evaluateDelay: 0 });

describe('Start from', () => {
  it('"One document → pages" makes a page of the document', async () => {
    const store = newStore();
    const file = storeFile('guide.html', sampleHtml());
    store.getState().applyGraph(startOneDocument(file), [file]);
    await store.getState().whenIdle();
    const s = summaryOf(store);
    expect(s.documents.map((d) => [d.fileName, d.role])).toEqual([['guide.html', 'Main document']]);
    expect(s.pages).toHaveLength(1);
    expect(s.pages[0]).toMatchObject({ name: 'Page', downloadable: true, fileName: 'guide.html' });
  });

  it('"Text into page code" fills a developer’s HTML with Word text once the slots are matched by name', async () => {
    const store = newStore();
    const code = storeFile('ge16-scrolly-short.html', readFileSync('examples/scrolly/ge16-scrolly-short.html', 'utf8'));
    const text = storeFile('text.docx', new Uint8Array(readFileSync('examples/scrolly/ge16-scrolly-short-text.docx')));
    store.getState().applyGraph(startTextIntoCode(code, text), [code, text]);
    await store.getState().whenIdle();
    let s = summaryOf(store);
    expect(s.documents.map((d) => d.role)).toEqual(['Page code (HTML template)', 'Text (from Word)']);
    expect(s.fill?.rows).toEqual([]);
    expect(s.pages[0].downloadable).toBe(false);

    // "Match by name": the Word file's paragraphs have no classes the page code uses, until a style map gives them.
    const { graph } = store.getState();
    const withStyles = {
      ...graph,
      nodes: graph.nodes.map((n) =>
        n.id === 'text' ? { ...n, config: { ...(n.config as object), docx: { styleMap: ["p[style-name='Kicker'] => p.kicker:fresh", "p[style-name='Dek'] => p.dek:fresh"] } } } : n,
      ),
    };
    store.getState().applyGraph(withStyles);
    await store.getState().whenIdle();
    const template = store.getState().baseResults.code.outputs.document as CmsDocument;
    const content = store.getState().baseResults.text.outputs.document as CmsDocument;
    const rows = suggestFillRows(template, content);
    expect(rows.map((r) => r.slot)).toEqual(expect.arrayContaining(['.gs-kicker', '.gs-dek']));
    store.getState().applyGraph(setFillRows(store.getState().graph, 'fill', rows));
    await store.getState().whenIdle();
    s = describeProject(store.getState().graph, resultsOf(store), store.getState().files);
    expect(s.fill?.rows.every((r) => r.status === 'ok')).toBe(true);
    expect(s.pages[0].downloadable).toBe(true);
    const html = store.getState().baseResults.page.outputs.html as string;
    expect(html).toContain('<script'); // the page code's script is kept
  });
});
