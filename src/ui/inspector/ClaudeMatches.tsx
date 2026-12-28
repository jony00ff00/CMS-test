// "Suggest places with Claude": the update node's leftover changes, sent to Claude (with your API key), or downloaded
// for Claude Code on your own computer and its answer loaded back. Claude only pairs changes with places; each
// suggestion is checked against the page, shown with its reason, and becomes a pin only when accepted.
import { useEffect, useRef, useState } from 'react';
import { readMatchAnswer, type GraphNode, type MatchRequest, type MatchSuggestion } from '../../engine';
import { updateMatchRequest } from '../../engine/nodes/update';
import { editorStore, useEditor } from '../../store/editor-store';
import { download } from '../download';
import { acceptSuggestions, updatePage } from '../update/pins';
import { askClaude, savedKey, saveKey } from '../claude/ask';

export default function ClaudeMatches({ node }: { node: GraphNode }) {
  const graph = useEditor((s) => s.graph);
  const results = useEditor((s) => s.results);
  const [request, setRequest] = useState<MatchRequest>();
  const [key, setKey] = useState(savedKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [suggestions, setSuggestions] = useState<MatchSuggestion[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const abort = useRef<AbortController>(undefined);
  const file = useRef<HTMLInputElement>(null);

  // The request follows the node's results (a pin accepted, a setting changed).
  useEffect(() => {
    let cancelled = false;
    const name = pageName(graph, node.id);
    void updateMatchRequest(graph, results, node.id, name).then((r) => !cancelled && setRequest(r.request));
    return () => {
      cancelled = true;
    };
  }, [graph, results, node.id]);
  // Suggestions for changes no longer asked about (accepted, or placed some other way) go.
  useEffect(() => {
    const open = new Set(request?.changes.map((c) => c.id));
    setSuggestions((list) => (list.some((s) => !open.has(s.change)) ? list.filter((s) => open.has(s.change)) : list));
  }, [request]);
  useEffect(() => () => abort.current?.abort(), []);

  if (!request && !suggestions.length) return null;

  const take = (answer: unknown) => {
    const page = updatePage(editorStore.getState(), node.id);
    if (!request || !page) return;
    const read = readMatchAnswer(request, page, answer);
    setSuggestions(read.suggestions);
    setNotes(read.errors);
    if (!read.suggestions.length && !read.errors.length) setNotes(['Claude found no place it was fairly sure of']);
  };
  const ask = async () => {
    if (!request || !key.trim()) return;
    saveKey(key.trim());
    setBusy(true);
    setError(undefined);
    abort.current = new AbortController();
    try {
      take(await askClaude(request, key.trim(), abort.current.signal));
    } catch (e) {
      if (!abort.current.signal.aborted) setError(apiMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const loadAnswer = async (f: File) => {
    try {
      take(JSON.parse(await f.text()));
      setError(undefined);
    } catch {
      setError('That file is not an answer (it is not JSON)');
    }
  };
  const accept = (list: MatchSuggestion[]) => {
    const page = updatePage(editorStore.getState(), node.id);
    if (!page) return;
    const problem = acceptSuggestions(node.id, page, list);
    if (problem) editorStore.getState().notify('error', problem);
    else setSuggestions((all) => all.filter((s) => !list.includes(s)));
  };
  const n = request?.changes.length ?? 0;

  return (
    <section className="claude-matches" aria-label="Suggest places with Claude">
      <h3>Suggest places with Claude</h3>
      {request && (
        <p className="small">
          {n} change{n === 1 ? '' : 's'} could not be placed. Claude can look for where the page says {n === 1 ? 'it' : 'them'} in other words
          (or where its scripts write {n === 1 ? 'it' : 'them'}); you check each suggestion before it is used.
        </p>
      )}
      <div className="field">
        <label htmlFor={`${node.id}-claude-key`}>Claude API key</label>
        <input id={`${node.id}-claude-key`} type="password" autoComplete="off" value={key} placeholder="sk-ant-…" onChange={(e) => setKey(e.target.value)} />
        <p className="hint">Kept in this browser only and sent only to the Claude API (Claude Opus 5.6). Or use Claude Code on your computer: download the request, then load its answer.</p>
      </div>
      <div className="button-row">
        {busy ? (
          <>
            <span className="small muted">Asking Claude…</span>
            <button type="button" onClick={() => abort.current?.abort()}>
              Cancel
            </button>
          </>
        ) : (
          <button type="button" disabled={!request || !key.trim()} onClick={() => void ask()}>
            Ask Claude
          </button>
        )}
        <button type="button" disabled={!request} onClick={() => request && download(`${(request.page.name ?? 'page').replace(/\.[^.]+$/, '')}.matches-request.json`, JSON.stringify(request, null, 1), 'application/json')}>
          Download request
        </button>
        <button type="button" disabled={!request} onClick={() => file.current?.click()}>
          Load answer…
        </button>
        <input
          ref={file}
          type="file"
          accept=".json,application/json"
          hidden
          aria-label="Answer file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void loadAnswer(f);
          }}
        />
      </div>
      {error && <p className="hint warn-text">{error}</p>}
      {notes.map((m, i) => (
        <p key={i} className="hint muted">
          {m}
        </p>
      ))}
      {suggestions.length > 0 && (
        <>
          <ul className="claude-suggestions">
            {suggestions.map((s) => (
              <li key={s.change}>
                <p className="update-text">
                  <del>{short(s.old, 60)}</del>
                  {s.new !== undefined && (
                    <>
                      {' '}
                      → <ins>{short(s.new, 60)}</ins>
                    </>
                  )}
                </p>
                <p className="small">
                  At {s.target.kind === 'code' ? 'the page’s code' : 'the page’s text'}: “{short(s.target.text, 70)}”
                  {s.replacement !== undefined && <> → “{short(s.replacement, 70)}”</>}
                </p>
                <p className="small muted">
                  {s.reason}
                  {s.confidence !== undefined && ` · ${Math.round(s.confidence * 100)}% sure`}
                </p>
                <div className="button-row">
                  <button type="button" onClick={() => accept([s])}>
                    Accept
                  </button>
                  <button type="button" className="ghost" onClick={() => setSuggestions((all) => all.filter((x) => x !== s))}>
                    Dismiss
                  </button>
                </div>
              </li>
            ))}
          </ul>
          {suggestions.length > 1 && (
            <button type="button" onClick={() => accept(suggestions)}>
              Accept all {suggestions.length}
            </button>
          )}
        </>
      )}
    </section>
  );
}

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function pageName(graph: ReturnType<typeof editorStore.getState>['graph'], nodeId: string): string | undefined {
  const edge = graph.edges.find((e) => e.target === nodeId && e.targetPort === 'page');
  const source = graph.nodes.find((n) => n.id === edge?.source);
  const fileId = (source?.config as { fileId?: string } | undefined)?.fileId;
  return fileId ? editorStore.getState().files[fileId]?.name : undefined;
}

function apiMessage(e: unknown): string {
  const err = e as { status?: number; message?: string };
  if (err.status === 401) return 'The API key was not accepted: check it and try again';
  if (err.status === 429) return 'Too many requests just now: wait a moment and try again';
  if (err.status && err.status >= 500) return 'The Claude API is not answering just now: try again in a moment';
  return err.message ?? 'Claude could not be asked';
}
