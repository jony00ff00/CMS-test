import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { checkPlan, type PlanCheck } from '../../assistant/check';
import {
  askAssistant, connectionHelp, DEFAULT_CONTEXT_TOKENS, DEFAULT_SETTINGS, describeProject, isLocalAddress, listModels, LOCAL_SERVERS, type AssistantSettings,
} from '../../assistant/client';
import { CHARS_PER_TOKEN } from '../../assistant/inventory';
import { planGraph, type AssistantPlan, type PlanStep } from '../../assistant/plan';
import type { RequestFinding } from '../../assistant/request';
import type { ChatMessage } from '../../assistant/prompt';
import { nodeRegistry } from '../../engine';
import { editorStore } from '../../store/editor-store';

const SETTINGS_KEY = 'node-cms:assistant';

interface Entry {
  id: number;
  request: string;
  reply?: string;
  plan?: AssistantPlan;
  steps?: PlanStep[];
  attempts?: number;
  error?: string;
  /** The run before it was offered: whether it can be recommended, and why. */
  check?: PlanCheck;
  /** Names in the request the project does not have. */
  requestFindings?: RequestFinding[];
  status: 'asking' | 'checking' | 'proposed' | 'applied' | 'discarded' | 'answered' | 'failed';
}

const CONTEXT_SIZES = [8_000, 16_000, 32_000, 64_000, 128_000];
const VERDICT_TEXT: Record<PlanCheck['verdict'], string> = {
  ready: 'Checked: ready to apply',
  'needs-you': 'Checked: works once you do what is listed',
  'not-recommended': 'Not recommended: the plan does not work',
};

function loadSettings(): AssistantSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null') as Partial<AssistantSettings> | null;
    return { ...DEFAULT_SETTINGS, ...saved };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function saveSettings(s: AssistantSettings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // storage blocked: the settings are just not remembered
  }
}

const context = (settings?: AssistantSettings) => {
  const s = editorStore.getState();
  return {
    registry: nodeRegistry, graph: s.graph, files: s.files, library: s.library, selectedId: s.selectedId,
    results: s.baseResults, contextTokens: settings?.contextTokens ?? DEFAULT_CONTEXT_TOKENS,
  };
};

/** Whether a plan may be applied: checked and not found wrong (or, unchecked, with every step possible). */
const canApply = (e: Entry) => (e.check ? e.check.verdict !== 'not-recommended' : !e.steps?.some((s) => s.error));

/**
 * Asks a language model on the person's own computer to add, connect and set up nodes. Its plan is shown first;
 * nothing changes until "Apply" (one undo step).
 */
export function AssistantPanel() {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(loadSettings);
  const [showSettings, setShowSettings] = useState(() => !loadSettings().model);
  const [models, setModels] = useState<string[]>();
  const [modelsError, setModelsError] = useState<string>();
  const [input, setInput] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [autoApply, setAutoApply] = useState(false);
  /** A request waiting for the person to agree to send the project's contents to a server not on this computer. */
  const [remoteAsk, setRemoteAsk] = useState<string>();
  const [seen, setSeen] = useState<{ text: string; tokens: number }>();
  const history = useRef<ChatMessage[]>([]);
  const abort = useRef<AbortController | undefined>(undefined);
  const nextId = useRef(1);
  const log = useRef<HTMLOListElement>(null);
  const busy = entries.some((e) => e.status === 'asking');

  useEffect(() => saveSettings(settings), [settings]);
  useEffect(() => {
    log.current?.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }, [entries]);

  const update = (id: number, patch: Partial<Entry>) => setEntries((list) => list.map((e) => (e.id === id ? { ...e, ...patch } : e)));
  const change = (patch: Partial<AssistantSettings>) => {
    setSettings((s) => ({ ...s, ...patch }));
    if ('baseUrl' in patch) setModels(undefined);
  };

  const findModels = async () => {
    setModelsError(undefined);
    try {
      const found = await listModels(settings);
      setModels(found);
      if (!found.length) setModelsError('The server has no models yet (Ollama: ollama pull <model>)');
      else if (!found.includes(settings.model)) change({ model: found[0] });
    } catch (e) {
      setModels(undefined);
      setModelsError(connectionHelp(settings, e));
    }
  };

  const apply = async (entry: Entry) => {
    if (!entry.plan) return;
    // Against the graph as it is now (it may have changed since the plan was made), checked again.
    const ctx = context(settings);
    const planned = planGraph(ctx.graph, entry.plan, ctx);
    update(entry.id, { status: 'checking' });
    const check = await checkPlan(ctx.graph, planned, { files: ctx.files });
    if (editorStore.getState().graph !== ctx.graph) {
      update(entry.id, { status: 'proposed', error: 'The project changed while the plan was checked: apply it again' });
      return;
    }
    if (check.verdict === 'not-recommended') {
      update(entry.id, { status: 'proposed', check, steps: planned.steps, error: 'The project changed since the plan was made, and it no longer works' });
      return;
    }
    editorStore.getState().applyPlan(planned.graph, planned.added.at(-1));
    update(entry.id, { status: 'applied', steps: planned.steps, check, error: undefined });
  };

  const showSeen = async () => {
    const { contents } = await describeProject(context(settings));
    setSeen({ text: contents, tokens: Math.round(contents.length / CHARS_PER_TOKEN) });
  };

  const ask = async (e?: FormEvent, agreed = false) => {
    e?.preventDefault();
    const request = (agreed ? remoteAsk : input)?.trim();
    if (!request || busy) return;
    // The project's contents only go to a server elsewhere when the person agrees (once per address).
    const address = settings.baseUrl.trim();
    if (!agreed && !isLocalAddress(address) && !settings.allowedRemote?.includes(address)) {
      setRemoteAsk(request);
      return;
    }
    if (agreed) {
      change({ allowedRemote: [...(settings.allowedRemote ?? []), address] });
      setRemoteAsk(undefined);
    }
    const id = nextId.current++;
    setEntries((list) => [...list, { id, request, status: 'asking' }]);
    setInput('');
    setShowSettings(false);
    abort.current = new AbortController();
    try {
      const turn = await askAssistant(settings, request, history.current, context(settings), { signal: abort.current.signal });
      history.current = turn.history;
      const entry: Entry = {
        id, request, reply: turn.plan.reply, plan: turn.plan, steps: turn.planned.steps, attempts: turn.attempts,
        ...(turn.check && { check: turn.check }),
        ...(turn.requestFindings.length && { requestFindings: turn.requestFindings }),
        status: turn.plan.operations.length ? 'proposed' : 'answered',
      };
      update(id, entry);
      // Only a plan that was checked and needs nothing from the person goes in straight away.
      if (autoApply && entry.status === 'proposed' && entry.check?.verdict === 'ready') void apply(entry);
    } catch (err) {
      update(id, { status: 'failed', error: connectionHelp(settings, err) });
    } finally {
      abort.current = undefined;
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    e.stopPropagation(); // Backspace must not delete the selected node
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void ask();
    }
  };

  if (!open) {
    return (
      <button type="button" className="assistant-toggle" onClick={() => setOpen(true)} title="Build the flow by describing it to a language model on your computer">
        ✦ Assistant
      </button>
    );
  }

  return (
    <section className="assistant" aria-label="Assistant">
      <header className="assistant-head">
        <h2>Assistant</h2>
        <span className="muted small assistant-model">{settings.model || 'no model chosen'}</span>
        <button type="button" className="ghost small" aria-expanded={showSettings} onClick={() => setShowSettings((v) => !v)}>
          Settings
        </button>
        {entries.length > 0 && (
          <button type="button" className="ghost small" onClick={() => { setEntries([]); history.current = []; }} title="Start a new conversation">
            New
          </button>
        )}
        <button type="button" className="ghost small" aria-label="Close the assistant" onClick={() => setOpen(false)}>
          ×
        </button>
      </header>

      {showSettings && (
        <fieldset className="assistant-settings">
          <legend className="small">Local model (OpenAI-compatible server)</legend>
          <label>
            Server address
            <input type="text" value={settings.baseUrl} onChange={(e) => change({ baseUrl: e.target.value })} onKeyDown={(e) => e.stopPropagation()} spellCheck={false} />
          </label>
          <div className="assistant-servers small">
            {LOCAL_SERVERS.map((s) => (
              <button key={s.name} type="button" className="ghost small" aria-pressed={settings.baseUrl === s.baseUrl} onClick={() => change({ baseUrl: s.baseUrl })}>
                {s.name}
              </button>
            ))}
          </div>
          <label>
            Model
            <span className="assistant-model-row">
              {models?.length ? (
                <select value={settings.model} onChange={(e) => change({ model: e.target.value })}>
                  {models.map((m) => <option key={m}>{m}</option>)}
                </select>
              ) : (
                <input type="text" value={settings.model} placeholder="e.g. qwen2.5-coder:7b" onChange={(e) => change({ model: e.target.value })} onKeyDown={(e) => e.stopPropagation()} spellCheck={false} />
              )}
              <button type="button" className="small" onClick={() => void findModels()}>Find models</button>
            </span>
          </label>
          {modelsError && <p className="error-text small" role="alert">{modelsError}</p>}
          <label>
            API key <span className="muted">(only if the server needs one)</span>
            <input type="password" value={settings.apiKey ?? ''} onChange={(e) => change({ apiKey: e.target.value })} onKeyDown={(e) => e.stopPropagation()} autoComplete="off" />
          </label>
          <label>
            Context size
            <select value={settings.contextTokens ?? DEFAULT_CONTEXT_TOKENS} onChange={(e) => change({ contextTokens: Number(e.target.value) })}>
              {CONTEXT_SIZES.map((n) => <option key={n} value={n}>{n / 1000}k tokens{n === DEFAULT_CONTEXT_TOKENS ? ' (default)' : ''}</option>)}
            </select>
          </label>
          <p className="muted small">The documents’ text is shortened to fit; their headings, classes, tables and pictures always go in.</p>
          <label className="inline small">
            <input type="checkbox" checked={autoApply} onChange={(e) => setAutoApply(e.target.checked)} /> Apply plans straight away when they are ready (Undo takes them back)
          </label>
          <details className="assistant-seen" onToggle={(e) => { if ((e.target as HTMLDetailsElement).open) void showSeen(); }}>
            <summary className="small">Show what the assistant sees</summary>
            {seen ? (
              <>
                <p className="muted small">About {seen.tokens.toLocaleString()} tokens about the files, sent with every request (with the nodes and snippets).</p>
                <pre aria-label="What the assistant sees">{seen.text}</pre>
              </>
            ) : <p className="muted small">Reading the files…</p>}
          </details>
          <p className="muted small">
            Requests go from this browser straight to that address. The server must allow this page: for Ollama, start it
            with <code>OLLAMA_ORIGINS={location.origin}</code>; in LM Studio, turn on CORS.
          </p>
        </fieldset>
      )}

      <ol className="assistant-log" ref={log}>
        {entries.length === 0 && (
          <li className="muted small assistant-hint">
            Describe what to build, e.g. “Load guide.docx, wrap every h2 section in a callout and show the page”, or
            “Add a picture after the first paragraph”. The model sees the nodes, files and snippets in this project.
          </li>
        )}
        {entries.map((e) => (
          <li key={e.id} className="assistant-entry">
            <p className="assistant-request">{e.request}</p>
            {e.status === 'asking' && <p className="muted small" role="status">Thinking, then checking the plan on your documents…</p>}
            {e.status === 'checking' && <p className="muted small" role="status">Checking the plan again…</p>}
            {e.requestFindings && (
              <ul className="assistant-notes small" aria-label="Notes on the request">
                {e.requestFindings.map((f) => (
                  <li key={f.message}>{f.message}{f.suggestion && <> (did you mean <strong>{f.suggestion}</strong>?)</>}</li>
                ))}
              </ul>
            )}
            {e.error && <p className="error-text small" role="alert">{e.error}</p>}
            {e.reply && <p className="assistant-reply">{e.reply}</p>}
            {e.steps && e.steps.length > 0 && (
              <ul className="assistant-steps small">
                {e.steps.map((s, i) => (
                  <li key={i} className={s.error ? 'step-error' : undefined}>
                    {s.text}
                    {s.error && <span className="error-text"> — skipped: {s.error}</span>}
                    {s.warnings?.map((w) => <span key={w} className="muted"> — {w}</span>)}
                  </li>
                ))}
              </ul>
            )}
            {e.check && e.status !== 'answered' && <CheckReport check={e.check} />}
            {e.status === 'proposed' && (
              <div className="assistant-actions">
                <button
                  type="button"
                  className="primary small"
                  disabled={!canApply(e)}
                  title={canApply(e) ? undefined : 'Only plans that work are offered: ask again, or change the request'}
                  onClick={() => void apply(e)}
                >
                  Apply
                </button>
                <button type="button" className="ghost small" onClick={() => update(e.id, { status: 'discarded' })}>
                  Discard
                </button>
                {e.attempts && e.attempts > 1 && <span className="muted small">after {e.attempts - 1} correction{e.attempts > 2 ? 's' : ''}</span>}
              </div>
            )}
            {e.status === 'applied' && <p className="muted small">Applied (Undo takes it back)</p>}
            {e.status === 'discarded' && <p className="muted small">Discarded</p>}
          </li>
        ))}
      </ol>

      {remoteAsk && (
        <div className="assistant-remote" role="alertdialog" aria-label="Send to another computer?">
          <p className="small">
            <strong>{settings.baseUrl}</strong> is not on this computer. The assistant sends it what your documents hold
            (their text, headings, tables and picture names). Send it there?
          </p>
          <div className="assistant-actions">
            <button type="button" className="primary small" onClick={() => void ask(undefined, true)}>Send, and do not ask again for this address</button>
            <button type="button" className="ghost small" onClick={() => setRemoteAsk(undefined)}>Cancel</button>
          </div>
        </div>
      )}

      <form className="assistant-form" onSubmit={(e) => void ask(e)}>
        <textarea
          aria-label="Ask the assistant"
          rows={2}
          value={input}
          placeholder={settings.model ? 'What should the flow do?' : 'Choose a model in Settings first'}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKey}
        />
        {busy ? (
          <button type="button" onClick={() => abort.current?.abort()}>Stop</button>
        ) : (
          <button type="submit" className="primary" disabled={!input.trim() || !settings.model.trim()}>Ask</button>
        )}
      </form>
    </section>
  );
}

/** What the run before offering the plan found: the verdict, what is wrong or needed, matches and pages. */
function CheckReport({ check }: { check: PlanCheck }) {
  const blocking = check.findings.filter((f) => f.severity === 'block');
  const needs = check.findings.filter((f) => f.severity === 'needs-you');
  const notes = check.findings.filter((f) => f.severity === 'info');
  return (
    <div className={`assistant-check verdict-${check.verdict}`} aria-label="Plan check">
      <p className="assistant-verdict small"><strong>{VERDICT_TEXT[check.verdict]}</strong></p>
      {blocking.length > 0 && (
        <ul className="small" aria-label="Why it is not recommended">
          {blocking.map((f) => <li key={f.message} className="error-text">{f.message}</li>)}
        </ul>
      )}
      {needs.length > 0 && (
        <ul className="small" aria-label="What you need to do">
          {needs.map((f) => <li key={f.message}>{f.message}</li>)}
        </ul>
      )}
      {(check.selectors.length > 0 || check.outputs.some((o) => o.after)) && (
        <ul className="small muted assistant-facts">
          {check.selectors.map((s) => <li key={s.nodeId}>{s.label}: {s.matches} match{s.matches === 1 ? '' : 'es'}</li>)}
          {check.outputs.filter((o) => o.after).map((o) => (
            <li key={o.nodeId}>
              {o.label}: {page(o.after!)}{o.before && page(o.before) !== page(o.after!) ? ` (was ${page(o.before)})` : ''}
            </li>
          ))}
        </ul>
      )}
      {notes.length > 0 && (
        <details className="small">
          <summary>{notes.length} note{notes.length === 1 ? '' : 's'}</summary>
          <ul>{notes.map((f) => <li key={f.message}>{f.message}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

const page = (p: { characters: number; headings: number; images: number; problems: number }) =>
  `${p.characters.toLocaleString()} characters, ${p.headings} heading${p.headings === 1 ? '' : 's'}, ${p.images} picture${p.images === 1 ? '' : 's'}${p.problems ? `, ${p.problems} problem${p.problems === 1 ? '' : 's'}` : ''}`;
