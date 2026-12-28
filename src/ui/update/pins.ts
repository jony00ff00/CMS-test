// Places picked for an update's changes (by hand in the preview, a string of the page's code, or Claude's suggestions
// accepted): written into the graph as Selectors on the page and pins on the node, one undo step.
import { addPins, pageCodeStrings, removePin, type CmsDocument, type MatchSuggestion, type PinPlace, type Selection, type UpdateChange } from '../../engine';
import { editorStore, type EditorState } from '../../store/editor-store';

/** Changes the node could not place (and that a place can be picked for). */
export const UNPLACED = new Set(['not-found', 'low-confidence', 'conflict']);
export const unplaced = (report: UpdateChange[] | undefined) => (report ?? []).filter((c) => c.kind !== 'added' && UNPLACED.has(c.status) && c.old);

/** The page as the update node sees it (the document behind a Selector at Page). */
export function updatePage(s: EditorState, nodeId: string): CmsDocument | undefined {
  const edge = s.graph.edges.find((e) => e.target === nodeId && e.targetPort === 'page');
  const value = edge ? s.results[edge.source]?.outputs[edge.sourcePort] : undefined;
  if (!value || typeof value !== 'object') return undefined;
  return (value as Selection).kind === 'selection' ? (value as Selection).document : (value as CmsDocument);
}

const originalOf = (c: UpdateChange) => ({ text: c.old!, ...(c.slide && { slide: c.slide.number }) });

export function pinPlaces(nodeId: string, page: CmsDocument, places: PinPlace[]): string | undefined {
  const state = editorStore.getState();
  const { graph, error } = addPins(state.graph, nodeId, page, places);
  if (error) return error;
  state.applyGraph(graph);
  return undefined;
}

/** The selected text of the page replaced by the change's new version. */
export function pinText(nodeId: string, change: UpdateChange, page: CmsDocument, range: { start: number; end: number; text: string }) {
  return pinPlaces(nodeId, page, [{ change: change.key, original: originalOf(change), target: { kind: 'range', ...range }, via: 'hand' }]);
}

/** A string of the page's code (by its number in `pageCodeStrings`) for the change. */
export function pinCode(nodeId: string, change: UpdateChange, page: CmsDocument, index: number) {
  const c = pageCodeStrings(page)[index];
  if (!c) return 'That string is not in the page’s code any more';
  return pinPlaces(nodeId, page, [{ change: change.key, original: originalOf(change), target: { kind: 'code', text: c.text, occurrence: c.occurrence }, via: 'hand' }]);
}

export function acceptSuggestions(nodeId: string, page: CmsDocument, suggestions: MatchSuggestion[]) {
  return pinPlaces(
    nodeId,
    page,
    suggestions.map((s) => ({ change: s.change, original: s.original, target: s.target, via: 'claude', reason: s.reason, ...(s.replacement !== undefined && { replacement: s.replacement }) })),
  );
}

export function unpin(nodeId: string, pinId: string) {
  const state = editorStore.getState();
  state.applyGraph(removePin(state.graph, nodeId, pinId));
}
