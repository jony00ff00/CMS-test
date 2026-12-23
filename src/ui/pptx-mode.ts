// "Bring in this deck as…": asked when a .pptx file is chosen (Document Source, Simple view). Built with plain DOM in
// the document it is shown in, so it also works in the Simple view's own window.
import { PPTX_CONTENT_MODES, type PptxContentMode } from '../engine';

export const PPTX_MODE_KEY = 'node-cms:pptx-mode';

function remembered(): PptxContentMode {
  try {
    const v = localStorage.getItem(PPTX_MODE_KEY);
    return PPTX_CONTENT_MODES.some((m) => m.value === v) ? (v as PptxContentMode) : 'slides';
  } catch {
    return 'slides';
  }
}

/** Ask how to bring in a deck. Undefined: cancelled. The answer is remembered as the next default. */
export function askPptxMode(fileName: string, doc: Document = document): Promise<PptxContentMode | undefined> {
  return new Promise((resolve) => {
    const dialog = doc.createElement('dialog');
    dialog.className = 'pptx-mode-dialog';
    dialog.setAttribute('aria-labelledby', 'pptx-mode-title');
    const form = doc.createElement('form');
    form.method = 'dialog';
    const title = doc.createElement('h2');
    title.id = 'pptx-mode-title';
    title.textContent = 'Bring in this deck as…';
    const file = doc.createElement('p');
    file.className = 'muted small';
    file.textContent = `${fileName}. You can change this later in its Slides settings.`;
    form.append(title, file);
    const current = remembered();
    for (const mode of PPTX_CONTENT_MODES) {
      const label = doc.createElement('label');
      label.className = 'pptx-mode-option';
      const input = doc.createElement('input');
      input.type = 'radio';
      input.name = 'pptx-mode';
      input.value = mode.value;
      input.checked = mode.value === current;
      const text = doc.createElement('span');
      const strong = doc.createElement('strong');
      strong.textContent = mode.label;
      const hint = doc.createElement('span');
      hint.className = 'muted small';
      hint.textContent = mode.hint;
      text.append(strong, hint);
      label.append(input, text);
      form.append(label);
    }
    const buttons = doc.createElement('div');
    buttons.className = 'button-row';
    const ok = doc.createElement('button');
    ok.type = 'submit';
    ok.value = 'ok';
    ok.className = 'primary';
    ok.textContent = 'Bring in';
    const cancel = doc.createElement('button');
    cancel.type = 'submit';
    cancel.value = 'cancel';
    cancel.className = 'ghost';
    cancel.textContent = 'Cancel';
    buttons.append(ok, cancel);
    form.append(buttons);
    dialog.append(form);
    dialog.addEventListener('close', () => {
      const picked = (form.querySelector('input[name="pptx-mode"]:checked') as HTMLInputElement | null)?.value as PptxContentMode | undefined;
      dialog.remove();
      if (dialog.returnValue !== 'ok' || !picked) return resolve(undefined);
      try {
        localStorage.setItem(PPTX_MODE_KEY, picked);
      } catch {
        // storage unavailable: just not remembered
      }
      resolve(picked);
    });
    doc.body.append(dialog);
    dialog.showModal();
    ok.focus();
  });
}

/** For a chosen file: the Document Source settings to start with (undefined: cancelled). Asks only for .pptx files. */
export async function pptxSettingsFor(fileName: string, doc: Document = document): Promise<{ content?: PptxContentMode } | undefined> {
  if (!/\.pptx$/i.test(fileName)) return {};
  const mode = await askPptxMode(fileName, doc);
  if (!mode) return undefined;
  return mode === 'slides' ? {} : { content: mode };
}
