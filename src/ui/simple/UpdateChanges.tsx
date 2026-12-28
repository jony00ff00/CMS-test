// The Simple view's part for "Update from new version": the changes made in the page from the new version, what needs
// the user (skip, apply anyway, pick a place), and "Make this the new baseline" for the next version.
import { serialize, storeFile, type CmsDocument } from '../../engine';
import { documentSourceInto, type ProjectSummary, type UpdateSummary } from '../../simple/model';
import { makeNewBaseline, setUpdateDecision } from '../../simple/edit';
import { editorStore } from '../../store/editor-store';
import { UpdateReport } from '../inspector/UpdateEditor';
import { useSimple } from './shared';

export function UpdateChanges({ update, summary }: { update: UpdateSummary; summary: ProjectSummary }) {
  const { picking, setPicking, setPageId, goTo } = useSimple();
  const state = () => editorStore.getState();
  const page = update.pageIds[0];
  const pickingKey = picking?.updateKey;

  const decide = (key: string, decision: Parameters<typeof setUpdateDecision>[3]) => state().applyGraph(setUpdateDecision(state().graph, update.nodeId, key, decision));
  const pick = (key: string) => {
    if (!page) return;
    if (pickingKey === key) return setPicking(undefined);
    setPageId(page);
    goTo('pages');
    const point = update.decisions[key]?.point;
    setPicking({
      pageId: page,
      point,
      updateKey: key,
      onPick: (p) => {
        decide(key, { action: 'place', point: p });
        setPicking(undefined);
      },
    });
  };

  const baseline = () => {
    const s = state();
    const result = s.baseResults[update.nodeId];
    const doc = result?.status === 'ok' ? (result.outputs.document as CmsDocument) : undefined;
    const pageSource = documentSourceInto(s.graph, update.nodeId, 'page');
    const pageDoc = summary.documents.find((d) => d.nodeId === pageSource?.id);
    if (!doc || !pageDoc) return;
    const file = storeFile(pageDoc.fileName ?? 'page.html', serialize(doc, { fullDocument: true, inlineAssets: true }));
    const graph = makeNewBaseline(s.graph, update.nodeId, file);
    if (!graph) return;
    s.applyGraph(graph, [file]);
    s.notify('info', 'The updated page is now the page, and the new version the original. Replace the new version when the next one comes.');
  };

  return (
    <section className="simple-update" aria-label="Changes from the new version">
      <header className="simple-update-head">
        <h3>Changes from the new version</h3>
        <button type="button" className="link" onClick={() => state().showInNodeEditor(update.nodeId)}>
          Change in node editor
        </button>
      </header>
      {update.message ? (
        <p className="muted small">{update.message}</p>
      ) : (
        <>
          <UpdateReport
            report={update.changes}
            found={update.found}
            foundInCode={update.foundInCode}
            units={update.units}
            decisions={update.decisions}
            decide={decide}
            onPick={page ? (c) => pick(c.key) : undefined}
            picking={pickingKey}
          />
          {update.changes.length > 0 && (
            <div className="button-row">
              <button
                type="button"
                disabled={update.problems > 0}
                onClick={baseline}
                title={
                  update.problems
                    ? 'First deal with the changes that need you'
                    : 'Use the updated page as the page and the new version as the original, ready for the next version'
                }
              >
                Make this the new baseline
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
