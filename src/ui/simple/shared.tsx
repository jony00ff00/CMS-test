import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { detectFormat, mediaType, outputVariant, storeFile, type CmsDocument, type InsertionPoint, type StoredFile } from '../../engine';
import { describeProject, type ProjectSummary, type SimpleStep } from '../../simple/model';
import { useEditor, type EditorState } from '../../store/editor-store';

/** A place being picked by clicking in the page preview (for a new addition). */
export interface Picking {
  pageId: string;
  point?: InsertionPoint;
  /** Set when the place is for new text of an "Update from new version" node (that change's key). */
  updateKey?: string;
  onPick(point: InsertionPoint): void;
}

export interface SimpleContextValue {
  /** The page shown in step 3. */
  pageId?: string;
  setPageId(id: string): void;
  picking?: Picking;
  setPicking(p: Picking | undefined): void;
  /** Scroll to a step and briefly mark a row in it (an addition's key or a document's node id). */
  goTo(step: SimpleStep, key?: string): void;
  /** The row marked by goTo. */
  marked?: string;
  /** The window the view is rendered in (the editor's, or its own). */
  win: Window;
}

export const SimpleContext = createContext<SimpleContextValue | null>(null);

export function useSimple(): SimpleContextValue {
  const value = useContext(SimpleContext);
  if (!value) throw new Error('useSimple outside SimpleView');
  return value;
}

/** The project as the Simple view describes it, kept up to date with the graph and its results. */
export function useSummary(): ProjectSummary {
  const graph = useEditor((s) => s.graph);
  const base = useEditor((s) => s.baseResults);
  const variants = useEditor((s) => s.variantResults);
  const files = useEditor((s) => s.files);
  return useMemo(() => describeProject(graph, { base, variants }, files), [graph, base, variants, files]);
}

/** Read a document the user chose (text for HTML / JSON, bytes for Word / PowerPoint). Undefined for other files. */
export async function readDocument(file: File): Promise<StoredFile | undefined> {
  const format = detectFormat(file.name);
  if (!format) return undefined;
  const data = format === 'docx' || format === 'pptx' ? new Uint8Array(await file.arrayBuffer()) : await file.text();
  return storeFile(file.name, data);
}

/** Read an image or video the user chose. Undefined for other files. */
export async function readMedia(file: File): Promise<{ file: StoredFile; kind: 'image' | 'video' } | undefined> {
  const type = mediaType(file.name);
  if (!type) return undefined;
  return { file: storeFile(file.name, new Uint8Array(await file.arrayBuffer())), kind: type.kind };
}

/** An object URL for a stored image or video (revoked when no longer used). */
export function useFileUrl(file: StoredFile | undefined): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!file || typeof file.data === 'string') {
      setUrl(undefined);
      return;
    }
    const type = mediaType(file.name)?.contentType ?? 'application/octet-stream';
    const bytes = file.data instanceof ArrayBuffer ? new Uint8Array(file.data) : file.data;
    const u = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return url;
}

export function StatusDot({ status, label }: { status: 'ok' | 'problem' | 'warning' | 'waiting' | 'unknown' | 'error' | 'none'; label?: string }) {
  const text = label ?? { ok: 'OK', problem: 'Problem', warning: 'Warning', waiting: 'Waiting', unknown: 'Not known yet', error: 'Error', none: 'No file' }[status];
  return <span className={`status-dot status-${status}`} role="img" aria-label={text} title={text} />;
}

/** The document a page is made from (what comes into its Output), as that page's variant sees it. */
export function pageDocument(s: EditorState, outputId: string | undefined): CmsDocument | undefined {
  if (!outputId) return undefined;
  const output = s.graph.nodes.find((n) => n.id === outputId);
  const into = s.graph.edges.filter((e) => e.target === outputId && e.targetPort === 'document');
  const last = into[into.length - 1];
  if (!output || !last) return undefined;
  const variant = outputVariant(output);
  const result = (variant ? s.variantResults[variant]?.[last.source] : undefined) ?? s.baseResults[last.source];
  return result?.outputs[last.sourcePort] as CmsDocument | undefined;
}
