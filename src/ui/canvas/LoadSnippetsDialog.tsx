import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { editorStore } from '../../store/editor-store';

const URL_KEY = 'node-cms:snippets-url';
/** The storyboard kit: snippets for the visuals a storyboard suggests, published with storyboard-assist. */
export const KIT_URL = 'https://jony00ff00.github.io/storyboard-assist/kit/snippets.json';

function rememberedUrl(): string {
  try {
    return localStorage.getItem(URL_KEY) || KIT_URL;
  } catch {
    return KIT_URL;
  }
}

/** Add snippets from a shared library (an address or a file) to the project's snippet library. */
export function LoadSnippetsDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState(rememberedUrl);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);

  const finish = (text: string, from: string) => {
    const problem = editorStore.getState().loadSnippets(text, from);
    if (problem) setError(problem);
    else onClose();
  };

  const load = async (e: FormEvent) => {
    e.preventDefault();
    const address = url.trim();
    if (!/^https?:\/\//i.test(address)) {
      setError('Give an address starting with https://');
      return;
    }
    setBusy(true);
    setError(undefined);
    let text: string;
    try {
      const response = await fetch(address, { cache: 'no-cache' });
      if (!response.ok) throw new Error(`the server answered ${response.status}`);
      text = await response.text();
    } catch (err) {
      setBusy(false);
      setError(`Could not load it: ${(err as Error).message}`);
      return;
    }
    setBusy(false);
    try {
      localStorage.setItem(URL_KEY, address);
    } catch {
      // not remembered
    }
    finish(text, new URL(address).hostname);
  };

  const choose = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(undefined);
    finish(await file.text(), `“${file.name}”`);
  };

  return (
    <dialog ref={dialog} className="save-dialog" aria-labelledby="load-snippets-title" onCancel={onClose}>
      <form method="dialog" onSubmit={load}>
        <h3 id="load-snippets-title">Load snippets</h3>
        <p className="muted small">
          Adds the snippets of a shared library to this project’s library. Snippets you already have stay as they are;
          newer versions are added, and Snippet nodes offer the update.
        </p>
        <label className="field">
          <span className="field-label">Address</span>
          <input type="url" value={url} autoFocus onChange={(e) => setUrl(e.target.value)} />
        </label>
        <p className="hint">
          A snippet library (.json), or a project file whose library you want.{' '}
          {url !== KIT_URL && (
            <button type="button" className="link" onClick={() => setUrl(KIT_URL)}>
              Use the storyboard kit
            </button>
          )}
        </p>
        {error && <p className="error-text" role="alert">{error}</p>}
        <div className="button-row dialog-buttons">
          <button type="button" className="ghost push-left" onClick={() => fileInput.current?.click()}>
            Choose a file…
          </button>
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy}>
            {busy ? 'Loading…' : 'Load'}
          </button>
        </div>
        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          aria-label="Snippet library file"
          className="visually-hidden"
          onChange={choose}
        />
      </form>
    </dialog>
  );
}
