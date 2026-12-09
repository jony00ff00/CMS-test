import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { serialize, storeFile, type CmsDocument } from '../../src/engine';
import { makeNewBaseline, setUpdateDecision, startUpdateFromVersion } from '../../src/simple/edit';
import { progressOf } from '../../src/simple/model';
import { createEditorStore } from '../../src/store/editor-store';
import { openExample, summaryOf } from './helpers';

describe('Simple view: Update from new version', () => {
  it('describes the example: the documents’ roles, the changes, what needs the user', async () => {
    const store = await openExample('update-from-deck');
    const s = summaryOf(store);
    expect(s.documents.map((d) => [d.name, d.role])).toEqual([
      ['Page made by hand', 'Page (made by hand)'],
      ['Deck (March)', 'Original version (PowerPoint)'],
      ['Deck (April)', 'New version (PowerPoint)'],
    ]);
    expect(s.update).toMatchObject({ nodeId: 'update', applied: 13, problems: 1, found: 23, units: 24, pageIds: ['result'] });
    expect(s.advanced).toEqual([]);
    expect(progressOf(s).additions).toBe('attention');
    expect(s.pages[0]).toMatchObject({ downloadable: false, fileName: 'garden-club-page.html' });

    // Skipping the reworded line leaves nothing for the user: the page can be downloaded.
    const conflict = s.update!.changes.find((c) => c.status === 'conflict')!;
    store.getState().applyGraph(setUpdateDecision(store.getState().graph, 'update', conflict.key, { action: 'skip' }));
    await store.getState().whenIdle();
    const after = summaryOf(store);
    expect(after.update?.problems).toBe(0);
    expect(after.pages[0].downloadable).toBe(true);
    expect(progressOf(after).additions).toBe('done');
    // Clearing the decision brings the problem back (one undo step each way).
    store.getState().applyGraph(setUpdateDecision(store.getState().graph, 'update', conflict.key, undefined));
    await store.getState().whenIdle();
    expect(summaryOf(store).update?.problems).toBe(1);
  });

  it('"Make this the new baseline": the result becomes the page and the new version the original', async () => {
    const store = await openExample('update-from-deck');
    const conflict = summaryOf(store).update!.changes.find((c) => c.status === 'conflict')!;
    store.getState().applyGraph(setUpdateDecision(store.getState().graph, 'update', conflict.key, { action: 'skip' }));
    await store.getState().whenIdle();
    const doc = store.getState().baseResults.update.outputs.document as CmsDocument;
    const file = storeFile('garden-club-page.html', serialize(doc, { fullDocument: true, inlineAssets: true }));
    const graph = makeNewBaseline(store.getState().graph, 'update', file)!;
    expect(graph.nodes.find((n) => n.id === 'original')?.config).toEqual(graph.nodes.find((n) => n.id === 'updated')?.config);
    expect((graph.nodes.find((n) => n.id === 'update')?.config as { decisions?: unknown }).decisions).toBeUndefined();
    store.getState().applyGraph(graph, [file]);
    await store.getState().whenIdle();
    const s = summaryOf(store);
    // Nothing differs any more; the page is the updated one, its script still there.
    expect(s.update).toMatchObject({ changes: [], problems: 0 });
    const html = store.getState().baseResults.result.outputs.html as string;
    expect(html).toContain('Spring meeting, April 2026');
    expect(html).toContain('Workshops');
    expect(html).toContain("document.getElementById('year')");
  });

  it('"Start from": a page and two versions', async () => {
    const store = createEditorStore({ storage: null, evaluateDelay: 0 });
    const page = storeFile('page.html', readFileSync('examples/update/garden-club-page.html', 'utf8'));
    const original = storeFile('march.pptx', new Uint8Array(readFileSync('examples/update/garden-club-march.pptx')));
    const updated = storeFile('april.pptx', new Uint8Array(readFileSync('examples/update/garden-club-april.pptx')));
    store.getState().applyGraph(startUpdateFromVersion(page, original, updated), [page, original, updated]);
    await store.getState().whenIdle();
    const s = summaryOf(store);
    expect(s.documents.map((d) => d.role)).toEqual(['Page (made by hand)', 'Original version (PowerPoint)', 'New version (PowerPoint)']);
    expect(s.update?.applied).toBe(13);
    expect(s.pages[0]).toMatchObject({ name: 'Updated page', strict: true, downloadable: false });
  });

  it('a Selector between the page and the update: same roles, and the baseline still replaces the page file', async () => {
    const store = await openExample('update-from-deck');
    const g = store.getState().graph;
    const pageEdge = g.edges.find((e) => e.target === 'update' && e.targetPort === 'page')!;
    const graph = {
      ...g,
      nodes: [...g.nodes, { id: 'part', type: 'selector', name: 'Goals only', config: { mode: 'heading', text: 'This year’s goals' }, position: { x: 200, y: 0 } }],
      edges: [
        ...g.edges.filter((e) => e !== pageEdge),
        { id: 'p1', source: pageEdge.source, sourcePort: 'document', target: 'part', targetPort: 'document' },
        { id: 'p2', source: 'part', sourcePort: 'selection', target: 'update', targetPort: 'page' },
      ],
    };
    store.getState().applyGraph(graph);
    await store.getState().whenIdle();
    const s = summaryOf(store);
    expect(s.documents.map((d) => d.role)).toEqual(['Page (made by hand)', 'Original version (PowerPoint)', 'New version (PowerPoint)']);
    // Only the goals were changed; the rest of the deck's changes are outside the selection, not problems.
    expect(s.update?.problems).toBe(0);
    const html = store.getState().baseResults.result.outputs.html as string;
    expect(html).toContain('Spring meeting, March 2026');
    const doc = store.getState().baseResults.update.outputs.document as CmsDocument;
    const file = storeFile('garden-club-page.html', serialize(doc, { fullDocument: true, inlineAssets: true }));
    const next = makeNewBaseline(store.getState().graph, 'update', file)!;
    expect(next.nodes.find((n) => n.id === pageEdge.source)?.config).toMatchObject({ fileId: file.id });
    expect(next.edges.some((e) => e.source === 'part' && e.target === 'update')).toBe(true);
  });
});
