import { ReactFlowProvider } from '@xyflow/react';
import { lazy, Suspense, useCallback, useEffect, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Canvas } from './canvas/Canvas';
import { Palette } from './canvas/Palette';
import { Inspector } from './inspector/Inspector';
import { NoticeToast } from './Notice';
import { useUndoShortcuts } from './canvas/ProjectToolbar';
import { Preview } from './preview/Preview';
import { clampHeight, clampWidth, defaultDockHeight, DockResizer, PREVIEW_WIDTH } from './preview/PreviewResizer';
import { editorStore, useEditor } from '../store/editor-store';
import { nodeLabel } from './node-label';
import { PanelRail, useLayoutMode, useMinimisedPanels } from './panels';
import { openEditorWindow, type PreviewWindow } from './preview/preview-window';
// Loaded only when shown, so the node editor starts as fast as before.
const SimpleView = lazy(() => import('./simple/SimpleView').then((m) => ({ default: m.SimpleView })));
const loadingSimple = <div className="simple-loading muted">Loading the simple view…</div>;

const WIDTH_KEY = 'node-cms:preview-width';

/** The preview sidebar's width, remembered in this browser (a convenience; it is fine when storage is blocked). */
function usePreviewWidth() {
  const [width, setWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(WIDTH_KEY));
      return saved ? clampWidth(saved) : PREVIEW_WIDTH.default;
    } catch {
      return PREVIEW_WIDTH.default;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(WIDTH_KEY, String(width));
    } catch {
      // storage blocked: the width is just not remembered
    }
  }, [width]);
  // Keep it within the window when the window gets smaller.
  useEffect(() => {
    const fit = () => setWidth((w) => clampWidth(w));
    addEventListener('resize', fit);
    return () => removeEventListener('resize', fit);
  }, []);
  return [width, setWidth] as const;
}

const DOCK_KEY = 'node-cms:dock-height';

/** Upright windows: the height of the dock at the bottom (inspector and preview), remembered like the width. */
function useDockHeight() {
  const [height, setHeight] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(DOCK_KEY));
      return clampHeight(saved || defaultDockHeight());
    } catch {
      return clampHeight(defaultDockHeight());
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(DOCK_KEY, String(height));
    } catch {
      // storage blocked: not remembered
    }
  }, [height]);
  useEffect(() => {
    const fit = () => setHeight((h) => clampHeight(h));
    addEventListener('resize', fit);
    return () => removeEventListener('resize', fit);
  }, []);
  return [height, setHeight] as const;
}

/** The Simple view in its own window (rendered there with a portal), next to the node editor. */
function useSimpleWindow() {
  const [popup, setPopup] = useState<PreviewWindow>();
  useEffect(() => {
    if (!popup) return;
    const back = () => setPopup(undefined);
    popup.win.addEventListener('pagehide', back);
    const closeIt = () => popup.win.close();
    addEventListener('pagehide', closeIt);
    return () => {
      popup.win.removeEventListener('pagehide', back);
      removeEventListener('pagehide', closeIt);
    };
  }, [popup]);
  const open = () => {
    const opened = openEditorWindow('node-cms-simple', 'Simple view · Node CMS', 'simple-window', 'width=1280,height=860');
    if (!opened) {
      editorStore.getState().notify('error', 'The browser blocked the new window. Allow pop-ups for this page and try again.');
      return;
    }
    setPopup(opened);
    editorStore.getState().setView('nodes');
  };
  const close = () => {
    popup?.win.close();
    setPopup(undefined);
    editorStore.getState().setView('simple');
  };
  return { popup, open, close };
}

export function App() {
  useUndoShortcuts();
  const view = useEditor((s) => s.view);
  const simpleWindow = useSimpleWindow();
  const [width, setWidth] = usePreviewWidth();
  const [detached, setDetached] = useState(false);
  const onDetachedChange = useCallback((d: boolean) => setDetached(d), []);
  const [minimised, setMinimised] = useMinimisedPanels();
  const selected = useEditor((s) => s.graph.nodes.find((n) => n.id === s.selectedId));
  const mode = useLayoutMode();
  const portrait = mode !== 'wide';
  const narrow = mode === 'narrow';
  const [dockHeight, setDockHeight] = useDockHeight();
  // Keep the preview's width within the window when the layout turns (upright, it shares the dock's width).
  useEffect(() => setWidth((w) => clampWidth(w)), [portrait, setWidth]);
  const previewWidth = minimised.preview ? 'var(--rail-width)' : detached ? '240px' : `${width}px`;
  // Upright, both dock panels minimised: the dock is one low bar with the two strips side by side.
  const dockClosed = portrait && minimised.inspector && minimised.preview;
  // Narrow: the inspector above the preview, sharing the dock's height (a minimised one is a low bar).
  const half = minimised.inspector || minimised.preview ? `${dockHeight}px` : `${Math.round(dockHeight / 2)}px`;
  const style: CSSProperties = (
    narrow
      ? ({
          '--dock-height': dockClosed ? 'calc(var(--rail-width) * 2)' : `${dockHeight}px`,
          '--dock-inspector-row': minimised.inspector ? 'var(--rail-width)' : half,
          '--dock-preview-row': minimised.preview ? 'var(--rail-width)' : half,
        } as CSSProperties)
      : portrait
      ? ({
          '--dock-height': dockClosed ? 'var(--rail-width)' : `${dockHeight}px`,
          '--dock-inspector': dockClosed ? 'minmax(0, 1fr)' : minimised.inspector ? 'var(--rail-width)' : 'minmax(0, 1fr)',
          '--dock-preview': dockClosed || minimised.inspector ? 'minmax(0, 1fr)' : previewWidth,
        } as CSSProperties)
      : ({
          '--preview-width': previewWidth,
          '--palette-width': minimised.palette ? 'var(--rail-width)' : '220px',
          '--inspector-width': minimised.inspector ? 'var(--rail-width)' : '340px',
        } as CSSProperties)
  );
  const layout = portrait ? ` portrait${narrow ? ' narrow' : ''}${dockClosed ? ' dock-closed' : ''}${minimised.palette ? ' palette-closed' : ''}` : '';
  if (view === 'simple' && !simpleWindow.popup) {
    return (
      <ReactFlowProvider>
        <div className="app simple-mode">
          <Suspense fallback={loadingSimple}>
            <SimpleView onOpenWindow={simpleWindow.open} />
          </Suspense>
          <NoticeToast />
        </div>
      </ReactFlowProvider>
    );
  }
  return (
    <ReactFlowProvider>
      {simpleWindow.popup &&
        createPortal(
          <Suspense fallback={loadingSimple}>
            <SimpleView inWindow={simpleWindow.popup.win} onCloseWindow={simpleWindow.close} />
          </Suspense>,
          simpleWindow.popup.container,
        )}
      <div className={`app${layout}`} style={style}>
        {minimised.palette ? (
          <PanelRail panel="palette" onRestore={() => setMinimised('palette', false)} />
        ) : (
          <Palette onMinimise={() => setMinimised('palette', true)} />
        )}
        <Canvas />
        {minimised.inspector ? (
          <PanelRail panel="inspector" note={selected && nodeLabel(selected)} onRestore={() => setMinimised('inspector', false)} />
        ) : (
          <Inspector onMinimise={() => setMinimised('inspector', true)} />
        )}
        {/* The preview stays mounted when minimised: it may be showing in its own window. */}
        <Preview
          width={width}
          onWidthChange={setWidth}
          onDetachedChange={onDetachedChange}
          minimised={minimised.preview}
          onMinimisedChange={(m) => setMinimised('preview', m)}
        />
        {portrait && !dockClosed && <DockResizer height={dockHeight} onChange={setDockHeight} />}
        <NoticeToast />
      </div>
    </ReactFlowProvider>
  );
}
