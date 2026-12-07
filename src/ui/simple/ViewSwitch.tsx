import { editorStore, useEditor, type EditorView } from '../../store/editor-store';

const VIEWS: { view: EditorView; label: string; title: string }[] = [
  { view: 'nodes', label: 'Nodes', title: 'The node editor: every step of the project as a node' },
  { view: 'simple', label: 'Simple', title: 'The simple editor: documents, what is added to them, and the pages' },
];

/** "Nodes | Simple": which editor shows. Remembered in this browser. */
export function ViewSwitch() {
  const view = useEditor((s) => s.view);
  return (
    <div className="view-switch" role="group" aria-label="Editor">
      {VIEWS.map((v) => (
        <button key={v.view} type="button" aria-pressed={view === v.view} title={v.title} onClick={() => editorStore.getState().setView(v.view)}>
          {v.label}
        </button>
      ))}
    </div>
  );
}
