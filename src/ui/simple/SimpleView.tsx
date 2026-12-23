// The Simple view: the same project without nodes, as three steps: the documents, what is added to them, and the
// pages that come out (preview and download). Every change goes into the graph, so the node editor shows it too.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { progressOf, type SimpleStep } from '../../simple/model';
import { setPptxMode, startOneDocument, startTextIntoCode, startUpdateFromVersion } from '../../simple/edit';
import { pptxSettingsFor } from '../pptx-mode';
import { editorStore, useEditor } from '../../store/editor-store';
import { ExampleButtons } from '../canvas/Canvas';
import { ProjectToolbar } from '../canvas/ProjectToolbar';
import { AdditionsStep } from './AdditionsStep';
import { DocumentsStep } from './DocumentsStep';
import { PagesStep } from './PagesStep';
import { readDocument, SimpleContext, useSummary, type Picking, type SimpleContextValue } from './shared';
import { ViewSwitch } from './ViewSwitch';

const STEPS: { step: SimpleStep; title: string; hint: string }[] = [
  { step: 'documents', title: 'Documents', hint: 'What the page is made from' },
  { step: 'additions', title: 'Additions', hint: 'Pictures, videos and other elements added to it' },
  { step: 'pages', title: 'Pages', hint: 'Preview and download' },
];

export interface SimpleViewProps {
  /** Set when the view is in its own window: shows "Back to the editor window" instead of the switch. */
  inWindow?: Window;
  onOpenWindow?: () => void;
  onCloseWindow?: () => void;
}

export function SimpleView({ inWindow, onOpenWindow, onCloseWindow }: SimpleViewProps) {
  const summary = useSummary();
  const empty = useEditor((s) => s.graph.nodes.length === 0);
  const evaluating = useEditor((s) => s.evaluating);
  const [pageId, setPageId] = useState<string>();
  const [picking, setPicking] = useState<Picking>();
  const [marked, setMarked] = useState<string>();
  const root = useRef<HTMLDivElement>(null);
  const win = inWindow ?? window;

  const goTo = useCallback(
    (step: SimpleStep, key?: string) => {
      const el = root.current?.querySelector(`#simple-${step}`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setMarked(key);
      if (key) win.setTimeout(() => setMarked((m) => (m === key ? undefined : m)), 2400);
    },
    [win],
  );

  // The page shown follows the pages there are.
  const shown = summary.pages.some((p) => p.outputId === pageId) ? pageId : summary.pages[0]?.outputId;
  useEffect(() => {
    if (picking && !summary.pages.some((p) => p.outputId === picking.pageId)) setPicking(undefined);
  }, [picking, summary.pages]);

  const context = useMemo<SimpleContextValue>(
    () => ({ pageId: shown, setPageId, picking, setPicking, goTo, marked, win }),
    [shown, picking, goTo, marked, win],
  );
  const progress = progressOf(summary);

  return (
    <SimpleContext.Provider value={context}>
      <div className="simple-view" ref={root}>
        <header className="simple-header">
          <h1>Node CMS</h1>
          {inWindow ? (
            <button type="button" onClick={onCloseWindow}>
              Back to the editor window
            </button>
          ) : (
            <>
              <ViewSwitch />
              {onOpenWindow && (
                <button type="button" className="ghost" onClick={onOpenWindow} title="Show the simple view in its own window, next to the node editor">
                  Open in new window
                </button>
              )}
            </>
          )}
          {evaluating && (
            <span className="running" role="status">
              Running…
            </span>
          )}
          <div className="simple-header-end">
            <ProjectToolbar />
          </div>
        </header>

        {empty ? (
          <StartFrom />
        ) : (
          <>
            <ol className="simple-progress" aria-label="Steps">
              {STEPS.map((s, i) => (
                <li key={s.step} className={`progress-${progress[s.step]}`}>
                  <button type="button" className="ghost" onClick={() => goTo(s.step)}>
                    <span className="step-number" aria-hidden>
                      {progress[s.step] === 'done' ? '✓' : progress[s.step] === 'attention' ? '!' : i + 1}
                    </span>
                    <span>
                      <strong>{s.title}</strong>
                      <span className="muted small">{s.hint}</span>
                    </span>
                    <span className="visually-hidden">
                      {progress[s.step] === 'done' ? ' (done)' : progress[s.step] === 'attention' ? ' (needs attention)' : ' (to do)'}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
            <div className="simple-body">
              <div className="simple-column">
                <Step n={1} step="documents" title="Documents" hint="The original documents the page is made from.">
                  <DocumentsStep summary={summary} />
                </Step>
                <Step n={2} step="additions" title="Additions" hint="Pictures, videos, text and other elements added to the documents.">
                  <AdditionsStep summary={summary} />
                </Step>
              </div>
              <div className="simple-column simple-pages-column">
                <Step n={3} step="pages" title="Pages" hint="What comes out: preview each page and download it.">
                  <PagesStep summary={summary} />
                </Step>
              </div>
            </div>
          </>
        )}
      </div>
    </SimpleContext.Provider>
  );
}

function Step({ n, step, title, hint, children }: { n: number; step: SimpleStep; title: string; hint: string; children: ReactNode }) {
  return (
    <section className="simple-step" id={`simple-${step}`} aria-labelledby={`simple-${step}-title`}>
      <header>
        <span className="step-number" aria-hidden>
          {n}
        </span>
        <div>
          <h2 id={`simple-${step}-title`}>
            {title}
          </h2>
          <p className="muted small">{hint}</p>
        </div>
      </header>
      {children}
    </section>
  );
}

/** An empty project: start from one document, from page code and its text, or from an example. */
function StartFrom() {
  const [code, setCode] = useState<File>();
  const [text, setText] = useState<File>();
  const [versions, setVersions] = useState<{ page?: File; original?: File; updated?: File }>({});
  const notify = (t: string) => editorStore.getState().notify('error', t);

  const one = async (file: File | undefined, owner: Document) => {
    if (!file) return;
    const stored = await readDocument(file);
    if (!stored) return notify(`${file.name} is not a document this editor reads (.html, .docx, .pptx or .json).`);
    const pptx = await pptxSettingsFor(file.name, owner);
    if (!pptx) return;
    const graph = startOneDocument(stored);
    const source = graph.nodes.find((n) => n.type === 'documentSource')!;
    editorStore.getState().applyGraph(pptx.content ? setPptxMode(graph, source.id, pptx.content) : graph, [stored]);
  };

  const two = async () => {
    if (!code || !text) return;
    const [c, t] = await Promise.all([readDocument(code), readDocument(text)]);
    if (!c || c.name.match(/\.(docx|pptx|json)$/i)) return notify('The page code must be an .html file.');
    if (!t) return notify(`${text.name} is not a document this editor reads (.html, .docx, .pptx or .json).`);
    editorStore.getState().applyGraph(startTextIntoCode(c, t), [c, t]);
  };

  const three = async () => {
    const { page, original, updated } = versions;
    if (!page || !original || !updated) return;
    const [p, o, u] = await Promise.all([readDocument(page), readDocument(original), readDocument(updated)]);
    if (!p || p.name.match(/\.(docx|pptx|json)$/i)) return notify('The page must be an .html file.');
    if (!o || !u) return notify('Both versions must be documents this editor reads (.pptx, .docx, .html or .json).');
    editorStore.getState().applyGraph(startUpdateFromVersion(p, o, u), [p, o, u]);
  };

  return (
    <div className="start-from">
      <h2>Start from</h2>
      <div className="start-cards">
        <section className="start-card">
          <h3>One document → pages</h3>
          <p className="muted">A Word, PowerPoint, HTML or JSON document becomes a web page. Then add pictures and videos, and more pages.</p>
          <label className="button-like">
            Choose a document…
            <input type="file" className="visually-hidden" aria-label="Document" accept=".html,.htm,.docx,.pptx,.json" onChange={(e) => void one(e.target.files?.[0], e.target.ownerDocument)} />
          </label>
        </section>
        <section className="start-card">
          <h3>Text into page code</h3>
          <p className="muted">A developer’s HTML page (with its scripts and styles) filled with text written in Word.</p>
          <label className="file-row">
            <span>Page code (.html)</span>
            <input type="file" aria-label="Page code" accept=".html,.htm" onChange={(e) => setCode(e.target.files?.[0])} />
          </label>
          <label className="file-row">
            <span>Text (.docx, .html, …)</span>
            <input type="file" aria-label="Text" accept=".docx,.html,.htm,.pptx,.json" onChange={(e) => setText(e.target.files?.[0])} />
          </label>
          <button type="button" className="primary" disabled={!code || !text} onClick={() => void two()}>
            Start
          </button>
        </section>
        <section className="start-card">
          <h3>Update a page from a new version</h3>
          <p className="muted">A page made by hand from a deck (or a Word file), and that document’s new version: the page gets the same changes.</p>
          <label className="file-row">
            <span>Page made by hand (.html)</span>
            <input type="file" aria-label="Page made by hand" accept=".html,.htm" onChange={(e) => setVersions((v) => ({ ...v, page: e.target.files?.[0] }))} />
          </label>
          <label className="file-row">
            <span>Original (.pptx, .docx, …)</span>
            <input type="file" aria-label="Original version" accept=".pptx,.docx,.html,.htm,.json" onChange={(e) => setVersions((v) => ({ ...v, original: e.target.files?.[0] }))} />
          </label>
          <label className="file-row">
            <span>New version</span>
            <input type="file" aria-label="New version" accept=".pptx,.docx,.html,.htm,.json" onChange={(e) => setVersions((v) => ({ ...v, updated: e.target.files?.[0] }))} />
          </label>
          <button type="button" className="primary" disabled={!versions.page || !versions.original || !versions.updated} onClick={() => void three()}>
            Start
          </button>
        </section>
        <section className="start-card">
          <h3>An example</h3>
          <p className="muted">Open a finished project to see how it works.</p>
          <div className="start-examples">
            <ExampleButtons />
          </div>
        </section>
      </div>
    </div>
  );
}
