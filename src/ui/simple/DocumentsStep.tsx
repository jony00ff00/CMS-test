import { useState } from 'react';
import { PPTX_CONTENT_MODES, PPTX_LAYOUTS, suggestFillRows, type CmsDocument, type DocumentSourceConfig, type PptxContentMode, type PptxLayout } from '../../engine';
import { addDocument, removeDocument, replaceDocumentFile, setDocumentOptions, setFillRows, setPptxLayout, setPptxMode } from '../../simple/edit';
import { pptxSettingsFor } from '../pptx-mode';
import type { DocKind, ProjectSummary, SimpleDocument } from '../../simple/model';
import { editorStore, useEditor, type EditorState } from '../../store/editor-store';
import { readDocument, StatusDot, useSimple } from './shared';

const KIND_LABELS: Record<DocKind, string> = { html: 'HTML', docx: 'Word', pptx: 'PowerPoint', json: 'JSON', other: 'File' };
const ACCEPT = '.html,.htm,.docx,.pptx,.json';

export function DocumentsStep({ summary }: { summary: ProjectSummary }) {
  // `doc`: the document the input is in (the Simple view may be in its own window): the dialog opens there.
  const add = async (file: File | undefined, doc: Document) => {
    if (!file) return;
    const stored = await readDocument(file);
    if (!stored) return editorStore.getState().notify('error', `${file.name} is not a document this editor reads (.html, .docx, .pptx or .json).`);
    const pptx = await pptxSettingsFor(file.name, doc);
    if (!pptx) return;
    const state = editorStore.getState();
    const added = addDocument(state.graph, stored);
    state.applyGraph(pptx.content ? setPptxMode(added.graph, added.nodeId, pptx.content) : added.graph, [stored]);
  };
  return (
    <>
      {summary.documents.length === 0 && <p className="simple-empty">No documents yet. Add the document the page is made from.</p>}
      <ul className="simple-list">
        {summary.documents.map((d) => (
          <DocumentCard key={d.nodeId} doc={d} />
        ))}
      </ul>
      {summary.fill && <FillSummaryView summary={summary} />}
      <label className="button-like add-button">
        + Add document…
        <input type="file" className="visually-hidden" aria-label="Add document" accept={ACCEPT} onChange={(e) => void add(e.target.files?.[0], e.target.ownerDocument)} />
      </label>
      {summary.documents.length > 0 && <p className="muted small">A document added here goes at the end of every page.</p>}
    </>
  );
}

function DocumentCard({ doc }: { doc: SimpleDocument }) {
  const { marked } = useSimple();
  const [showWarnings, setShowWarnings] = useState(false);
  const replace = async (file: File | undefined, owner: Document) => {
    if (!file) return;
    const stored = await readDocument(file);
    if (!stored) return editorStore.getState().notify('error', `${file.name} is not a document this editor reads (.html, .docx, .pptx or .json).`);
    const pptx = await pptxSettingsFor(file.name, owner);
    if (!pptx) return;
    const state = editorStore.getState();
    const replaced = replaceDocumentFile(state.graph, doc.nodeId, stored, state.files);
    state.applyGraph(/\.pptx$/i.test(file.name) ? setPptxMode(replaced, doc.nodeId, pptx.content) : replaced, [stored]);
  };
  const remove = () => {
    if (!window.confirm(`Remove “${doc.name}” from the project? Pages made from it will be empty until another document is chosen.`)) return;
    const state = editorStore.getState();
    state.applyGraph(removeDocument(state.graph, doc.nodeId));
  };
  const options = (patch: Partial<DocumentSourceConfig>) => {
    const state = editorStore.getState();
    state.applyGraph(setDocumentOptions(state.graph, doc.nodeId, patch));
  };
  const status = doc.status === 'ok' ? (doc.warnings.length ? 'warning' : 'ok') : doc.status;

  return (
    <li className={`simple-card document-card${marked === doc.nodeId ? ' marked' : ''}`} aria-label={doc.name}>
      <div className="card-main">
        <span className={`kind-badge kind-${doc.kind}`} aria-hidden>
          {KIND_LABELS[doc.kind]}
        </span>
        <div className="card-text">
          <strong>{doc.name}</strong>
          <span className="muted small">
            {doc.fileName ?? 'No file chosen'} · <span className="role">{doc.role}</span>
          </span>
          {doc.status === 'error' && <span className="error-text small">{doc.message}</span>}
          {doc.status === 'waiting' && doc.message && <span className="muted small">{doc.message}</span>}
        </div>
        <StatusDot status={status} />
      </div>

      {doc.kind === 'html' && (
        <label className="inline-check small">
          <input type="checkbox" checked={!!doc.config.html?.keepCode} onChange={(e) => options({ html: { ...doc.config.html, keepCode: e.target.checked } })} />
          Keep its scripts and styles (code you trust)
        </label>
      )}
      {doc.kind === 'pptx' && (
        <div className="card-options small">
          <label className="slides-field">
            Bring in
            <select
              aria-label="Bring in"
              value={doc.config.pptx?.content ?? 'slides'}
              onChange={(e) => {
                const state = editorStore.getState();
                state.applyGraph(setPptxMode(state.graph, doc.nodeId, e.target.value as PptxContentMode));
              }}
            >
              {PPTX_CONTENT_MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
          {(doc.config.pptx?.content ?? 'slides') === 'slides' && (
            <label className="slides-field">
              Show
              <select
                aria-label="Show slides"
                value={doc.config.pptx?.layout ?? 'flow'}
                onChange={(e) => {
                  const state = editorStore.getState();
                  state.applyGraph(setPptxLayout(state.graph, doc.nodeId, e.target.value as PptxLayout));
                }}
              >
                {PPTX_LAYOUTS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="inline-check">
            <input type="checkbox" checked={doc.config.pptx?.includeNotes ?? true} onChange={(e) => options({ pptx: { ...doc.config.pptx, includeNotes: e.target.checked } })} />
            Speaker notes
          </label>
          <label className="inline-check">
            <input type="checkbox" checked={!!doc.config.pptx?.includeHidden} onChange={(e) => options({ pptx: { ...doc.config.pptx, includeHidden: e.target.checked } })} />
            Hidden slides
          </label>
          <label className="slides-field">
            Which slides
            <input
              type="text"
              placeholder="All"
              defaultValue={doc.config.pptx?.slides ?? ''}
              onBlur={(e) => e.target.value !== (doc.config.pptx?.slides ?? '') && options({ pptx: { ...doc.config.pptx, slides: e.target.value || undefined } })}
            />
          </label>
        </div>
      )}
      {doc.kind === 'docx' && !!doc.config.docx?.styleMap?.length && (
        <p className="muted small">
          Word styles used: {doc.config.docx.styleMap.map((r) => /style-name='([^']+)'/.exec(r)?.[1] ?? r).join(', ')}
        </p>
      )}
      {doc.kind === 'json' && doc.config.json && (
        <p className="muted small">{doc.config.json.mode === 'template' ? 'Read with a template' : `${doc.config.json.fields?.length ?? 0} fields read`}</p>
      )}
      {doc.warnings.length > 0 && (
        <div className="small">
          <button type="button" className="link" onClick={() => setShowWarnings(!showWarnings)} aria-expanded={showWarnings}>
            {doc.warnings.length} {doc.warnings.length === 1 ? 'note' : 'notes'} from reading it
          </button>
          {showWarnings && (
            <ul className="warning-list">
              {doc.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="card-actions">
        <label className="button-like small-button">
          Replace file…
          <input type="file" className="visually-hidden" aria-label={`Replace ${doc.name}`} accept={ACCEPT} onChange={(e) => void replace(e.target.files?.[0], e.target.ownerDocument)} />
        </label>
        <button type="button" className="ghost small-button danger" onClick={remove}>
          Remove
        </button>
        <button type="button" className="link small" onClick={() => editorStore.getState().showInNodeEditor(doc.nodeId)}>
          Change in node editor
        </button>
      </div>
    </li>
  );
}

/** How the text fills the page code (a Fill template node), row by row. */
function FillSummaryView({ summary }: { summary: ProjectSummary }) {
  const fill = summary.fill!;
  const of = (port: string) => (s: EditorState) => {
    const e = s.graph.edges.find((x) => x.target === fill.nodeId && x.targetPort === port);
    return e ? (s.baseResults[e.source]?.outputs[e.sourcePort] as CmsDocument | undefined) : undefined;
  };
  const inputs = { template: useEditor(of('template')), content: useEditor(of('content')) };
  const match = () => {
    if (!inputs.template || !inputs.content) return;
    const rows = suggestFillRows(inputs.template, inputs.content);
    const state = editorStore.getState();
    if (!rows.length) return state.notify('info', 'No names match: give the text’s styles the same names as the page code’s classes, or set the slots in the node editor.');
    state.applyGraph(setFillRows(state.graph, fill.nodeId, rows));
  };
  return (
    <div className="fill-summary">
      <h3>How the text fills the page code</h3>
      {fill.rows.length === 0 ? (
        <p className="small">
          Nothing is filled yet.{' '}
          <button type="button" onClick={match} disabled={!inputs.template || !inputs.content}>
            Match by name
          </button>
        </p>
      ) : (
        <table className="fill-table small">
          <tbody>
            {fill.rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <StatusDot status={r.status} />
                </td>
                <th scope="row">{r.label}</th>
                <td className={r.status === 'problem' ? 'error-text' : 'muted'}>{r.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <button type="button" className="link small" onClick={() => editorStore.getState().showInNodeEditor(fill.nodeId)}>
        Change in node editor
      </button>
    </div>
  );
}
