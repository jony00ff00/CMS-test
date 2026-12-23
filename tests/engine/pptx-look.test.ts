import { DOMParser } from '@xmldom/xmldom';
import type { Element, ElementContent, Root } from 'hast';
import { describe, expect, it } from 'vitest';
import { buildTextIndex, exportPptx, importPptx, serialize, toSlideDeck, type CmsDocument } from '../../src/engine';
import { customPath, presetPath } from '../../src/engine/pptx-geometry';
import { colorIn, cssColor, DEFAULT_COLOR_MAP, readTheme } from '../../src/engine/pptx-look';
import { LOOK_DECK } from '../../src/samples';
import { fixture } from './helpers';

const deck = (name = 'look.pptx') => new Uint8Array(fixture(name));
const asSlides = (name = 'look.pptx', options = {}) => importPptx(deck(name), { fileName: name, layout: 'slide', ...options });

type Node = Root | ElementContent;
const all = (n: Node, out: Element[] = []): Element[] => {
  if (n.type === 'element') out.push(n);
  if ('children' in n) for (const c of n.children as ElementContent[]) all(c, out);
  return out;
};
const classesOf = (el: Element) => (Array.isArray(el.properties.className) ? el.properties.className.map(String) : []);
const css = (doc: CmsDocument) => doc.meta.styles.join('\n');
/** Every rule for the element's classes (its own and its ::before / ::after / descendants). */
const rulesFor = (doc: CmsDocument, el: Element) =>
  css(doc)
    .split('\n')
    .filter((rule) => classesOf(el).some((c) => rule.startsWith(`.${c}{`) || rule.startsWith(`.${c}:`) || rule.startsWith(`.${c} `)))
    .join('\n');
const slide = (doc: CmsDocument, n: number) => all(doc.tree).find((e) => e.tagName === 'section' && Number(e.properties.dataSlide) === n)!;
const textOf = (el: Element): string => el.children.map((c) => (c.type === 'text' ? c.value : c.type === 'element' ? textOf(c) : '')).join('');
const find = (n: CmsDocument | Element, pred: (e: Element) => boolean) => all('tree' in n ? n.tree : n).find(pred)!;
/** The SVG pictures in some CSS, decoded. */
const svgs = (text: string) => [...text.matchAll(/data:image\/svg\+xml,([^")]+)/g)].map((m) => decodeURIComponent(m[1])).join('\n');
/** Colours within 2 of each other per channel (PowerPoint rounds lighter / darker a little differently). */
const near = (a: string, b: string) => [1, 3, 5].every((i) => Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16)) <= 2);

const xml = (s: string) => new DOMParser().parseFromString(s, 'application/xml').documentElement as unknown as globalThis.Element;
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';

describe('deck colours (L3)', () => {
  const theme = readTheme(
    xml(`<a:theme ${A}><a:themeElements><a:clrScheme name="x"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:accent1><a:srgbClr val="4472C4"/></a:accent1></a:clrScheme><a:fontScheme name="f"><a:majorFont><a:latin typeface="Georgia"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`),
  );
  const color = (inner: string) => cssColor(colorIn(xml(`<a:solidFill ${A}>${inner}</a:solidFill>`), { theme, map: DEFAULT_COLOR_MAP })!);

  it('reads the theme: colours by name, through the colour map, and its fonts', () => {
    expect(theme.major).toBe('Georgia');
    expect(theme.minor).toBe('Arial');
    expect(color('<a:schemeClr val="accent1"/>')).toBe('#4472c4');
    expect(color('<a:schemeClr val="tx1"/>')).toBe('#000000');
    expect(color('<a:schemeClr val="bg1"/>')).toBe('#ffffff');
  });

  it('applies colour changes: lighter / darker (lumMod, lumOff), tint, shade, alpha', () => {
    // PowerPoint's "Accent 1, lighter 40%" and "darker 50%".
    expect(near(color('<a:schemeClr val="accent1"><a:lumMod val="60000"/><a:lumOff val="40000"/></a:schemeClr>'), '#8faadc')).toBe(true);
    expect(near(color('<a:schemeClr val="accent1"><a:lumMod val="50000"/></a:schemeClr>'), '#203864')).toBe(true);
    expect(color('<a:srgbClr val="000000"><a:tint val="50000"/></a:srgbClr>')).toBe('#808080');
    expect(color('<a:srgbClr val="FFFFFF"><a:shade val="50000"/></a:srgbClr>')).toBe('#808080');
    expect(color('<a:srgbClr val="FF0000"><a:alpha val="25000"/></a:srgbClr>')).toBe('rgb(255 0 0 / 0.25)');
  });
});

describe('shape outlines (L4)', () => {
  it('draws preset shapes and custom geometry as SVG paths', () => {
    const arrow = presetPath('rightArrow', 100, 40, new Map())!;
    expect(arrow.startsWith('M0,10 L80,10 L80,0 L100,20 L80,40 L80,30 L0,30')).toBe(true);
    expect(presetPath('rect', 10, 10, new Map())).toBeUndefined();
    const geom = xml(`<a:custGeom ${A}><a:pathLst><a:path w="10" h="10"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="10" y="0"/></a:lnTo><a:arcTo wR="5" hR="5" stAng="-5400000" swAng="10800000"/><a:close/></a:path></a:pathLst></a:custGeom>`);
    expect(customPath(geom, 100, 100)).toBe('M0,0 L100,0 A50,50 0 0 1 100,100 Z');
  });
});

describe('slides as on the slide (L3–L5)', () => {
  it('places every shape at its position, in units of the slide width', async () => {
    const doc = await asSlides();
    expect(doc.meta.pptx?.layout).toBe('slide');
    const s1 = slide(doc, 1);
    expect(classesOf(s1)).toContain('pptx-slide');
    // 16:9 slide: height is 56.25% of the width.
    expect(css(doc)).toMatch(/::before\{padding-top:56\.25%\}/);
    const title = find(doc, (e) => e.tagName === 'h2' && textOf(e) === LOOK_DECK.title);
    expect(classesOf(title)).toContain('pptx-box');
    // x 0.5", y 0.4", 8.4" × 0.9" on a 10" slide.
    expect(rulesFor(doc, title)).toMatch(/left:5cqw;top:4cqw;width:84cqw;height:9cqw/);
    // Its text is the master's title style: Georgia, green, 32 pt (3.2% of the width per 10 pt... 32 pt = 4.444cqw).
    expect(rulesFor(doc, title)).toContain('font-family:"Georgia",serif');
    expect(rulesFor(doc, title)).toContain('color:#2e6b3f');
    expect(rulesFor(doc, title)).toMatch(/font-size:calc\(4\.444cqw \* var\(--fit, 1\)\)/);
  });

  it('keeps the runs’ own looks as classes, only where they differ from the paragraph', async () => {
    const doc = await asSlides();
    const item = find(doc, (e) => e.tagName === 'li' && textOf(e).startsWith('Tomatoes'));
    const span = find(item, (e) => e.tagName === 'span');
    expect(textOf(span)).toBe(LOOK_DECK.beds.highlight);
    expect(rulesFor(doc, span)).toContain('color:#c0392b');
    const subtitle = find(doc, (e) => e.tagName === 'p' && textOf(e) === LOOK_DECK.subtitle);
    expect(rulesFor(doc, find(subtitle, (e) => e.tagName === 'span'))).toContain('color:#a0522d');
  });

  it('draws shapes, fills, outlines, rotation and the backgrounds', async () => {
    const doc = await asSlides();
    const all1 = css(doc);
    // Slide backgrounds: the master's, and slide 3's own.
    expect(rulesFor(doc, slide(doc, 1))).toContain('::before{background:#f4f1ea}');
    expect(rulesFor(doc, slide(doc, 3))).toContain('::before{background:#ffffff}');
    // The ellipse on slide 1: CSS, filled and outlined.
    expect(all1).toMatch(/::before\{content:"";position:absolute;inset:0;z-index:-1;pointer-events:none;box-sizing:border-box;background:#f2c14e;border:[\d.]+cqw solid #a0522d;border-radius:50%\}/);
    // The arrow line: an SVG with an arrowhead.
    expect(svgs(all1)).toMatch(/<marker id="t"[^>]*><path d="M0,0 L10,5 L0,10 z" fill="#2e6b3f"\/><\/marker>/);
    // Text in shapes: the rounded box and the turned arrow.
    const callout = find(doc, (e) => e.tagName === 'div' && textOf(e) === LOOK_DECK.callout);
    expect(rulesFor(doc, callout)).toMatch(/align-content:center/);
    expect(rulesFor(doc, callout)).toMatch(/background:#2e6b3f;border-radius:[\d.]+cqw/);
    const arrow = find(doc, (e) => e.tagName === 'div' && textOf(e) === LOOK_DECK.arrow);
    expect(rulesFor(doc, arrow)).toContain('transform:rotate(10deg)');
    expect(svgs(rulesFor(doc, arrow))).toContain('fill="#f2c14e"');
  });

  it('draws the master’s own shapes: the bar, the logo, and its text by CSS (not part of the text)', async () => {
    const doc = await asSlides();
    const decos = all(slide(doc, 2)).filter((e) => classesOf(e).includes('pptx-deco'));
    const rules = decos.map((d) => rulesFor(doc, d)).join('\n');
    expect(rules).toMatch(/left:0cqw;top:0cqw;width:100cqw;height:2\.5cqw[^}]*\}\n?[^\n]*background:#2e6b3f/);
    const logo = rules.match(/url\("asset:(pptx-[^"]+)"\)/);
    expect(logo && doc.assets[logo[1]]?.contentType).toBe('image/png');
    expect(rules).toContain(`::after{content:"${LOOK_DECK.club}"`);
    expect(decos.every((d) => d.children.length === 0 && d.properties.ariaHidden === 'true')).toBe(true);
    // Inlined like pictures in a page.
    expect(serialize(doc, { fullDocument: true, inlineAssets: true })).toContain('url("data:image/png;base64,');
  });

  it('gives table cells their fills', async () => {
    const doc = await asSlides();
    const th = find(doc, (e) => (e.tagName === 'th' || e.tagName === 'td') && textOf(e) === 'Crop');
    expect(rulesFor(doc, th)).toContain('background:#2e6b3f');
    const beans = find(doc, (e) => e.tagName === 'td' && textOf(e) === 'Beans');
    expect(rulesFor(doc, beans)).toContain('background:#e8f0e3');
  });

  it('warns about text that may not fit, and adds the fit script unless turned off', async () => {
    const doc = await asSlides();
    expect(doc.meta.warnings).toContain('Slide 4: the text in “Text 1” may not fit its box (the page shrinks it to fit)');
    expect(doc.meta.snippetAssets?.map((a) => a.key)).toContain('cms-pptx-fit@1');
    const fixed = await asSlides('look.pptx', { fitText: false });
    expect(fixed.meta.snippetAssets?.map((a) => a.key) ?? []).not.toContain('cms-pptx-fit@1');
    expect(css(fixed)).not.toContain('var(--fit');
  });

  it('has the same text as in reading order, so selections, updates and offsets are the same', async () => {
    for (const name of ['look.pptx', 'sample.pptx', 'update-original.pptx']) {
      const flow = await importPptx(deck(name), { fileName: name });
      const drawn = await asSlides(name);
      expect(buildTextIndex(drawn.tree).text, name).toBe(buildTextIndex(flow.tree).text);
    }
  });

  it('places placeholders that have no position of their own where their layout puts them', async () => {
    const doc = await importPptx(deck('sample.pptx'), { fileName: 'sample.pptx' });
    const title = doc.meta.pptx!.slides[1].shapes!.find((s) => s.kind === 'title')!;
    // The master's title placeholder: x 0.5", y 0.3", 9" × 1".
    expect(title).toMatchObject({ x: 457200, y: 274320, cx: 8229600, cy: 914400 });
  });

  it('can still be written back into the deck', async () => {
    const doc = await asSlides();
    const unchanged = await exportPptx(doc, deck());
    expect(unchanged.changed + unchanged.added + unchanged.removed).toBe(0);
    const edited = structuredClone(doc);
    const callout = find(edited, (e) => e.tagName === 'p' && textOf(e) === LOOK_DECK.callout);
    const span = find(callout, (e) => e.tagName === 'span');
    (find(span, (e) => e.tagName === 'strong').children[0] as { value: string }).value = 'Water at dawn';
    const out = await exportPptx(edited, deck());
    expect(out.changed).toBe(1);
    const back = await importPptx(out.data, { fileName: 'look.pptx' });
    expect(buildTextIndex(back.tree).text).toContain('Water at dawn');
  });

  it('works as a slide deck, at the deck’s own size', async () => {
    const result = toSlideDeck(await asSlides());
    expect(result.slides).toBe(4);
    const viewer = result.document.meta.snippetAssets!.find((a) => a.key === 'cms-slide-deck@1')!;
    expect(viewer.css).toContain('section.slide.pptx-slide.cms-current');
    expect(viewer.js).toContain('s.offsetWidth');
  });
});

describe('the deck’s fonts and colours in reading order (L3)', () => {
  it('adds fonts, colours and alignment, without positions or sizes', async () => {
    const doc = await importPptx(deck(), { fileName: 'look.pptx', deckStyles: true });
    expect(doc.meta.pptx?.layout).toBe('flow');
    expect(all(doc.tree).some((e) => classesOf(e).includes('pptx-box'))).toBe(false);
    const title = find(doc, (e) => e.tagName === 'h2' && textOf(e) === LOOK_DECK.title);
    expect(rulesFor(doc, title)).toContain('font-family:"Georgia",serif');
    expect(rulesFor(doc, title)).not.toMatch(/font-size|left:/);
    // Still looks like slides (cards).
    expect(css(doc)).toContain('section.slide{position:relative');
  });

  it('adds nothing by default', async () => {
    const doc = await importPptx(deck(), { fileName: 'look.pptx' });
    expect(all(doc.tree).some((e) => e.tagName !== 'section' && classesOf(e).some((c) => c.startsWith('p')))).toBe(false);
  });
});
