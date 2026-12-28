import type { ReactNode } from 'react';
import { DEFAULT_MIN_CONFIDENCE, wordDiff, type GraphNode, type UpdateChange, type UpdateDecision, type UpdateNodeConfig, type UpdateStatus } from '../../engine';
import { editorStore, useEditor } from '../../store/editor-store';
import { CheckboxField, SelectField } from './fields';

const STATUS_WORDS: Record<UpdateStatus, string> = {
  applied: 'Done',
  'not-found': 'Not found',
  'low-confidence': 'Not sure',
  conflict: 'Worded differently',
  'not-placed': 'Not added',
  'not-in-page': 'Not in the page',
  skipped: 'Skipped',
};
const PROBLEM: UpdateStatus[] = ['not-found', 'low-confidence', 'conflict', 'not-placed'];
const KIND_WORDS = { changed: 'Changed', removed: 'Removed', added: 'New' };

/** "Update from new version": its options and what it did with each difference between the two versions. */
export function UpdateEditor({ node }: { node: GraphNode }) {
  const config = node.config as UpdateNodeConfig;
  const inputs = useEditor((s) => ['page', 'original', 'updated'].filter((p) => !s.graph.edges.some((e) => e.target === node.id && e.targetPort === p)).join(','));
  const result = useEditor((s) => s.results[node.id]);
  const picking = useEditor((s) => (s.updatePick?.nodeId === node.id ? s.updatePick.key : undefined));
  const report = result?.status === 'ok' ? (result.outputs.report as UpdateChange[] | undefined) : undefined;
  const info = result?.info as { found?: number; foundInCode?: number; units?: number; unchanged?: number } | undefined;
  const update = (patch: Partial<UpdateNodeConfig>) => editorStore.getState().updateConfig<UpdateNodeConfig>(node.id, (c) => ({ ...c, ...patch }));
  const decide = (key: string, decision: UpdateDecision | undefined) =>
    editorStore.getState().updateConfig<UpdateNodeConfig>(node.id, (c) => {
      const decisions = { ...c.decisions };
      if (decision) decisions[key] = decision;
      else delete decisions[key];
      const { decisions: _old, ...rest } = c;
      return Object.keys(decisions).length ? { ...rest, decisions } : rest;
    });
  const missing = inputs ? inputs.split(',') : [];
  const NAMES: Record<string, string> = { page: 'Page', original: 'Original', updated: 'New version' };

  return (
    <>
      <p className="muted small">
        Compares the <strong>Original</strong> with the <strong>New version</strong> (e.g. two versions of a deck) and
        makes the same changes in the <strong>Page</strong>, a page made by hand from the original. Only the changed
        words are touched: the page’s own markup, scripts and extra text stay as they are. Each input also takes a
        Selector: at <strong>Page</strong>, only what it picks is changed; at the versions, only what it picks (e.g. some
        slides) is compared.
      </p>
      {missing.length > 0 && (
        <p className="hint warn-text">
          Connect{' '}
          {missing.map((m, i) => (
            <span key={m}>
              {i > 0 ? (i === missing.length - 1 ? ' and ' : ', ') : ''}
              <strong>{NAMES[m]}</strong>
            </span>
          ))}
          .
        </p>
      )}
      <SelectField
        label="Change the page when the text is found at least"
        value={String(config.minConfidence ?? DEFAULT_MIN_CONFIDENCE)}
        options={[
          { value: '0.7', label: '70% sure' },
          { value: '0.8', label: '80% sure' },
          { value: '0.9', label: '90% sure' },
          { value: '1', label: 'Only the same text' },
        ]}
        onChange={(v) => update({ minConfidence: Number(v) })}
        hint="Text found less surely is listed, not changed (you can apply it anyway)."
      />
      <SelectField
        label="Text removed from the new version"
        value={config.removed ?? 'remove'}
        options={[
          { value: 'remove', label: 'Remove it from the page' },
          { value: 'report', label: 'Only list it' },
        ]}
        onChange={(v) => update({ removed: v })}
      />
      <CheckboxField label="Compare speaker notes too" checked={!!config.includeNotes} onChange={(includeNotes) => update({ includeNotes })} />
      {report && (
        <UpdateReport
          report={report}
          found={info?.found}
          foundInCode={info?.foundInCode}
          units={info?.units}
          unchanged={info?.unchanged}
          decisions={config.decisions ?? {}}
          decide={decide}
          onPick={(c) => editorStore.getState().setUpdatePick(picking === c.key ? undefined : { nodeId: node.id, key: c.key, text: c.new ?? '' })}
          picking={picking}
        />
      )}
    </>
  );
}

/** The list of changes, grouped by slide, with what can be done about each (also used by the Simple view). */
export function UpdateReport(props: {
  report: UpdateChange[];
  found?: number;
  /** Of `found`, how many only in the page's scripts' strings. */
  foundInCode?: number;
  units?: number;
  unchanged?: number;
  decisions: Record<string, UpdateDecision>;
  decide: (key: string, decision: UpdateDecision | undefined) => void;
  /** Pick a place for new text in the preview (where the preview can do it). */
  onPick?: (change: UpdateChange) => void;
  /** The change whose place is being picked. */
  picking?: string;
}) {
  const { report, decisions, decide, onPick, picking } = props;
  const applied = report.filter((c) => c.status === 'applied').length;
  const problems = report.filter((c) => PROBLEM.includes(c.status)).length;
  // Grouped by slide, in order.
  const groups: { slide?: UpdateChange['slide']; changes: UpdateChange[] }[] = [];
  for (const c of report) {
    const last = groups[groups.length - 1];
    if (last && last.slide?.number === c.slide?.number) last.changes.push(c);
    else groups.push({ slide: c.slide, changes: [c] });
  }
  return (
    <section className="update-report" aria-label="Changes">
      <h3>Changes</h3>
      <p className="small">
        {report.length ? (
          <>
            {report.length} difference{report.length === 1 ? '' : 's'}: {applied} made in the page
            {problems ? <span className="warn-text">, {problems} need{problems === 1 ? 's' : ''} you</span> : null}.
          </>
        ) : (
          'The two versions have the same text.'
        )}{' '}
        {typeof props.found === 'number' && props.units ? (
          <span className="muted">
            {props.found} of the original’s {props.units} pieces of text were recognised in the page
            {props.foundInCode ? `, ${props.foundInCode} of them in its code (text a script writes)` : ''}.
          </span>
        ) : null}
      </p>
      {groups.map((g, gi) => (
        <div key={gi} className="update-group">
          {g.slide && (
            <h4>
              Slide {g.slide.number}
              {g.slide.title ? ` · ${g.slide.title}` : ''}
            </h4>
          )}
          <ul className="update-changes">
            {g.changes.map((c) => {
              const problem = PROBLEM.includes(c.status);
              return (
                <li key={c.key} className={`update-change status-${c.status}`}>
                  <span className={`status-dot ${problem ? 'status-problem' : c.status === 'applied' ? 'status-ok' : ''}`} aria-hidden />
                  <div className="update-change-body">
                    <div className="update-change-head">
                      <strong>{KIND_WORDS[c.kind]}</strong>
                      <span className={problem ? 'warn-text' : 'muted'}>{STATUS_WORDS[c.status]}</span>
                    </div>
                    <p className="update-text">{changeText(c)}</p>
                    {c.message !== 'Changed' && c.message !== 'Removed' && <p className="small muted">{c.message}</p>}
                    <ChangeActions change={c} decision={decisions[c.key]} decide={decide} onPick={onPick} picking={picking === c.key} />
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </section>
  );
}

function ChangeActions(props: {
  change: UpdateChange;
  decision?: UpdateDecision;
  decide: (key: string, decision: UpdateDecision | undefined) => void;
  onPick?: (change: UpdateChange) => void;
  picking: boolean;
}) {
  const { change: c, decision, decide, onPick, picking } = props;
  const added = c.kind === 'added';
  if (picking) {
    return (
      <div className="button-row">
        <span className="small warn-text">Click in the preview where it should go…</span>
        <button type="button" onClick={() => onPick?.(c)}>
          Cancel
        </button>
      </div>
    );
  }
  if (decision) {
    const undo = decision.action === 'skip' ? (added ? 'Undo leave out' : 'Undo skip') : decision.action === 'apply' ? 'Undo apply anyway' : 'Undo place';
    return (
      <div className="button-row">
        {decision.action === 'place' && onPick && (
          <button type="button" onClick={() => onPick(c)}>
            Pick again
          </button>
        )}
        <button type="button" onClick={() => decide(c.key, undefined)}>
          {undo}
        </button>
      </div>
    );
  }
  if (c.status === 'not-in-page' || c.status === 'skipped') return null;
  return (
    <div className="button-row">
      {added && onPick && (
        <button type="button" onClick={() => onPick(c)} title="Click in the preview where this text should go">
          {c.status === 'applied' ? 'Move' : 'Pick a place'}
        </button>
      )}
      {(c.status === 'low-confidence' || c.status === 'conflict') && (
        <button type="button" onClick={() => decide(c.key, { action: 'apply' })} title="Change the page where the text was found">
          Apply anyway
        </button>
      )}
      <button type="button" className={c.status === 'applied' ? 'ghost' : undefined} onClick={() => decide(c.key, { action: 'skip' })} title={added ? 'Leave it out of the page' : 'Leave the page as it is here'}>
        {added ? 'Leave out' : 'Skip'}
      </button>
    </div>
  );
}

/** The old text with the changed words struck out and the new ones after them. */
function changeText(c: UpdateChange): ReactNode {
  if (c.kind === 'added') return <ins>{c.new}</ins>;
  if (c.kind === 'removed') return <del>{c.old}</del>;
  const old = c.old ?? '';
  const parts: ReactNode[] = [];
  let at = 0;
  wordDiff(old, c.new ?? '').forEach((op, i) => {
    parts.push(old.slice(at, op.start));
    if (op.end > op.start) parts.push(<del key={`d${i}`}>{old.slice(op.start, op.end)}</del>);
    if (op.text) parts.push(<ins key={`i${i}`}>{op.text}</ins>);
    at = op.end;
  });
  parts.push(old.slice(at));
  return parts;
}
