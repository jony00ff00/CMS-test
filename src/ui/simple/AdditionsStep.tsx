import { useEffect, useMemo, useState } from 'react';
import {
  createAnchor, indexDocument, rangeOf, type CmsDocument, type InsertContent, type InsertionPoint, type InsertPlace, type Match, type StoredFile,
} from '../../engine';
import {
  addAddition, moveItem, removeItem, setItemPages, updateItemContent, updateNodeContent, type AdditionPlace, type ItemContent,
} from '../../simple/edit';
import { describePoint, type Addition, type AdditionKind, type AdditionUse, type ProjectSummary } from '../../simple/model';
import { editorStore, useEditor } from '../../store/editor-store';
import { pageDocument, readMedia, StatusDot, useFileUrl, useSimple } from './shared';
import { UpdateChanges } from './UpdateChanges';

const KIND_ICONS: Record<AdditionKind, string> = {
  image: '🖼',
  video: '🎬',
  embed: '▶',
  text: '¶',
  code: '</>',
  content: '⧉',
  snippet: '✦',
  removal: '⌫',
};

const USE_WORDS: Record<string, string> = { image: 'picture', imageUrl: 'picture', video: 'video', videoUrl: 'video link', text: 'text', code: 'code', selection: 'content' };

export function AdditionsStep({ summary }: { summary: ProjectSummary }) {
  const [adding, setAdding] = useState(false);
  const canAdd = summary.pages.length > 0;
  return (
    <>
      {summary.update && <UpdateChanges update={summary.update} summary={summary} />}
      {summary.additions.length === 0 && !summary.update && <p className="simple-empty">Nothing is added yet: the pages show the documents as they are.</p>}
      <ul className="simple-list">
        {summary.additions.map((a) => (
          <AdditionRow key={a.key} addition={a} summary={summary} />
        ))}
      </ul>
      {adding ? (
        <AddAddition summary={summary} onDone={() => setAdding(false)} />
      ) : (
        <button type="button" className="add-button" disabled={!canAdd} onClick={() => setAdding(true)} title={canAdd ? undefined : 'Add a document first'}>
          + Add a picture, video or text…
        </button>
      )}
      {summary.advanced.length > 0 && (
        <details className="advanced-list">
          <summary className="small">Also in this project ({summary.advanced.length})</summary>
          <ul>
            {summary.advanced.map((n) => (
              <li key={n.nodeId} className="small">
                <strong>{n.name}</strong> <span className="muted">· {n.type}: {n.summary}</span>{' '}
                <button type="button" className="link" onClick={() => editorStore.getState().showInNodeEditor(n.nodeId)}>
                  Change in node editor
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function Thumb({ content, kind }: { content?: InsertContent; kind: AdditionKind }) {
  const file = useEditor((s) => (content && 'fileId' in content && content.fileId ? s.files[content.fileId] : undefined));
  const url = useFileUrl(file);
  if (content?.kind === 'image' && url) return <img className="thumb" src={url} alt="" />;
  if (content?.kind === 'imageUrl' && content.url) return <img className="thumb" src={content.url} alt="" />;
  if (content?.kind === 'video' && url) return <video className="thumb" src={url} muted preload="metadata" aria-hidden />;
  return (
    <span className="thumb thumb-icon" aria-hidden>
      {KIND_ICONS[kind]}
    </span>
  );
}

function whatOf(u: AdditionUse) {
  if (u.snippetName) return u.snippetName;
  return u.content ? (USE_WORDS[u.content.kind] ?? u.content.kind) : '';
}

function UsePill({ use, showWhat }: { use: AdditionUse; showWhat: boolean }) {
  const what = whatOf(use);
  return (
    <span className={`page-pill status-${use.status}`} title={use.message}>
      {use.page}
      {showWhat && what ? `: ${what}` : ''}
    </span>
  );
}

function AdditionRow({ addition: a, summary }: { addition: Addition; summary: ProjectSummary }) {
  const { marked } = useSimple();
  const [open, setOpen] = useState(false);
  const present = a.uses.filter((u) => u.content || u.snippetName);
  const first = present[0];
  const message = present.find((u) => u.status !== 'ok' && u.message);
  const items = a.itemId ? summary.additions.filter((x) => x.nodeId === a.nodeId && x.itemId) : [];
  const position = items.findIndex((x) => x.key === a.key);
  const allPages = summary.pages.length;
  const apply = (graph: ReturnType<typeof removeItem>, files?: StoredFile[]) => editorStore.getState().applyGraph(graph, files);
  const remove = () => {
    if (!window.confirm(`Remove “${a.title}” from every page?`)) return;
    apply(removeItem(editorStore.getState().graph, a.nodeId, a.itemId!));
  };

  return (
    <li className={`simple-card addition-card${marked === a.key ? ' marked' : ''}`} aria-label={a.title}>
      <div className="card-main">
        <Thumb content={first?.content} kind={a.kind} />
        <div className="card-text">
          <strong>{a.title}</strong>
          {a.label && <span className="muted small">{a.label}</span>}
          <span className="small where">{a.where}</span>
          <span className="pills">
            {present.map((u) => (
              <UsePill key={u.pageId} use={u} showWhat={a.differs} />
            ))}
            {present.length < allPages && present.length > 0 && <span className="muted small">only</span>}
          </span>
          {message && <span className={`small ${message.status === 'problem' ? 'error-text' : 'muted'}`}>{message.message}</span>}
        </div>
        <StatusDot status={a.status} />
      </div>
      <div className="card-actions">
        {a.editable ? (
          <>
            <button type="button" className="small-button" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? 'Done' : 'Edit'}
            </button>
            {a.itemId && items.length > 1 && (
              <>
                <button type="button" className="ghost small-button" aria-label={`Move ${a.title} up`} disabled={position <= 0} onClick={() => apply(moveItem(editorStore.getState().graph, a.nodeId, a.itemId!, -1))}>
                  ↑
                </button>
                <button
                  type="button"
                  className="ghost small-button"
                  aria-label={`Move ${a.title} down`}
                  disabled={position >= items.length - 1}
                  onClick={() => apply(moveItem(editorStore.getState().graph, a.nodeId, a.itemId!, 1))}
                >
                  ↓
                </button>
              </>
            )}
            {a.itemId && (
              <button type="button" className="ghost small-button danger" onClick={remove}>
                Remove
              </button>
            )}
          </>
        ) : null}
        <button type="button" className="link small" onClick={() => editorStore.getState().showInNodeEditor(a.nodeId)}>
          Change in node editor
        </button>
      </div>
      {open && a.editable && <AdditionEditor addition={a} summary={summary} />}
    </li>
  );
}

/** Change what an addition adds (for all pages, or one page when they differ) and which pages it is on. */
function AdditionEditor({ addition: a, summary }: { addition: Addition; summary: ProjectSummary }) {
  const groups = summary.pageGroups.filter((g) => a.uses.some((u) => g.pageIds.includes(u.pageId)));
  const presentKeys = groups.filter((g) => a.uses.some((u) => g.pageIds.includes(u.pageId) && u.content)).map((g) => g.key);
  const [scope, setScope] = useState<string | undefined>(a.differs ? presentKeys[0] : undefined);
  const use = a.uses.find((u) => u.content && (scope === undefined || groups.find((g) => g.key === scope)?.pageIds.includes(u.pageId)));
  const content = use?.content;
  const state = () => editorStore.getState();
  const change = (patch: Partial<ItemContent>, files?: StoredFile[]) => {
    const graph = a.itemId ? updateItemContent(state().graph, a.nodeId, a.itemId, patch, scope) : updateNodeContent(state().graph, a.nodeId, patch, scope);
    state().applyGraph(graph, files);
  };
  const togglePage = (key: string, on: boolean) => {
    const keys = on ? [...presentKeys, key] : presentKeys.filter((k) => k !== key);
    if (!keys.length) return state().notify('info', 'It has to be on one page at least. To take it out everywhere, use Remove.');
    state().applyGraph(setItemPages(state().graph, a.nodeId, a.itemId!, keys));
  };

  return (
    <div className="addition-editor">
      {a.differs && (
        <div className="scope-tabs" role="tablist" aria-label="Change it for">
          {groups
            .filter((g) => presentKeys.includes(g.key))
            .map((g) => (
              <button key={g.key} role="tab" type="button" aria-selected={scope === g.key} onClick={() => setScope(g.key)}>
                {g.names.join(', ')}
              </button>
            ))}
        </div>
      )}
      {content ? <ContentFields content={content} onChange={change} key={`${a.key}:${scope}`} /> : <p className="muted small">Not on this page.</p>}
      {a.itemId && groups.length > 1 && (
        <fieldset className="pages-field">
          <legend className="small">On pages</legend>
          {groups.map((g) => (
            <label key={g.key} className="inline-check small">
              <input type="checkbox" checked={presentKeys.includes(g.key)} onChange={(e) => togglePage(g.key, e.target.checked)} />
              {g.names.join(', ')}
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}

/** A text field that changes the project when it loses focus (one undo step per change). */
function CommitField({ label, value, onCommit, multiline, placeholder }: { label: string; value: string; onCommit(v: string): void; multiline?: boolean; placeholder?: string }) {
  const [text, setText] = useState(value);
  const commit = () => text !== value && onCommit(text);
  return (
    <label className="field">
      <span className="small">{label}</span>
      {multiline ? (
        <textarea rows={4} value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} onBlur={commit} />
      ) : (
        <input type="text" value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
      )}
    </label>
  );
}

function ContentFields({ content, onChange }: { content: InsertContent; onChange(patch: Partial<ItemContent>, files?: StoredFile[]): void }) {
  const replaceFile = async (file: File | undefined, kind: 'image' | 'video') => {
    if (!file) return;
    const media = await readMedia(file);
    if (!media || media.kind !== kind) return editorStore.getState().notify('error', `${file.name} is not ${kind === 'image' ? 'a picture' : 'a video'} this editor reads.`);
    onChange({ fileId: media.file.id } as Partial<ItemContent>, [media.file]);
  };
  const width = 'width' in content ? String(content.width ?? '') : '';
  switch (content.kind) {
    case 'image':
    case 'video':
      return (
        <div className="content-fields">
          <label className="button-like small-button">
            Replace {content.kind === 'image' ? 'picture' : 'video'}…
            <input type="file" className="visually-hidden" aria-label={`Replace ${content.kind === 'image' ? 'picture' : 'video'}`} accept={content.kind === 'image' ? 'image/*' : 'video/*'} onChange={(e) => void replaceFile(e.target.files?.[0], content.kind as 'image' | 'video')} />
          </label>
          {content.kind === 'image' && <CommitField label="Description for people who cannot see it (alt text)" value={content.alt} onCommit={(alt) => onChange({ alt })} />}
          <CommitField label="Caption" value={content.caption ?? ''} onCommit={(caption) => onChange({ caption: caption || undefined })} />
          <CommitField label="Width" value={width} placeholder="Full width (e.g. 480px or 50%)" onCommit={(w) => onChange({ width: w || undefined })} />
          {content.kind === 'video' && (
            <div className="card-options small">
              {(['autoplay', 'loop', 'muted'] as const).map((k) => (
                <label key={k} className="inline-check">
                  <input type="checkbox" checked={!!content[k]} onChange={(e) => onChange({ [k]: e.target.checked } as Partial<ItemContent>)} />
                  {{ autoplay: 'Plays by itself', loop: 'Loops', muted: 'No sound' }[k]}
                </label>
              ))}
            </div>
          )}
        </div>
      );
    case 'imageUrl':
    case 'videoUrl':
      return (
        <div className="content-fields">
          <CommitField label="Address (https://…)" value={content.url} onCommit={(url) => onChange({ url })} />
          {content.kind === 'imageUrl' && <CommitField label="Description for people who cannot see it (alt text)" value={content.alt} onCommit={(alt) => onChange({ alt })} />}
          <CommitField label="Caption" value={content.caption ?? ''} onCommit={(caption) => onChange({ caption: caption || undefined })} />
          <CommitField label="Width" value={width} placeholder="Full width (e.g. 480px or 50%)" onCommit={(w) => onChange({ width: w || undefined })} />
        </div>
      );
    case 'text':
      return <CommitField label="Text" multiline value={content.text} onCommit={(text) => onChange({ text })} />;
    case 'code':
      return <CommitField label={content.render === 'html' ? 'HTML' : 'Code'} multiline value={content.code} onCommit={(code) => onChange({ code })} />;
    default:
      return <p className="muted small">Change this in the node editor.</p>;
  }
}

// ---------------------------------------------------------------------------------------------- adding

type What = 'image' | 'video' | 'text' | 'videoUrl' | 'imageUrl';
const WHATS: { what: What; label: string }[] = [
  { what: 'image', label: 'Picture' },
  { what: 'video', label: 'Video' },
  { what: 'text', label: 'Text' },
  { what: 'videoUrl', label: 'YouTube / Vimeo / video link' },
  { what: 'imageUrl', label: 'Picture from a link' },
];

type WhereChoice = 'end' | 'start' | 'heading' | 'pick';

function headingsOf(doc: CmsDocument | undefined): { label: string; match: Match }[] {
  if (!doc) return [];
  const ix = indexDocument(doc);
  return ix.elements
    .filter(({ el }) => /^h[1-6]$/.test(el.tagName))
    .map(({ el, path }) => {
      const match: Match = { kind: 'nodes', parent: path.slice(0, -1), start: path[path.length - 1], end: path[path.length - 1] + 1 };
      const range = rangeOf(ix, match);
      const text = range ? ix.text.text.slice(range.start, range.end).trim() : '';
      return { label: `${'  '.repeat(Number(el.tagName[1]) - 1)}${text || el.tagName}`, match };
    })
    .filter((h) => h.label.trim());
}

function AddAddition({ summary, onDone }: { summary: ProjectSummary; onDone(): void }) {
  const { picking, setPicking, setPageId, pageId } = useSimple();
  const [what, setWhat] = useState<What>('image');
  const [file, setFile] = useState<StoredFile>();
  const [alt, setAlt] = useState('');
  const [caption, setCaption] = useState('');
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const [pages, setPages] = useState<string[]>(() => summary.pages.map((p) => p.outputId));
  const [whereChoice, setWhereChoice] = useState<WhereChoice>('end');
  const [heading, setHeading] = useState(0);
  const [headingPlace, setHeadingPlace] = useState<InsertPlace>('before');
  const [point, setPoint] = useState<InsertionPoint>();
  const firstPage = summary.pages.find((p) => pages.includes(p.outputId))?.outputId;
  const doc = useEditor((s) => pageDocument(s, firstPage));
  const headings = useMemo(() => headingsOf(doc), [doc]);

  const chooseFile = async (f: File | undefined) => {
    if (!f) return;
    const media = await readMedia(f);
    if (!media || media.kind !== what) return editorStore.getState().notify('error', `${f.name} is not ${what === 'image' ? 'a picture' : 'a video'} this editor reads.`);
    setFile(media.file);
    if (media.file.data instanceof Uint8Array && media.file.data.byteLength > 2 * 1024 * 1024) {
      editorStore.getState().notify('info', `${f.name} is ${(media.file.data.byteLength / 1024 / 1024).toFixed(1)} MB. Large files make the project big; a linked video keeps it small.`);
    }
  };

  const startPicking = () => {
    if (!firstPage) return;
    setWhereChoice('pick');
    setPageId(firstPage);
    setPicking({ pageId: firstPage, point, onPick: (p) => setPoint(p) });
  };
  // Keep the marker in the preview up to date while picking.
  useEffect(() => {
    if (picking && whereChoice === 'pick' && picking.point !== point) setPicking({ ...picking, point });
  }, [picking, point, whereChoice, setPicking]);
  const stopPicking = () => picking && setPicking(undefined);

  const content: ItemContent | undefined = (() => {
    switch (what) {
      case 'image':
        return file ? { kind: 'image', fileId: file.id, alt: alt.trim(), ...(caption.trim() && { caption: caption.trim() }) } : undefined;
      case 'video':
        return file ? { kind: 'video', fileId: file.id, ...(caption.trim() && { caption: caption.trim() }) } : undefined;
      case 'text':
        return text.trim() ? { kind: 'text', text } : undefined;
      case 'videoUrl':
        return /^https?:\/\//.test(url.trim()) ? { kind: 'videoUrl', url: url.trim(), ...(caption.trim() && { caption: caption.trim() }) } : undefined;
      case 'imageUrl':
        return /^https?:\/\//.test(url.trim()) ? { kind: 'imageUrl', url: url.trim(), alt: alt.trim(), ...(caption.trim() && { caption: caption.trim() }) } : undefined;
    }
  })();

  const place: AdditionPlace | undefined = (() => {
    if (whereChoice === 'end') return { selector: { mode: 'all', scope: 'document' }, place: 'after' };
    if (whereChoice === 'start') return { selector: { mode: 'all', scope: 'document' }, place: 'before' };
    if (whereChoice === 'heading') {
      const h = headings[heading];
      return h && doc ? { point: { anchor: createAnchor(doc, h.match), place: headingPlace } } : undefined;
    }
    return point ? { point } : undefined;
  })();

  const missing = !content
    ? what === 'image' || what === 'video'
      ? `Choose the ${what === 'image' ? 'picture' : 'video'}`
      : what === 'text'
        ? 'Write the text'
        : 'Give the address (https://…)'
    : (what === 'image' || what === 'imageUrl') && !alt.trim()
      ? 'Describe the picture for people who cannot see it'
      : !pages.length
        ? 'Choose a page'
        : !place
          ? whereChoice === 'pick'
            ? 'Click in the page where it goes'
            : 'Choose where it goes'
          : undefined;

  const add = () => {
    if (missing || !content || !place) return;
    const state = editorStore.getState();
    const r = addAddition(state.graph, { content, place, pageIds: pages });
    state.applyGraph(r.graph, file ? [file] : []);
    stopPicking();
    onDone();
  };
  const cancel = () => {
    stopPicking();
    onDone();
  };

  return (
    <div className="simple-card add-addition" role="group" aria-label="Add to the pages">
      <h3>Add to the pages</h3>
      <fieldset>
        <legend className="small">What</legend>
        <div className="choice-row">
          {WHATS.map((w) => (
            <label key={w.what} className="inline-check small">
              <input type="radio" name="add-what" checked={what === w.what} onChange={() => (setWhat(w.what), setFile(undefined))} />
              {w.label}
            </label>
          ))}
        </div>
        {(what === 'image' || what === 'video') && (
          <label className="button-like small-button">
            {file ? `${file.name} · Choose another…` : `Choose a ${what === 'image' ? 'picture' : 'video'}…`}
            <input type="file" className="visually-hidden" aria-label={what === 'image' ? 'Picture file' : 'Video file'} accept={what === 'image' ? 'image/*' : 'video/*'} onChange={(e) => void chooseFile(e.target.files?.[0])} />
          </label>
        )}
        {(what === 'videoUrl' || what === 'imageUrl') && (
          <label className="field">
            <span className="small">Address</span>
            <input type="text" value={url} placeholder="https://…" onChange={(e) => setUrl(e.target.value)} />
          </label>
        )}
        {(what === 'image' || what === 'imageUrl') && (
          <label className="field">
            <span className="small">Description for people who cannot see it (alt text)</span>
            <input type="text" value={alt} onChange={(e) => setAlt(e.target.value)} />
          </label>
        )}
        {what === 'text' ? (
          <label className="field">
            <span className="small">Text</span>
            <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
        ) : (
          <label className="field">
            <span className="small">Caption (optional)</span>
            <input type="text" value={caption} onChange={(e) => setCaption(e.target.value)} />
          </label>
        )}
      </fieldset>

      {summary.pages.length > 1 && (
        <fieldset>
          <legend className="small">On pages</legend>
          <div className="choice-row">
            {summary.pages.map((p) => (
              <label key={p.outputId} className="inline-check small">
                <input
                  type="checkbox"
                  checked={pages.includes(p.outputId)}
                  onChange={(e) => setPages(e.target.checked ? [...pages, p.outputId] : pages.filter((id) => id !== p.outputId))}
                />
                {p.name}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      <fieldset>
        <legend className="small">Where</legend>
        <div className="where-choices">
          <label className="inline-check small">
            <input type="radio" name="add-where" checked={whereChoice === 'end'} onChange={() => (stopPicking(), setWhereChoice('end'))} />
            At the end of the page
          </label>
          <label className="inline-check small">
            <input type="radio" name="add-where" checked={whereChoice === 'start'} onChange={() => (stopPicking(), setWhereChoice('start'))} />
            At the start of the page
          </label>
          <label className="inline-check small">
            <input type="radio" name="add-where" checked={whereChoice === 'heading'} disabled={!headings.length} onChange={() => (stopPicking(), setWhereChoice('heading'))} />
            Next to a heading
          </label>
          {whereChoice === 'heading' && (
            <div className="heading-choice">
              <select aria-label="Before or after" value={headingPlace} onChange={(e) => setHeadingPlace(e.target.value as InsertPlace)}>
                <option value="before">Before</option>
                <option value="after">After</option>
              </select>
              <select aria-label="Heading" value={heading} onChange={(e) => setHeading(Number(e.target.value))}>
                {headings.map((h, i) => (
                  <option key={i} value={i}>
                    {h.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          <label className="inline-check small">
            <input type="radio" name="add-where" checked={whereChoice === 'pick'} onChange={startPicking} />
            Click in the preview
          </label>
          {whereChoice === 'pick' && (
            <p className="small pick-status">
              {point ? describePoint(point) : 'Click in the page on the right where it goes.'}{' '}
              {!picking && (
                <button type="button" className="link" onClick={startPicking}>
                  {point ? 'Pick again' : 'Pick'}
                </button>
              )}
              {picking && pageId !== picking.pageId && <span className="muted">(showing another page)</span>}
            </p>
          )}
        </div>
      </fieldset>

      <div className="card-actions">
        <button type="button" className="primary" disabled={!!missing} onClick={add} title={missing}>
          Add
        </button>
        <button type="button" className="ghost" onClick={cancel}>
          Cancel
        </button>
        {missing && <span className="muted small">{missing}</span>}
      </div>
    </div>
  );
}
