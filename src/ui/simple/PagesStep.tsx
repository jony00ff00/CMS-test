import { useEffect, useMemo, useRef, useState } from 'react';
import type { Element, Root } from 'hast';
import { caretTarget, insertionPointAt, INSERT_MARKER_CSS, markInsertionPoint, serialize, storeFile, type CmsDocument, type OutputConfig } from '../../engine';
import { addPage, removePage, setPageOptions } from '../../simple/edit';
import { pageContent, resultFor, type PageProblem, type ProjectSummary, type SimplePage } from '../../simple/model';
import { editorStore, useEditor } from '../../store/editor-store';
import { download } from '../download';
import { BRIDGE_SOURCE, withBridge, type BridgeMessage } from '../preview/bridge';
import { SlideNav, useSlides } from '../preview/SlideNav';
import { pageDocument, StatusDot, useSimple } from './shared';

export function PagesStep({ summary }: { summary: ProjectSummary }) {
  const { pageId, setPageId, goTo, picking } = useSimple();
  const page = summary.pages.find((p) => p.outputId === pageId);
  const [adding, setAdding] = useState(false);
  const [zipping, setZipping] = useState(false);
  const results = useEditor((s) => s.baseResults);

  if (!summary.pages.length) return <p className="simple-empty">No pages yet. A page is made once there is a document.</p>;

  const save = (p: SimplePage) => {
    const c = pageContent(results[p.outputId], p.format);
    if (!p.downloadable || !c) return;
    download(p.fileName, typeof c.content === 'string' ? c.content : new Blob([c.content as BlobPart], { type: c.type }), c.type);
  };

  const saveAll = async () => {
    const ready = summary.pages.filter((p) => p.downloadable);
    if (!ready.length) return;
    setZipping(true);
    try {
      const { default: JSZip } = await import('jszip');
      const zip = new JSZip();
      for (const p of ready) {
        const c = pageContent(results[p.outputId], p.format);
        if (c) zip.file(p.fileName, c.content);
      }
      const blob = await zip.generateAsync({ type: 'blob' });
      const base = commonName(ready.map((p) => p.fileName.replace(/(\.slides|\.edited)?\.(html|json|pptx)$/, ''))) || 'pages';
      download(`${base}-pages.zip`, blob, 'application/zip');
      const left = summary.pages.length - ready.length;
      if (left) editorStore.getState().notify('info', `${left} ${left === 1 ? 'page was' : 'pages were'} left out of the zip: ${summary.pages.filter((p) => !p.downloadable).map((p) => `${p.name} (${p.reason})`).join(', ')}.`);
    } catch (err) {
      editorStore.getState().notify('error', `The zip could not be made: ${(err as Error).message}`);
    } finally {
      setZipping(false);
    }
  };

  const showProblem = (p: PageProblem) => {
    if (p.step === 'advanced') return editorStore.getState().showInNodeEditor(p.nodeId);
    if (p.step === 'additions') {
      const item = /^Item (\d+)/.exec(p.text);
      const rows = summary.additions.filter((a) => a.nodeId === p.nodeId);
      const row = (item && rows.find((a) => a.uses.some((u) => u.status === 'problem' && u.message && p.text.endsWith(u.message.slice(1))))) ?? rows.find((a) => a.status === 'problem') ?? rows[0];
      return goTo('additions', row?.key);
    }
    goTo(p.step, p.nodeId);
  };

  return (
    <div className="pages-step">
      <div className="page-tabs" role="tablist" aria-label="Pages">
        {summary.pages.map((p) => (
          <button key={p.outputId} type="button" role="tab" aria-selected={p.outputId === pageId} onClick={() => setPageId(p.outputId)}>
            <StatusDot status={p.status === 'error' ? 'error' : p.problems.length ? 'problem' : p.status === 'ok' ? 'ok' : 'waiting'} />
            {p.name}
            {p.problems.length > 0 && <span className="problem-count">{p.problems.length}</span>}
          </button>
        ))}
        <button type="button" className="ghost add-page" onClick={() => setAdding(!adding)} aria-expanded={adding}>
          + Add a page
        </button>
      </div>
      {adding && <AddPage summary={summary} onDone={() => setAdding(false)} />}

      {page && (
        <>
          <div className="page-bar">
            <div className="page-file">
              <strong>{page.fileName}</strong>
              <span className="muted small">{{ html: 'Web page', slides: 'Slide show (web page)', json: 'JSON file', pptx: 'PowerPoint deck (.pptx)' }[page.format]}</span>
            </div>
            <button type="button" className="primary" disabled={!page.downloadable} onClick={() => save(page)} title={page.reason}>
              Download
            </button>
            {summary.pages.length > 1 && (
              <button type="button" disabled={zipping || !summary.pages.some((p) => p.downloadable)} onClick={() => void saveAll()}>
                {zipping ? 'Making the zip…' : 'Download all (.zip)'}
              </button>
            )}
          </div>
          {!page.downloadable && page.reason && <p className="small muted">Download is off: {page.reason}.</p>}
          {page.problems.length > 0 && (
            <div className="page-problems" role="alert">
              <strong className="small">
                {page.problems.length === 1 ? '1 problem' : `${page.problems.length} problems`} on this page
              </strong>
              <ul>
                {page.problems.map((p, i) => (
                  <li key={i} className="small">
                    <span className="muted">{p.node}:</span> {p.text}{' '}
                    <button type="button" className="link" onClick={() => showProblem(p)}>
                      {p.step === 'advanced' ? 'Change in node editor' : 'Show'}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {picking && picking.pageId !== page.outputId && (
            <p className="small pick-banner">
              Picking a place in {summary.pages.find((p) => p.outputId === picking.pageId)?.name}.{' '}
              <button type="button" className="link" onClick={() => setPageId(picking.pageId)}>
                Show it
              </button>
            </p>
          )}
          <PagePreview page={page} />
          <div className="page-options small">
            <label className="inline-check">
              <input
                type="checkbox"
                checked={page.strict}
                onChange={(e) => editorStore.getState().applyGraph(setPageOptions(editorStore.getState().graph, page.outputId, { strict: e.target.checked } as Partial<OutputConfig>))}
              />
              Don’t download while there are problems
            </label>
            <DeckFormat page={page} />
            {summary.pages.length > 1 && (
              <button
                type="button"
                className="link danger"
                onClick={() =>
                  window.confirm(`Remove the page “${page.name}”? What was added only to it goes too.`) &&
                  editorStore.getState().applyGraph(removePage(editorStore.getState().graph, page.outputId))
                }
              >
                Remove this page
              </button>
            )}
            <button type="button" className="link" onClick={() => editorStore.getState().showInNodeEditor(page.outputId)}>
              Change in node editor
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function AddPage({ summary, onDone }: { summary: ProjectSummary; onDone(): void }) {
  const { setPageId } = useSimple();
  const [name, setName] = useState('');
  const [from, setFrom] = useState(summary.pages[0]?.outputId ?? '');
  const add = () => {
    const state = editorStore.getState();
    const r = addPage(state.graph, name, from);
    if (r.error) return state.notify('error', r.error);
    state.applyGraph(r.graph);
    if (r.outputId) setPageId(r.outputId);
    onDone();
  };
  return (
    <div className="simple-card add-page-form" role="group" aria-label="Add a page">
      <label className="field">
        <span className="small">Name of the new page</span>
        <input type="text" value={name} placeholder="e.g. Newsletter" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
      </label>
      <label className="field">
        <span className="small">Starts as a copy of</span>
        <select value={from} onChange={(e) => setFrom(e.target.value)}>
          {summary.pages.map((p) => (
            <option key={p.outputId} value={p.outputId}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <p className="muted small">Then choose, in step 2, what is added to it: each page can have its own pictures and videos.</p>
      <div className="card-actions">
        <button type="button" className="primary" disabled={!name.trim()} onClick={add}>
          Add page
        </button>
        <button type="button" className="ghost" onClick={onDone}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** What the names start with ("garden-year" for "garden-year" and "garden-year-interactive"). */
function commonName(names: string[]): string {
  let prefix = names[0] ?? '';
  for (const n of names) while (!n.startsWith(prefix)) prefix = prefix.slice(0, -1);
  return prefix.replace(/[-_. ]+$/, '');
}

function withoutScripts(doc: CmsDocument): CmsDocument {
  const strip = <T extends Root | Element>(node: T): T => ({
    ...node,
    children: node.children
      .filter((c) => !(c.type === 'element' && c.tagName === 'script'))
      .map((c) => (c.type === 'element' ? strip(c) : c)),
  }) as T;
  return { ...doc, tree: strip(doc.tree), meta: { ...doc.meta, snippetAssets: doc.meta.snippetAssets?.map((a) => ({ ...a, js: undefined })) } };
}

/** The page as it will be downloaded; while picking a place, its document with the bridge, so clicks report where. */
function PagePreview({ page }: { page: SimplePage }) {
  const { picking, win } = useSimple();
  const pickingHere = picking?.pageId === page.outputId ? picking : undefined;
  const html = useEditor((s) => {
    const r = s.baseResults[page.outputId] ?? resultFor({ base: s.baseResults, variants: s.variantResults }, page.outputId, page.variant);
    return typeof r?.outputs.html === 'string' ? r.outputs.html : undefined;
  });
  const doc = useEditor((s) => (pickingHere ? pageDocument(s, page.outputId) : undefined));
  const [pickPage, setPickPage] = useState<string>();
  const [caret, setCaret] = useState<{ offset: number; x: number; y: number; name: string }>();
  const iframe = useRef<HTMLIFrameElement>(null);
  const { slides, goToSlide, reset: resetSlides } = useSlides(iframe, win);

  useEffect(() => {
    setCaret(undefined);
    if (!pickingHere || !doc) {
      setPickPage(undefined);
      return;
    }
    let cancelled = false;
    (async () => {
      // Without its scripts: a script may move the text where clicks cannot reach it (e.g. into a shadow root). The text
      // index skips scripts, so offsets stay the same.
      const plain = withoutScripts(doc);
      const marked = pickingHere.point ? await markInsertionPoint(plain, { mode: 'point', point: pickingHere.point }, false) : plain;
      return withBridge(serialize(marked, { fullDocument: true, inlineAssets: true }), INSERT_MARKER_CSS);
    })()
      .then((h) => !cancelled && setPickPage(h))
      .catch((err: Error) => !cancelled && editorStore.getState().notify('error', `Preview: ${err.message}`));
    return () => {
      cancelled = true;
    };
  }, [pickingHere?.point, doc, !!pickingHere]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!pickingHere) return;
    const onMessage = (e: MessageEvent) => {
      if (e.source !== iframe.current?.contentWindow) return;
      const msg = e.data as BridgeMessage;
      if (msg?.source !== BRIDGE_SOURCE || msg.type !== 'caret' || !doc) return;
      const target = caretTarget(doc, msg.offset);
      if (!target) return;
      setCaret({ offset: msg.offset, x: msg.rect.x, y: msg.rect.y + msg.rect.height, name: target.name });
    };
    win.addEventListener('message', onMessage);
    return () => win.removeEventListener('message', onMessage);
  }, [pickingHere, doc, win]);

  const choose = (choice: 'cursor' | 'before' | 'after') => {
    if (!caret || !doc || !pickingHere) return;
    const point = insertionPointAt(doc, caret.offset, choice);
    setCaret(undefined);
    if (point) pickingHere.onPick(point);
  };

  // The page as downloaded, plus the bridge (only here, not in the download), so it can say which slide is in view.
  const shown = useMemo(() => (html === undefined ? undefined : withBridge(html)), [html]);
  const srcDoc = pickingHere ? pickPage : shown;
  useEffect(resetSlides, [srcDoc, resetSlides]);
  return (
    <div className={`page-preview${pickingHere ? ' picking' : ''}`}>
      {pickingHere && <p className="pick-banner small">Click in the page where it goes.</p>}
      {srcDoc ? (
        // allow-scripts without allow-same-origin: the page's scripts run, but cannot reach the editor.
        <div className="preview-frame">
          <iframe ref={iframe} title={`Page preview: ${page.name}`} sandbox="allow-scripts" srcDoc={srcDoc} />
          {slides && <SlideNav slides={slides} onGo={goToSlide} />}
        </div>
      ) : (
        <div className="preview-empty muted">{page.message ?? 'Nothing to show yet.'}</div>
      )}
      {caret && (
        <div className="selection-actions page-pick-actions" role="dialog" aria-label="Place here" style={{ left: Math.max(8, Math.min(caret.x, 260)), top: caret.y + 40 }}>
          <span className="quote">Put it</span>
          <button type="button" onClick={() => choose('cursor')}>
            At the cursor
          </button>
          <button type="button" onClick={() => choose('before')}>
            Before this {caret.name}
          </button>
          <button type="button" onClick={() => choose('after')}>
            After this {caret.name}
          </button>
          <button type="button" className="ghost" aria-label="Cancel" onClick={() => setCaret(undefined)}>
            ✕
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Save as a web page, a slide show or a PowerPoint deck: written back into the deck a page came from (full slides),
 * or a new deck in a slide template's design (any page).
 */
function DeckFormat({ page }: { page: SimplePage }) {
  const deck = useEditor((s) => {
    const doc = s.baseResults[page.outputId]?.outputs.document as CmsDocument | undefined;
    return doc?.meta.pptx ? (doc.meta.pptx.mode ?? 'slides') : undefined;
  });
  const template = useEditor((s) => (s.graph.nodes.find((n) => n.id === page.outputId)?.config as OutputConfig | undefined)?.template);
  const set = (patch: Partial<OutputConfig>) => editorStore.getState().applyGraph(setPageOptions(editorStore.getState().graph, page.outputId, patch));
  const value = page.format === 'pptx' && (template || deck !== 'slides') ? 'template' : page.format;
  const chooseTemplate = async (file: File) => {
    const stored = storeFile(file.name, new Uint8Array(await file.arrayBuffer()));
    const state = editorStore.getState();
    state.applyGraph(setPageOptions(state.graph, page.outputId, { format: 'pptx', template: { fileId: stored.id, name: file.name } }), [stored]);
  };
  return (
    <>
      <label className="slides-field">
        Save as
        <select
          aria-label="Save as"
          value={value}
          onChange={(e) => {
            const v = e.target.value;
            if (v === 'template') set({ format: 'pptx' });
            else set({ format: v as OutputConfig['format'], template: undefined });
          }}
        >
          <option value="html">Web page</option>
          <option value="slides">Slide show (web page)</option>
          {deck && (
            <option value="pptx" disabled={deck !== 'slides'}>
              PowerPoint: the same deck with the changes{deck !== 'slides' ? ' (needs full slides)' : ''}
            </option>
          )}
          <option value="template">PowerPoint: a new deck from a slide template</option>
        </select>
      </label>
      {value === 'template' && (
        <label className="button small-button">
          {template ? `Template: ${template.name ?? 'template.pptx'} (change…)` : 'Choose a slide template…'}
          <input
            type="file"
            className="visually-hidden"
            aria-label="Slide template"
            accept=".pptx,.potx"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void chooseTemplate(file);
            }}
          />
        </label>
      )}
    </>
  );
}
