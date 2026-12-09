import { useCallback, useEffect, useState, type RefObject } from 'react';
import { formatSlideRange } from '../../engine';
import { BRIDGE_SOURCE, type BridgeCommand, type BridgeMessage } from './bridge';

/**
 * The slides of the page in a preview iframe (PowerPoint, or a slide deck), as its bridge reports them, and a way to
 * show one. `win` is the window the iframe is in (messages arrive there). Call `reset` when the page is replaced.
 */
export function useSlides(iframe: RefObject<HTMLIFrameElement | null>, win: Window) {
  const [slides, setSlides] = useState<SlidesInView>();
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== iframe.current?.contentWindow) return;
      const msg = e.data as BridgeMessage;
      if (msg?.source !== BRIDGE_SOURCE || msg.type !== 'slides') return;
      setSlides(msg.numbers.length ? { numbers: msg.numbers, current: msg.current } : undefined);
    };
    win.addEventListener('message', onMessage);
    return () => win.removeEventListener('message', onMessage);
  }, [iframe, win]);
  const goToSlide = useCallback(
    (number: number) => iframe.current?.contentWindow?.postMessage({ source: BRIDGE_SOURCE, type: 'go-to-slide', number } satisfies BridgeCommand, '*'),
    [iframe],
  );
  const reset = useCallback(() => setSlides(undefined), []);
  return { slides, goToSlide, reset };
}

export interface SlidesInView {
  numbers: number[];
  current: number;
}

/**
 * Over the top right corner of the preview while it shows slides: the slide in view, previous / next, and a box to
 * type a slide number into (Enter goes there, Escape puts back the current one).
 */
export function SlideNav({ slides, onGo }: { slides: SlidesInView; onGo: (n: number) => void }) {
  const { numbers, current } = slides;
  const [draft, setDraft] = useState<string>();
  const [wrong, setWrong] = useState(false);
  const index = numbers.indexOf(current);
  // Hidden or left-out slides make gaps in the deck's numbering: then also say which of the shown slides this is.
  const plain = numbers.every((n, i) => n === i + 1);
  const go = (n: number) => {
    setDraft(undefined);
    setWrong(false);
    onGo(n);
  };
  const submit = () => {
    if (draft === undefined) return;
    const n = Number.parseInt(draft, 10);
    if (numbers.includes(n)) go(n);
    else setWrong(true);
  };
  const range = formatSlideRange(numbers);
  return (
    <nav className="slide-nav" aria-label="Slides" data-current={current}>
      <button type="button" className="ghost" aria-label="Previous slide" disabled={index <= 0} onClick={() => go(numbers[index - 1])}>
        ‹
      </button>
      <label className="slide-nav-number">
        <span>Slide</span>
        <input
          type="text"
          inputMode="numeric"
          aria-label="Slide number"
          aria-invalid={wrong || undefined}
          title={wrong ? `There is no slide ${draft} here: slides ${range}` : `Type a slide number (${range}) and press Enter`}
          size={Math.max(2, String(numbers[numbers.length - 1]).length)}
          value={draft ?? String(current)}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            setDraft(e.target.value.replace(/[^\d]/g, ''));
            setWrong(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
            else if (e.key === 'Escape') {
              setDraft(undefined);
              setWrong(false);
            } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              const next = numbers[index + (e.key === 'ArrowDown' ? 1 : -1)];
              if (next !== undefined) go(next);
            }
          }}
          onBlur={() => {
            if (!wrong) setDraft(undefined);
          }}
        />
      </label>
      <span className="slide-nav-count">{plain ? `of ${numbers.length}` : `(${index + 1} of ${numbers.length})`}</span>
      <button type="button" className="ghost" aria-label="Next slide" disabled={index < 0 || index >= numbers.length - 1} onClick={() => go(numbers[index + 1])}>
        ›
      </button>
      {wrong && (
        <span className="slide-nav-error" role="alert">
          No slide {draft}: {range}
        </span>
      )}
    </nav>
  );
}

