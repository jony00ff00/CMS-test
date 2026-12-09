// The script that runs inside the sandboxed preview. It cannot touch the editor, and the editor cannot
// read the preview, so the two talk with postMessage.
//
// It rebuilds the engine's text index from the DOM (same rules as buildTextIndex: block elements are
// separated by "\n", <br> is "\n"), so a text selection can be reported as the same offsets the engine uses.
import { BLOCK_TAGS } from '../../engine';

export const BRIDGE_SOURCE = 'cms-preview';

export type BridgeMessage =
  | { source: typeof BRIDGE_SOURCE; type: 'ready' }
  | {
      source: typeof BRIDGE_SOURCE;
      type: 'selection';
      start: number;
      end: number;
      text: string;
      /** Selection box, relative to the preview's viewport. */
      rect: { x: number; y: number; width: number; height: number };
    }
  | { source: typeof BRIDGE_SOURCE; type: 'selection-cleared' }
  | {
      source: typeof BRIDGE_SOURCE;
      type: 'caret';
      /** Where the cursor is after a click, as an engine text offset. */
      offset: number;
      /** The click, relative to the preview's viewport. */
      rect: { x: number; y: number; width: number; height: number };
    }
  | {
      source: typeof BRIDGE_SOURCE;
      type: 'image';
      /** Which image was clicked: its number among the page's images (as `imagesOf` counts them), from 1. */
      number: number;
      alt: string;
      rect: { x: number; y: number; width: number; height: number };
    }
  | { source: typeof BRIDGE_SOURCE; type: 'text'; text: string }
  | {
      source: typeof BRIDGE_SOURCE;
      type: 'slides';
      /** Each slide's number (its `data-slide`, the deck's numbering, else its place), in page order. Empty: no slides. */
      numbers: number[];
      /** The slide in view (the one at the top of the view, or the one a slide deck shows). */
      current: number;
    };

/** Messages from the editor to the preview page. */
export type BridgeCommand =
  | { source: typeof BRIDGE_SOURCE; type: 'get-text' }
  | { source: typeof BRIDGE_SOURCE; type: 'clear-selection' }
  /** Show the slide with this number: scroll to it, or (a slide deck Output) let the deck viewer show it. */
  | { source: typeof BRIDGE_SOURCE; type: 'go-to-slide'; number: number };

/** Runs inside the iframe. Must not use anything from outside its own body. */
function bridge(blockTags: string[], source: string) {
  const BLOCK = new Set(blockTags.map((t) => t.toUpperCase()));
  const SKIP = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT']);
  const post = (msg: Record<string, unknown>) => parent.postMessage({ source, ...msg }, '*');

  function buildIndex() {
    const parts: string[] = [];
    let length = 0;
    let last = '';
    const starts = new Map<Node, number>();
    const order: Text[] = [];
    const add = (s: string) => {
      parts.push(s);
      length += s.length;
      last = s[s.length - 1];
    };
    const breakLine = () => {
      if (length > 0 && last !== '\n') add('\n');
    };
    const walk = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const value = (node as Text).data;
        if (value === '') return;
        starts.set(node, length);
        order.push(node as Text);
        add(value);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node as Element;
      if (SKIP.has(el.tagName) || el.hasAttribute('data-cms-preview')) return;
      if (el.tagName === 'BR') {
        add('\n');
        return;
      }
      const block = BLOCK.has(el.tagName);
      if (block) breakLine();
      el.childNodes.forEach(walk);
      if (block) breakLine();
    };
    document.body.childNodes.forEach(walk);
    return { text: parts.join('').replace(/\n+$/, ''), starts, order };
  }

  /** Offset of a DOM boundary point in the index. */
  function offsetOf(ix: ReturnType<typeof buildIndex>, node: Node, offset: number, edge: 'start' | 'end'): number {
    if (node.nodeType === Node.TEXT_NODE && ix.starts.has(node)) {
      return ix.starts.get(node)! + Math.min(offset, (node as Text).data.length);
    }
    // An element boundary: the text right after it (start) or right before it (end).
    const range = document.createRange();
    range.setStart(node, offset);
    range.collapse(true);
    if (edge === 'start') {
      for (const t of ix.order) if (range.comparePoint(t, 0) >= 0) return ix.starts.get(t)!;
      return ix.text.length;
    }
    for (let i = ix.order.length - 1; i >= 0; i--) {
      const t = ix.order[i];
      if (range.comparePoint(t, t.data.length) <= 0) return ix.starts.get(t)! + t.data.length;
    }
    return 0;
  }

  let timer: number | undefined;
  let hadSelection = false;
  const report = () => {
    const sel = getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
      if (hadSelection) post({ type: 'selection-cleared' });
      hadSelection = false;
      return;
    }
    const range = sel.getRangeAt(0);
    const ix = buildIndex();
    let start = offsetOf(ix, range.startContainer, range.startOffset, 'start');
    let end = offsetOf(ix, range.endContainer, range.endOffset, 'end');
    while (start < end && /\s/.test(ix.text[start])) start++;
    while (end > start && /\s/.test(ix.text[end - 1])) end--;
    if (end <= start) return;
    const r = range.getBoundingClientRect();
    hadSelection = true;
    post({ type: 'selection', start, end, text: ix.text.slice(start, end), rect: { x: r.x, y: r.y, width: r.width, height: r.height } });
  };
  // A click that leaves a cursor (no selected text): report where the cursor is.
  document.addEventListener('pointerup', (e) => {
    setTimeout(() => {
      const sel = getSelection();
      if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return;
      const range = sel.getRangeAt(0);
      const ix = buildIndex();
      const offset = offsetOf(ix, range.startContainer, range.startOffset, 'start');
      post({ type: 'caret', offset, rect: { x: e.clientX, y: e.clientY, width: 0, height: 0 } });
    }, 0);
  });
  // A click on an image: images have no text to select, so say which one it was.
  document.addEventListener('click', (e) => {
    const img = (e.target as Element | null)?.closest?.('img');
    if (!img || img.closest('[data-cms-preview]')) return;
    const all = [...document.body.querySelectorAll('img')].filter((i) => !i.closest('[data-cms-preview]'));
    const r = img.getBoundingClientRect();
    post({ type: 'image', number: all.indexOf(img) + 1, alt: img.getAttribute('alt') ?? '', rect: { x: r.x, y: r.y, width: r.width, height: r.height } });
  });
  document.addEventListener('selectionchange', () => {
    clearTimeout(timer);
    timer = window.setTimeout(report, 120);
  });

  // Slides (a PowerPoint document, or a slide deck Output): report which one is in view, and go to one on request.
  const slides = [...document.querySelectorAll('section.slide')].filter((el) => !el.closest('[data-cms-preview]')) as HTMLElement[];
  const numbers = slides.map((el, i) => {
    const n = Number.parseInt(el.getAttribute('data-slide') ?? '', 10);
    return n > 0 ? n : i + 1;
  });
  // A slide deck Output's viewer shows one slide at a time (see slide-deck.ts): it says which, and takes requests.
  const isDeck = () => document.documentElement.classList.contains('cms-deck');
  let current = -1;
  const reportSlide = (i: number) => {
    if (i === current || !slides.length) return;
    current = i;
    post({ type: 'slides', numbers, current: numbers[i] });
  };
  const slideInView = () => {
    // The slide at the top of the view (the last one whose top has passed a line just below it, where a jump puts
    // a slide); at the very end of the page, the last slide.
    if (scrollY > 0 && innerHeight + scrollY >= document.documentElement.scrollHeight - 2) return slides.length - 1;
    const line = Math.min(48, innerHeight / 4);
    let found = 0;
    slides.forEach((el, i) => {
      if (el.getBoundingClientRect().top <= line) found = i;
    });
    return found;
  };
  let scrollFrame = 0;
  // Where a jump to a slide left the page: the scroll it causes keeps the slide asked for (near the end of the page
  // it cannot reach the top, and would count as the last one); scrolling on from there counts again.
  let jumpedTo: number | undefined;
  addEventListener('scroll', () => {
    if (isDeck()) return;
    if (jumpedTo !== undefined && Math.abs(scrollY - jumpedTo) < 2) return;
    jumpedTo = undefined;
    cancelAnimationFrame(scrollFrame);
    scrollFrame = requestAnimationFrame(() => reportSlide(slideInView()));
  });
  document.addEventListener('cms-deck-shown', (e) => reportSlide((e as CustomEvent<number>).detail));
  const goToSlide = (n: number) => {
    const i = numbers.indexOf(n);
    if (i < 0) return;
    if (isDeck()) {
      document.dispatchEvent(new CustomEvent('cms-deck-go', { detail: i }));
      return;
    }
    slides[i].scrollIntoView({ block: 'start' });
    jumpedTo = scrollY;
    cancelAnimationFrame(scrollFrame);
    // The page may end before this slide can reach the top: then it is still the one asked for.
    current = -1;
    reportSlide(i);
  };

  addEventListener('message', (e) => {
    // From the editor: the parent window, or (when the preview is in its own window) that window's opener.
    if ((e.source !== parent && e.source !== parent.opener) || !e.data || e.data.source !== source) return;
    if (e.data.type === 'get-text') post({ type: 'text', text: buildIndex().text });
    if (e.data.type === 'clear-selection') getSelection()?.removeAllRanges();
    if (e.data.type === 'go-to-slide') goToSlide(Number(e.data.number));
  });
  // Show the first highlighted match or insertion marker, which may be further down the page.
  document.querySelector('[data-cms-match], .cms-insert-marker, .cms-insert-caret')?.scrollIntoView({ block: 'center' });
  post({ type: 'ready' });
  if (slides.length) {
    // A deck viewer that ran before this script has already shown its first slide.
    const shown = isDeck() ? slides.findIndex((el) => el.classList.contains('cms-current')) : slideInView();
    reportSlide(Math.max(0, shown));
  } else post({ type: 'slides', numbers: [], current: 0 });
}

export const BRIDGE_SCRIPT = `(${bridge.toString()})(${JSON.stringify([...BLOCK_TAGS])}, ${JSON.stringify(BRIDGE_SOURCE)});`;

/** Add CSS to the head and the bridge script to the end of a page (or a fragment). */
export function withBridge(html: string, css = ''): string {
  const style = css ? `<style data-cms-preview>${css}</style>` : '';
  const script = `<script data-cms-preview>${BRIDGE_SCRIPT}</script>`;
  const withStyle = html.includes('</head>') ? html.replace('</head>', `${style}</head>`) : style + html;
  return withStyle.includes('</body>') ? withStyle.replace(/<\/body>(?![\s\S]*<\/body>)/, `${script}</body>`) : withStyle + script;
}
