import { describe, expect, it } from 'vitest';
import { createEditorStore } from '../../src/store/editor-store';
import { parseProject, projectToJson } from '../../src/store/project';

const make = () => {
  const store = createEditorStore({ evaluateDelay: 1, storage: null, undoGrouping: 1000 });
  store.getState().loadExample('html'); // documentSource-1 → selector-2 → snippet-3 → output-4
  return { store, s: () => store.getState() };
};

const highlighted = (s: ReturnType<ReturnType<typeof make>['s']>) => s.graph.nodes.filter((n) => n.highlighted).map((n) => n.id);

describe('highlighted nodes', () => {
  it('highlights and un-highlights nodes, each change one undo step', () => {
    const { store, s } = make();
    s().setHighlighted(['selector-2', 'snippet-3'], true);
    expect(highlighted(s())).toEqual(['selector-2', 'snippet-3']);
    s().setHighlighted(['selector-2'], false);
    expect(highlighted(s())).toEqual(['snippet-3']);
    // Taking it off leaves no `highlighted: false` behind.
    expect('highlighted' in s().graph.nodes.find((n) => n.id === 'selector-2')!).toBe(false);
    store.temporal.getState().undo();
    expect(highlighted(s())).toEqual(['selector-2', 'snippet-3']);
    store.temporal.getState().undo();
    expect(highlighted(s())).toEqual([]);
  });

  it('toggles: highlights all unless all already are', () => {
    const { s } = make();
    s().toggleHighlighted(['selector-2']);
    s().toggleHighlighted(['selector-2', 'output-4']); // not all: highlight both
    expect(highlighted(s())).toEqual(['selector-2', 'output-4']);
    s().toggleHighlighted(['selector-2', 'output-4']); // all: take it off
    expect(highlighted(s())).toEqual([]);
  });

  it('never re-runs the graph and keeps groups and notes', async () => {
    const { s } = make();
    s().groupNodes(['selector-2', 'snippet-3']);
    s().addNote({ x: 0, y: 0 }, 'Hi');
    await s().whenIdle();
    const before = s().results;
    s().setHighlighted(['selector-2'], true);
    await s().whenIdle();
    expect(s().results).toBe(before);
    expect(s().graph.groups).toHaveLength(1);
    expect(s().graph.notes).toHaveLength(1);
  });

  it('is saved in project files; anything but true is dropped on load', () => {
    const { s } = make();
    s().setHighlighted(['snippet-3'], true);
    const json = JSON.parse(projectToJson({ graph: s().graph, files: s().files, library: s().library }));
    expect(json.graph.nodes.find((n: { id: string }) => n.id === 'snippet-3').highlighted).toBe(true);
    json.graph.nodes.find((n: { id: string }) => n.id === 'selector-2').highlighted = 'yes';
    const parsed = parseProject(JSON.stringify(json));
    expect(parsed.project.graph.nodes.filter((n) => n.highlighted).map((n) => n.id)).toEqual(['snippet-3']);
    expect('highlighted' in parsed.project.graph.nodes.find((n) => n.id === 'selector-2')!).toBe(false);
  });
});
