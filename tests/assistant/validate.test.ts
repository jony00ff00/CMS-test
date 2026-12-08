import { describe, expect, it } from 'vitest';
import { cssError, selectorErrors, validateConfig } from '../../src/assistant/validate';
import { seedLibrary } from '../../src/snippets/seed';
import { latestVersion, storeFile, type GraphNode } from '../../src/engine';

const files = { pic: storeFile('pic.png', new Uint8Array([1]), 'pic') };
const check = (type: string, config: unknown) => validateConfig({ id: 'n', type, config } as GraphNode, { files }).map((f) => `${f.severity}: ${f.message}`);

describe('checking a node’s settings before it runs', () => {
  it('finds selectors that cannot work', () => {
    expect(cssError('h2 > p')).toBeUndefined();
    expect(cssError('h2 >')).toMatch(/is not valid CSS/);
    expect(check('selector', { mode: 'css', selector: '' })).toEqual(['error: n: the CSS selector "" is empty']);
    expect(check('selector', { mode: 'regex', pattern: '(' })[0]).toMatch(/the pattern does not compile/);
    expect(check('selector', { mode: 'regex', pattern: 'a', flags: 'gx' })[0]).toMatch(/only i, m, s, u and y/);
    expect(check('selector', { mode: 'heading', text: 'Watering', level: 9 })).toEqual(['error: n: "level" must be 1 to 6']);
    expect(check('selector', { mode: 'slides' })[0]).toMatch(/unknown mode "slides"/);
    expect(check('selector', { mode: 'slide', slides: 'two' })[0]).toMatch(/"two" is not a slide number/);
    expect(check('selector', { mode: 'css', selector: 'p', place: 'below' })[0]).toMatch(/"place" must be one of/);
    expect(check('extractor', { mode: 'point' })[0]).toMatch(/"point" cannot be used here/);
    expect(selectorErrors({ mode: 'all' }, 'x')).toEqual([]);
  });

  it('tells apart what only the person can do', () => {
    expect(check('selector', { mode: 'point' })).toEqual(['needs-you: n: click in the preview where it goes']);
    expect(check('documentSource', {})).toEqual(['needs-you: n: choose its file (.html, .docx, .pptx or .json) in the node\'s settings']);
    expect(check('documentSource', { fileId: 'pic' })).toEqual([]);
    expect(check('object', { content: { kind: 'image', fileId: 'missing', alt: 'A' } })[0]).toMatch(/^needs-you: .*choose the image file/);
  });

  it('checks what an Insert adds, its items, and Fill template rows', () => {
    expect(check('object', { content: { kind: 'image', fileId: 'pic', alt: '' } })[0]).toMatch(/alternative text/);
    expect(check('object', { content: { kind: 'imageUrl', url: 'javascript:alert(1)', alt: 'x' } })[0]).toMatch(/must be an http\(s\) address/);
    expect(check('object', { content: { kind: 'text', text: ' ' } })).toEqual(['error: n: the text is empty']);
    expect(check('object', { content: { kind: 'gif' } })[0]).toMatch(/unknown content kind "gif"/);
    expect(check('object', { items: [{ id: 'a', label: 'Pic', selector: { mode: 'css', selector: 'h1' }, place: 'over', content: { kind: 'text', text: 'Hi' } }] })).toEqual([
      'error: n, item 1 (Pic): "place" must be one of "before", "after", "start", "end"',
    ]);
    expect(check('fillTemplate', { rows: [] })[0]).toMatch(/there are no rows/);
    expect(check('fillTemplate', { rows: [{ id: 'r', slot: '.title', from: { mode: 'css', selector: 'h1' } }, { id: 'p', repeat: '>', items: { mode: 'css', selector: 'h2' }, rows: [{ id: 'q', slot: '.x', from: { mode: 'nope' } }], min: 3, max: 1 }] })).toEqual([
      'error: n, row 2: "repeat" is not valid CSS (Unexpected empty selector)',
      'error: n, row 2: "min" is more than "max"',
      'error: n, row 2, row 1 "from": unknown mode "nope" (use "css", "regex", "heading", "jsonField", "all", "slide", "image", "manual")',
    ].map((m) => expect.stringMatching(new RegExp(`^${m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('Unexpected empty selector', '.*')}$`))));
  });

  it('checks Output, Snippet and Update settings', () => {
    expect(check('output', { format: 'pdf' })).toEqual(['error: n: "format" must be "html", "json" or "slides"']);
    const callout = latestVersion(seedLibrary(), 'callout')!;
    expect(check('snippet', { snippet: callout, params: { colour: 'red' } })[0]).toMatch(/has no parameter "colour"/);
    expect(check('snippet', {})[0]).toMatch(/needs a snippet/);
    expect(check('snippet', { custom: { className: 'card', wrap: 'section' } })[0]).toMatch(/"custom.wrap" must be/);
    expect(check('update', { minConfidence: 80 })).toEqual(['error: n: "minConfidence" must be a number above 0, up to 1']);
  });
});
