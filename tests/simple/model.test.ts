import { describe, expect, it } from 'vitest';
import { describePlace, describePoint, describeTarget, pageFileName, progressOf } from '../../src/simple/model';
import { openExample, summaryOf } from './helpers';

describe('describeProject: the "Two documents" example', () => {
  it('lists both documents with their roles, the filled slots, the additions and the two pages', async () => {
    const s = summaryOf(await openExample('ge16-scrolly'));
    expect(s.documents.map((d) => [d.name, d.kind, d.role])).toEqual([
      ['Scrolly code (HTML)', 'html', 'Page code (HTML template)'],
      ['Scrolly text (Word)', 'docx', 'Text (from Word)'],
    ]);
    expect(s.documents.every((d) => d.status === 'ok')).toBe(true);
    expect(s.fill?.rows.map((r) => [r.label, r.status])).toEqual([
      ['Kicker', 'ok'],
      ['Headline', 'ok'],
      ['Dek', 'ok'],
      ['Steps (one per “Step” section)', 'ok'],
      ['Footer', 'ok'],
    ]);
    expect(s.fill?.rows[3].detail).toBe('10 items');

    const removal = s.additions.filter((a) => a.kind === 'removal');
    expect(removal.map((a) => [a.title, a.uses.map((u) => u.page)])).toEqual([['Leaves out graphic and its code', ['Static page']]]);
    const pictures = s.additions.filter((a) => a.nodeId === 'static-pictures');
    expect(pictures).toHaveLength(10);
    expect(pictures.every((a) => a.kind === 'image' && a.optional && a.editable && a.status === 'ok')).toBe(true);
    expect(pictures[0].where).toBe('Before step “tie”');
    expect(pictures[0].uses.map((u) => u.page)).toEqual(['Static page']);
    expect(s.additions.find((a) => a.nodeId === 'static-look')).toMatchObject({ kind: 'snippet', title: 'Article look', where: 'Around the whole page' });

    expect(s.pages.map((p) => [p.name, p.downloadable, p.fileName])).toEqual([
      ['Interactive page', true, 'ge16-scrolly-short-interactive-page.html'],
      ['Static page', true, 'ge16-scrolly-short-static-page.html'],
    ]);
    expect(s.advanced).toEqual([]);
    expect(progressOf(s)).toEqual({ documents: 'done', additions: 'done', pages: 'done' });
  });
});

describe('describeProject: the "Two outputs" example', () => {
  it('shows one document, the charts and three pictures that are videos on the interactive page', async () => {
    const s = summaryOf(await openExample('two-outputs'));
    expect(s.documents.map((d) => [d.name, d.role])).toEqual([['Garden report (Word)', 'Main document']]);
    expect(s.fill).toBeUndefined();
    const charts = s.additions.find((a) => a.nodeId === 'charts')!;
    expect(charts).toMatchObject({ kind: 'snippet', where: 'On data tables', differs: true });
    expect(charts.uses.map((u) => [u.page, u.snippetName])).toEqual([
      ['Static page', 'Chart (static)'],
      ['Interactive page', 'Chart (interactive)'],
    ]);
    const media = s.additions.filter((a) => a.nodeId === 'media');
    expect(media.map((a) => a.where)).toEqual(['After the first paragraph', 'Before the section “Rainfall”', 'Before the section “Where the harvest went”']);
    for (const a of media) {
      expect(a.differs).toBe(true);
      expect(a.uses.map((u) => u.content?.kind)).toEqual(['image', 'video']);
    }
    expect(s.pages.map((p) => [p.name, p.variant, p.fileName])).toEqual([
      ['Static page', '', 'garden-year.html'],
      ['Interactive page', 'interactive', 'garden-year-interactive.html'],
    ]);
    expect(s.pageGroups.map((g) => g.key)).toEqual(['', 'interactive']);
  });

  it('reports a problem in plain words with the step it belongs to', async () => {
    const store = await openExample('two-outputs');
    store.getState().updateConfig('tables', { mode: 'css', selector: 'table', expect: { min: 9 } });
    await store.getState().whenIdle();
    const s = summaryOf(store);
    expect(s.pages[0].problems).toEqual([expect.objectContaining({ nodeId: 'tables', step: 'additions', text: expect.stringMatching(/expected at least 9/) })]);
  });
});

describe('places in words', () => {
  it('describes common selectors', () => {
    expect(describePlace({ mode: 'css', selector: 'h1 + p' }, 'after')).toBe('After the first paragraph');
    expect(describePlace({ mode: 'heading', text: 'Rainfall' }, 'before')).toBe('Before the section “Rainfall”');
    expect(describePlace({ mode: 'all', scope: 'document' }, 'after')).toBe('At the end of the page');
    expect(describePlace({ mode: 'all' }, 'before')).toBe('At the start of the page');
    expect(describeTarget({ mode: 'css', selector: 'table' })).toBe('every table');
    expect(describeTarget({ mode: 'css', selector: '.gs-step[data-step="tie"] > .gs-card' })).toBe('step “tie”');
    expect(describeTarget({ mode: 'css', selector: '.odd > thing' })).toBe('“.odd > thing”');
  });

  it('describes picked points by their text', () => {
    const anchor = { id: 'a', target: 'text' as const, textQuote: { exact: 'the bees came back', prefix: '', suffix: '' } };
    expect(describePoint({ anchor, place: 'after' })).toBe('After “the bees came back”');
    expect(describePoint({ anchor: { id: 'b', target: 'nodes', semantic: { headingText: 'Rainfall', level: 2, scope: 'block' } }, place: 'before' })).toBe('Before the heading “Rainfall”');
    expect(describePoint(undefined)).toBe('Not placed yet');
  });

  it('names downloads after the source and the page variant', () => {
    const out = (variant?: string) => ({ id: 'o', type: 'output', config: { variant } });
    expect(pageFileName(out(), 'report.docx', 'html')).toBe('report.html');
    expect(pageFileName(out('Big Screen'), 'report.docx', 'html')).toBe('report-big-screen.html');
    expect(pageFileName(out(), 'deck.pptx', 'slides')).toBe('deck.slides.html');
    expect(pageFileName(out(), 'data.json', 'json')).toBe('data.edited.json');
  });
});
