import { nodeRegistry, pptxExportBlocker, PPTX_MIME, type CmsDocument, type GraphNode, type NodeResult, type OutputConfig } from '../../engine';
import { editorStore, useEditor } from '../../store/editor-store';
import { download } from '../download';
import { nodeLabel } from '../node-label';
import { CheckboxField, SelectField, TextField } from './fields';
import { cleanVariantName } from '../../engine';

export function OutputEditor({ node }: { node: GraphNode }) {
  const config = node.config as OutputConfig;
  const result: NodeResult | undefined = useEditor((s) => s.results[node.id]);
  const graph = useEditor((s) => s.graph);
  const incoming = graph.edges.filter((e) => e.target === node.id && e.targetPort === 'document');
  const input = useEditor((s) => {
    if (incoming.length !== 1) return undefined;
    const edge = incoming[0];
    return s.results[edge.source]?.outputs[edge.sourcePort] as CmsDocument | undefined;
  });
  const several = incoming.length > 1;
  const appended = several && config.combine === 'append';
  const update = (patch: Partial<OutputConfig>) => editorStore.getState().updateConfig<OutputConfig>(node.id, (c) => ({ ...c, ...patch }));
  const format = config.format ?? 'html';
  const jsonPossible = !appended && (several || input?.meta.json?.mapping.mode === 'fields');
  const problems = result?.upstreamProblems?.length ?? 0;
  const ok = result?.status === 'ok' && !(config.strict && problems);
  const baseName = (input?.meta.fileName ?? 'output').replace(/\.[^.]+$/, '');
  // Made from a deck: it can be written back into it (when brought in as full slides).
  const deck = input?.meta.pptx;
  const pptxBlocker = input ? pptxExportBlocker(input) : undefined;

  const save = () => {
    if (!ok) return;
    if (format === 'pptx')
      download(`${baseName}${config.template ? '' : '.edited'}.pptx`, new Blob([result.outputs.pptx as BlobPart], { type: PPTX_MIME }), PPTX_MIME);
    else if (format === 'json') download(`${baseName}.edited.json`, result.outputs.json as string, 'application/json');
    else download(`${baseName}${format === 'slides' ? '.slides' : ''}.html`, result.outputs.html as string, 'text/html');
  };

  return (
    <>
      {several && (
        <div className="field">
          <SelectField
            label="Combine the documents"
            value={config.combine ?? 'merge'}
            options={[
              {
                value: 'merge',
                label: 'Apply all their changes to one document',
              },
              { value: 'append', label: 'Show them one after another' },
            ]}
            hint={
              (config.combine ?? 'merge') === 'merge'
                ? 'Each input’s changes are applied in this order. Documents from different sources are shown one after another.'
                : 'Each document is shown in full, in this order.'
            }
            onChange={(combine) => update({ combine })}
          />
          <span className="field-label">{(config.combine ?? 'merge') === 'merge' ? 'Order the changes are applied in' : 'Documents, in page order'}</span>
          <ol className="input-order" aria-label="Documents in page order">
            {incoming.map((e, i) => {
              const source = graph.nodes.find((n) => n.id === e.source);
              const label = source ? `${nodeRegistry[source.type]?.label ?? source.type} · ${nodeLabel(source)}` : e.source;
              return (
                <li key={e.id}>
                  <span>{label}</span>
                  <button
                    type="button"
                    className="ghost small-button"
                    aria-label={`Move ${source?.id ?? e.source} up`}
                    disabled={i === 0}
                    onClick={() => editorStore.getState().moveInput(e.id, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="ghost small-button"
                    aria-label={`Move ${source?.id ?? e.source} down`}
                    disabled={i === incoming.length - 1}
                    onClick={() => editorStore.getState().moveInput(e.id, 1)}
                  >
                    ↓
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      )}
      <TextField
        label="Page variant"
        value={config.variant ?? ''}
        placeholder="None: the nodes' own settings"
        hint="Give this page a name (e.g. interactive) to give the nodes before it settings of their own for it: pick the name under “Settings for” in a node's inspector."
        onChange={(v) => update({ variant: cleanVariantName(v) || undefined })}
      />
      <SelectField
        label="Export as"
        value={format}
        options={[
          { value: 'html', label: 'Web page (HTML)' },
          { value: 'json', label: 'JSON file (changed fields written back)' },
          { value: 'slides', label: 'Slide deck (one slide at a time)' },
          { value: 'pptx', label: 'PowerPoint deck (.pptx)' },
        ]}
        hint={
          appended
            ? 'Documents shown one after another can only be made into a web page.'
            : format === 'json'
              ? 'Only the mapped fields change; everything else in the file stays as it was.'
              : format === 'pptx'
                ? config.template
                  ? 'A new deck in the template’s design: a slide per slide of the page (or per top-level heading), each in a fitting layout (title, section, title and content, picture with caption), with its pictures, tables and speaker notes.'
                  : deck
                    ? (pptxBlocker ??
                      'The original deck with the page’s changes: changed, new and removed text, removed pictures and slides, slides shown twice copied, in the page’s order. Layouts, themes and positions stay as they were. Or choose a slide template to make a new deck in another design.')
                    : 'Choose a slide template (.pptx or .potx): the page becomes a deck in its design.'
                : format === 'slides'
                  ? 'A page that shows one slide at a time: arrow keys, Space, Page Up / Down, Home / End, N for speaker notes. Documents without slides get a new slide at each heading.'
                  : input?.meta.json && !jsonPossible
                    ? 'This JSON source uses a template, so it can only be exported as a page.'
                    : undefined
        }
        onChange={(f) => update({ format: f })}
      />
      {format === 'pptx' ? (
        <>
          <SlideTemplateField nodeId={node.id} config={config} deck={!!deck} />
          {ok && result.info.format === 'pptx' && <PptxSummary info={result.info} />}
        </>
      ) : format === 'json' ? (
        <CheckboxField
          label="Include snippet CSS and JavaScript"
          checked={!!config.jsonAssets}
          hint='Added under a "$assets" key.'
          onChange={(jsonAssets) => update({ jsonAssets })}
        />
      ) : format === 'slides' ? (
        <CheckboxField
          label="Put images into the HTML"
          checked={config.inlineAssets ?? true}
          hint="So the deck works on its own as one file."
          onChange={(inlineAssets) => update({ inlineAssets })}
        />
      ) : (
        <>
          <CheckboxField
            label="Complete page"
            checked={config.fullDocument ?? true}
            hint="With title, styles and snippet scripts. Off: only the body content."
            onChange={(fullDocument) => update({ fullDocument })}
          />
          <CheckboxField
            label="Put images into the HTML"
            checked={config.inlineAssets ?? true}
            hint="Images from .docx files become part of the page, so it works on its own."
            onChange={(inlineAssets) => update({ inlineAssets })}
          />
        </>
      )}
      <CheckboxField
        label="Don't download while there are problems"
        checked={!!config.strict}
        hint="Problems are things that make the page wrong although it was made: a required slot left empty, more or fewer matches than expected, a saved selection that is gone. The page is still shown."
        onChange={(strict) => update({ strict: strict || undefined })}
      />
      {problems > 0 && (
        <p className={config.strict ? 'error-text small' : 'hint warn-text'} role="status">
          {problems} problem{problems === 1 ? '' : 's'} before this page
          {config.strict ? ': fix them to download it.' : ' (see below).'}
        </p>
      )}
      <button type="button" className="primary" onClick={save} disabled={!ok}>
        {format === 'pptx' ? 'Download PowerPoint' : format === 'json' ? 'Download JSON' : 'Download HTML'}
      </button>
      {ok && format === 'json' && (
        <details className="advanced">
          <summary>Show the JSON</summary>
          <pre className="json-preview" aria-label="Exported JSON">
            {result.outputs.json as string}
          </pre>
        </details>
      )}
    </>
  );
}

/** The slide template a new deck is made from (or, for a document from a deck, none: written back into it). */
function SlideTemplateField({ nodeId, config, deck }: { nodeId: string; config: OutputConfig; deck: boolean }) {
  const update = (patch: Partial<OutputConfig>) => editorStore.getState().updateConfig<OutputConfig>(nodeId, (c) => ({ ...c, ...patch }));
  return (
    <div className="field slide-template">
      <span className="field-label">Slide template</span>
      {config.template ? (
        <p className="hint">
          <strong>{config.template.name ?? 'template.pptx'}</strong>
          {deck && (
            <>
              {' '}
              <button type="button" className="ghost small-button" onClick={() => update({ template: undefined })}>
                Write back into the deck instead
              </button>
            </>
          )}
        </p>
      ) : (
        deck && <p className="hint">None: the page’s changes are written back into its own deck.</p>
      )}
      <div className="file-row">
        <label className="button">
          {config.template ? 'Choose another template…' : 'Choose a slide template…'}
          <input
            type="file"
            aria-label="Slide template"
            className="visually-hidden"
            accept=".pptx,.potx,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.openxmlformats-officedocument.presentationml.template"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) editorStore.getState().chooseSlideTemplate(nodeId, file.name, new Uint8Array(await file.arrayBuffer()));
            }}
          />
        </label>
      </div>
    </div>
  );
}

/** What writing the deck back (or making a new one from a template) did. */
function PptxSummary({ info }: { info: NodeResult['info'] }) {
  const n = (k: string) => Number(info[k] ?? 0);
  if (info.template) {
    return (
      <p className="hint" role="status" aria-label="Deck changes">
        {n('slides')} slide{n('slides') === 1 ? '' : 's'} from {String(info.template)}: {String(info.layouts || 'no layouts')}
        {n('pictures') ? `, ${n('pictures')} picture${n('pictures') === 1 ? '' : 's'}` : ''}
        {n('tables') ? `, ${n('tables')} table${n('tables') === 1 ? '' : 's'}` : ''}.
      </p>
    );
  }
  const parts = [
    n('changed') && `${n('changed')} paragraph${n('changed') === 1 ? '' : 's'} changed`,
    n('added') && `${n('added')} added`,
    n('removed') && `${n('removed')} removed`,
    n('slidesRemoved') && `${n('slidesRemoved')} slide${n('slidesRemoved') === 1 ? '' : 's'} removed`,
    n('slidesCopied') && `${n('slidesCopied')} slide${n('slidesCopied') === 1 ? '' : 's'} copied`,
  ].filter(Boolean);
  return (
    <p className="hint" role="status" aria-label="Deck changes">
      {n('slides')} slides. {parts.length ? `${parts.join(', ')}.` : 'Nothing changed yet: the deck is written back as it was.'}
    </p>
  );
}
