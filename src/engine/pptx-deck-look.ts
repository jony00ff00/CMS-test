// A deck's look, slide by slide (PowerPoint L3–L5): reads the masters, layouts and theme once, and gives each
// shape on a slide its CSS classes. Placeholders take what they do not set themselves (position, text box
// settings, list styles, fill and line) from the matching placeholder on their layout, then on the master.
//
// Two modes: "slide" (as on the slide: every shape at its place, with its fill, outline, fonts and sizes, the
// background and the master's and layout's decorations) and "colors" (reading order, with just the deck's fonts,
// colours and alignment). Without a mode only the placeholder positions are used (for `meta.pptx`).
import { adjustValues, cssShape, customPath, LINE_PRESETS, presetPath } from './pptx-geometry';
import {
  colorIn, colorMapOverride, CssSheet, cssBackground, cssColor, DEFAULT_COLOR_MAP, fillIn, fillOf, fontStack, lineOf, mergeBody, mergeLine,
  mergePara, paraCss, readBody, readColorMap, readLevels, readPara, readRun, readTheme, runCss, styleRefs, Units,
  type BodyStyle, type ColorContext, type ColorMap, type CssOptions, type Fill, type FillContext, type Levels, type Line,
  type ParaStyle, type Rgba, type Theme,
} from './pptx-look';
import { hashBytes } from './hash';
import { attr, boxOf, escapeHtml, groupPlace, kid, kids, num, path, PICTURE_TYPES, relId, toBase64, type Box, type Rel, type XmlElement } from './pptx-xml';
import type { Asset, SnippetAsset } from './types';

export type LookMode = 'slide' | 'colors';

export interface LookLoader {
  xml: (part: string) => Promise<XmlElement | undefined>;
  rels: (part: string) => Promise<Map<string, Rel>>;
  /** The package's media files, read beforehand (fills and backgrounds are read without waiting). */
  media: Map<string, Uint8Array>;
  assets: Record<string, Asset>;
  warnings: string[];
}

interface MasterInfo {
  part: string;
  el?: XmlElement;
  rels: Map<string, Rel>;
  theme: Theme;
  map: ColorMap;
  title: XmlElement | undefined;
  body: XmlElement | undefined;
  /** Placeholders by type. */
  ph: Map<string, XmlElement>;
}

interface LayoutInfo {
  part: string;
  el?: XmlElement;
  rels: Map<string, Rel>;
  master: MasterInfo;
  map: ColorMap;
  byIdx: Map<string, XmlElement>;
  byType: Map<string, XmlElement>;
}

/** Text box styles for one shape: paragraph and run classes. */
export interface Styler {
  para(pPr: XmlElement | undefined, level: number): ParaStyle;
  /** A run's class (only what differs from its paragraph), or undefined. */
  run(rPr: XmlElement | undefined, para: ParaStyle): string | undefined;
  paraClass(p: ParaStyle | undefined, o?: { list?: boolean; parentMarL?: number; noMargins?: boolean }): string | undefined;
}

export interface ShapeLook {
  /** Classes for the element that is the shape's box ("as on the slide"). */
  box?: string;
  styler?: Styler;
  body?: BodyStyle;
  size?: Box;
}

const normType = (t: string | undefined) => (!t || t === 'obj' || t === 'subTitle' ? 'body' : t === 'ctrTitle' ? 'title' : t);

/** The deck's own shapes, in drawing order (a later one is drawn on top). */
const Z_MASTER = 1;
const Z_LAYOUT = 200;
const Z_SLIDE = 1000;

/** Shrinks text that does not fit its box (fonts differ from PowerPoint's): `--fit` scales the box's font sizes. */
const FIT_JS = `(function (d, w) {
  var fits = function (el) { return el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1; };
  var fit = function () {
    [].forEach.call(d.querySelectorAll('.pptx-box.pptx-text'), function (el) {
      el.style.removeProperty('--fit');
      if (!el.clientHeight || fits(el)) return;
      var lo = 0.3, hi = 1;
      for (var i = 0; i < 7; i++) {
        var mid = (lo + hi) / 2;
        el.style.setProperty('--fit', String(mid));
        if (fits(el)) lo = mid; else hi = mid;
      }
      el.style.setProperty('--fit', String(lo));
    });
  };
  var timer;
  w.addEventListener('resize', function () { clearTimeout(timer); timer = setTimeout(fit, 100); });
  d.addEventListener('cms-deck-shown', fit);
  if (d.fonts && d.fonts.ready) d.fonts.ready.then(fit);
  fit();
})(document, window);`;

export const FIT_TEXT: SnippetAsset = { key: 'cms-pptx-fit@1', name: 'Fit text to its box', js: FIT_JS };

/** Shared rules for slides "as on the slide". Everything in :where(), so the deck's own classes win. */
const BASE_CSS = [
  ':where(section.pptx-slide){position:relative;box-sizing:border-box;container-type:inline-size;max-width:960px;margin:1.25rem auto;padding:0;line-height:1.2;overflow-wrap:break-word}',
  ':where(section.pptx-slide)::before{content:"";display:block;background:#fff;box-shadow:0 0 0 1px #d8dbe2,0 1px 3px rgb(15 23 42/.12)}',
  ':where(section.pptx-slide) :where(p,ul,ol,li,h1,h2,h3,h4,figure,table){margin:0;padding:0}',
  ':where(section.pptx-slide) :where(h1,h2,h3,h4,th){font-size:inherit;font-weight:inherit}',
  ':where(.pptx-box){position:absolute;box-sizing:border-box;margin:0}',
  // A wrapper a snippet put around shapes (e.g. a callout around the title) steps aside, so they keep their places;
  // other content added to a slide shows below it, like the notes.
  ':where(section.pptx-slide) :where(:not(.pptx-box,.pptx-deco,.speaker-notes,section):has(.pptx-box)){display:contents}',
  ':where(div.pptx-box,h1.pptx-box,h2.pptx-box,.pptx-deco){display:grid;grid-template-columns:minmax(0,1fr);align-content:start}',
  ':where(.pptx-box) :where(ul,ol){list-style-position:outside}',
  ':where(.pptx-deco){position:absolute;box-sizing:border-box;pointer-events:none}',
  ':where(figure.pptx-box){overflow:hidden}',
  ':where(figure.pptx-box.slide-media:has(> audio)){overflow:visible}',
  ':where(figure.pptx-box) img{position:absolute;left:0;top:0;width:100%;height:100%;max-width:none;object-fit:fill}',
  ':where(figure.pptx-box) video{position:absolute;left:0;top:0;width:100%;height:100%;object-fit:contain;background:#000}',
  ':where(figure.pptx-box) audio{position:absolute;left:0;bottom:0;width:100%;min-width:16em}',
  // A chart drawn from its data fills its box; its table and title stay in the page's text, out of sight.
  ':where(figure.pptx-box) .slide-chart-drawing{position:absolute;inset:0;aspect-ratio:auto!important;background-size:100% 100%!important}',
  ':where(.slide-smartart.pptx-drawn) > *{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}',
  ':where(figure.pptx-box.slide-chart) > :not(.slide-chart-drawing){position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}',
  ':where(table.pptx-box){border-collapse:collapse;table-layout:fixed}',
  ':where(table.pptx-box) :where(td,th){vertical-align:top;overflow-wrap:break-word}',
  ':where(.pptx-box.slide-chart,.pptx-box.slide-smartart){overflow:hidden;font-size:1.6cqw;background:#fff}',
  ':where(.pptx-box.slide-chart) table{width:100%;border-collapse:collapse}',
  ':where(.pptx-box.slide-chart) :where(td,th){border:1px solid #d8dbe2;padding:.2em .4em}',
  ':where(section.pptx-slide>.speaker-notes){margin:.75rem 0 0;padding:.6rem .8rem;border-radius:6px;background:#f6f7f9;color:#555;font:400 .9rem/1.4 system-ui,sans-serif}',
  ':where(section.pptx-slide>.speaker-notes)::before{content:"Notes";display:block;margin-bottom:.25rem;font:600 .7rem/1.2 system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#7a7f8a}',
].join('\n');

const cssString = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\A ')}"`;

export class DeckLook {
  readonly sheet: CssSheet;
  readonly units: Units;
  private masters = new Map<string, MasterInfo>();
  private layouts = new Map<string, LayoutInfo>();
  private presDefaults = new Map<string, Levels>();
  private warned = new Set<string>();

  constructor(
    readonly mode: LookMode | undefined,
    readonly prefix: string,
    readonly slideSize: { cx: number; cy: number },
    private presentation: XmlElement | undefined,
    readonly load: LookLoader,
    readonly fit: boolean,
  ) {
    this.sheet = new CssSheet(prefix);
    this.units = new Units(slideSize.cx);
  }

  /** EMU → px on a 960 px wide slide (for SVG drawings). */
  px(v: number) {
    return (v * 960) / this.slideSize.cx;
  }

  warnOnce(text: string) {
    if (this.warned.has(text)) return;
    this.warned.add(text);
    this.load.warnings.push(text);
  }

  /** A picture's file as an asset URL (`asset:pptx-<hash>`), or undefined. */
  image(rels: Map<string, Rel>) {
    return (blip: XmlElement | undefined): string | undefined => {
      const rel = rels.get(relId(blip, 'embed') ?? '');
      if (!rel || rel.external) return undefined;
      const type = PICTURE_TYPES[rel.target.split('.').pop()?.toLowerCase() ?? ''];
      const data = this.load.media.get(rel.target);
      if (!type || !data) return undefined;
      const id = `pptx-${hashBytes(data)}`;
      this.load.assets[id] ??= { id, contentType: type, base64: toBase64(data) };
      return `asset:${id}`;
    };
  }

  private async master(part: string): Promise<MasterInfo> {
    const known = this.masters.get(part);
    if (known) return known;
    const el = await this.load.xml(part);
    const rels = await this.load.rels(part);
    const themePart = [...rels.values()].find((r) => r.type === 'theme')?.target;
    const ph = new Map<string, XmlElement>();
    for (const sp of kids(path(el, 'cSld', 'spTree'), 'sp')) {
      const p = path(sp, 'nvSpPr', 'nvPr', 'ph');
      if (p) ph.set(attr(p, 'type') ?? 'body', sp);
    }
    const info: MasterInfo = {
      part,
      el,
      rels,
      theme: readTheme(themePart ? await this.load.xml(themePart) : undefined),
      map: readColorMap(kid(el, 'clrMap')),
      title: path(el, 'txStyles', 'titleStyle'),
      body: path(el, 'txStyles', 'bodyStyle'),
      ph,
    };
    this.masters.set(part, info);
    return info;
  }

  async layout(part: string | undefined): Promise<LayoutInfo | undefined> {
    if (!part) return undefined;
    const known = this.layouts.get(part);
    if (known) return known;
    const el = await this.load.xml(part);
    const rels = await this.load.rels(part);
    const masterPart = [...rels.values()].find((r) => r.type === 'slideMaster')?.target;
    const master = masterPart ? await this.master(masterPart) : { part: '', rels: new Map(), theme: readTheme(undefined), map: DEFAULT_COLOR_MAP, title: undefined, body: undefined, ph: new Map() };
    const byIdx = new Map<string, XmlElement>();
    const byType = new Map<string, XmlElement>();
    for (const sp of kids(path(el, 'cSld', 'spTree')).filter((k) => k.localName === 'sp' || k.localName === 'pic' || k.localName === 'graphicFrame')) {
      const p = kids(sp).find((k) => k.localName.startsWith('nv'));
      const ph = path(p, 'nvPr', 'ph');
      if (!ph) continue;
      if (attr(ph, 'idx')) byIdx.set(attr(ph, 'idx')!, sp);
      const t = attr(ph, 'type') ?? 'body';
      if (!byType.has(t)) byType.set(t, sp);
    }
    const info: LayoutInfo = { part, el, rels, master, map: colorMapOverride(el, master.map), byIdx, byType };
    this.layouts.set(part, info);
    return info;
  }

  presDefault(master: MasterInfo): Levels {
    const known = this.presDefaults.get(master.part);
    if (known) return known;
    const levels = readLevels(kid(this.presentation, 'defaultTextStyle'), { theme: master.theme, map: master.map });
    this.presDefaults.set(master.part, levels);
    return levels;
  }

  /** All the CSS for the document's `meta.styles`. */
  css(): string {
    const { cx, cy } = this.slideSize;
    const deck = [
      `.${this.prefix}::before{padding-top:${Math.round((cy / cx) * 100000) / 1000}%}`,
    ];
    return [...(this.mode === 'slide' ? [BASE_CSS, ...deck] : []), ...this.sheet.rules].join('\n');
  }
}

/** One slide's look. */
export class SlideLook {
  /** The deck's accent colours, for charts drawn from their data. */
  accents(): string[] {
    const colors = this.cc.theme.colors;
    return ['accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'].flatMap((k) => (colors[k] ? [`#${colors[k].toLowerCase()}`] : []));
  }

  readonly cc: ColorContext;
  readonly fc: FillContext;
  private z = Z_SLIDE;

  constructor(
    readonly deck: DeckLook,
    readonly slide: XmlElement,
    readonly rels: Map<string, Rel>,
    readonly layout: LayoutInfo | undefined,
    readonly number: number,
  ) {
    const master = layout?.master;
    this.cc = { theme: master?.theme ?? readTheme(undefined), map: colorMapOverride(slide, layout?.map ?? DEFAULT_COLOR_MAP) };
    this.fc = { cc: this.cc, image: deck.image(rels) };
  }

  get mode() {
    return this.deck.mode;
  }

  /** The placeholders a slide placeholder takes from: [master's, layout's] (outermost first). */
  inherited(ph: XmlElement | undefined, type: string | undefined): (XmlElement | undefined)[] {
    if (!ph || !this.layout) return [];
    const idx = attr(ph, 'idx');
    const t = attr(ph, 'type') ?? type;
    const layoutPh = (idx && this.layout.byIdx.get(idx)) || (t && this.layout.byType.get(t)) || this.layout.byType.get(normType(t));
    const lt = attr(path(kids(layoutPh).find((k) => k.localName.startsWith('nv')), 'nvPr', 'ph'), 'type') ?? t;
    const master = this.layout.master.ph;
    const masterPh = (lt && master.get(lt)) || master.get(normType(lt));
    return [masterPh, layoutPh];
  }

  /** A placeholder's position when the slide does not set one: its layout's, else its master's. */
  inheritedXfrm(ph: XmlElement | undefined, type: string | undefined): XmlElement | undefined {
    const [m, l] = this.inherited(ph, type);
    return path(l, 'spPr', 'xfrm') ?? kid(l, 'xfrm') ?? path(m, 'spPr', 'xfrm') ?? kid(m, 'xfrm');
  }

  nextZ() {
    return ++this.z;
  }

  /** The section's classes: the deck's and the slide's background. */
  sectionClasses(): string[] {
    if (!this.mode) return [];
    if (this.mode === 'colors') return [this.deck.prefix, ...this.deckFont()];
    const out = ['pptx-slide', this.deck.prefix, ...this.deckFont()];
    const bg = this.background();
    if (bg) {
      const cls = this.deck.sheet.cls([], (sel) => [`${sel}::before{background:${cssBackground(bg)}}`], 'b');
      if (cls) out.push(cls);
    }
    return out;
  }

  private deckFont(): string[] {
    const { theme } = this.cc;
    const color = this.cc.theme.colors[this.cc.map.tx1 ?? 'dk1'];
    const size = this.deck.units.pt(1800);
    const decls = [`font-family:${fontStack(theme.minor)}`, ...(color ? [`color:#${color.toLowerCase()}`] : [])];
    if (this.mode === 'slide') decls.push(`--pptx-font:${size}cqw`, 'font-size:var(--pptx-font)');
    const cls = this.deck.sheet.cls(decls, undefined, 'd');
    return cls ? [cls] : [];
  }

  /** The slide's background, else its layout's, else its master's. */
  private background(): Fill | undefined {
    const parts: [XmlElement | undefined, Map<string, Rel>][] = [
      [this.slide, this.rels],
      [this.layout?.el, this.layout?.rels ?? new Map()],
      [this.layout?.master.el, this.layout?.master.rels ?? new Map()],
    ];
    for (const [el, rels] of parts) {
      const bg = path(el, 'cSld', 'bg');
      if (!bg) continue;
      const fc: FillContext = { cc: this.cc, image: this.deck.image(rels) };
      const bgPr = kid(bg, 'bgPr');
      if (bgPr) {
        const fill = fillIn(bgPr, fc);
        if (fill) return fill;
      }
      const ref = kid(bg, 'bgRef');
      if (ref) {
        const idx = num(ref, 'idx') ?? 0;
        const ph = colorIn(ref, this.cc);
        const { theme } = this.cc;
        const item = idx >= 1001 ? theme.bgFills[idx - 1001] : idx > 0 ? theme.fills[idx - 1] : undefined;
        const fill = item ? fillOf(item, { ...fc, cc: { ...this.cc, ph } }) : ph ? ({ kind: 'solid', color: ph } as Fill) : undefined;
        if (fill) return fill;
      }
    }
    return undefined;
  }

  private cssOptions(body?: BodyStyle): CssOptions {
    return {
      sizes: this.mode === 'slide',
      fit: this.mode === 'slide' && this.deck.fit,
      fontScale: body?.autofit === 'norm' ? body.fontScale : undefined,
      lineReduction: body?.autofit === 'norm' ? body.lineReduction : undefined,
    };
  }

  /** Paragraph and run classes for a text body whose list styles come from `levels`. */
  styler(levels: Levels, body: BodyStyle | undefined, base: ParaStyle = { run: {} }): Styler {
    const units = this.deck.units;
    const sheet = this.deck.sheet;
    const o = this.cssOptions(body);
    return {
      para: (pPr, level) => mergePara(mergePara(base, levels[level]), readPara(pPr, this.cc)),
      run: (rPr, para) => sheet.cls(runCss(readRun(rPr, this.cc), para.run, units, o), undefined, 't'),
      paraClass: (p, opts = {}) => {
        if (!p) return undefined;
        const css = paraCss(p, units, { ...o, ...opts });
        return sheet.cls(css.decls, css.extra, 'p');
      },
    };
  }

  private levelsFor(sp: XmlElement, ph: XmlElement | undefined, type: string | undefined): Levels {
    const master = this.layout?.master;
    const base = !master ? [] : !ph ? this.deck.presDefault(master) : normType(type) === 'title' ? readLevels(master.title, this.cc) : readLevels(master.body, this.cc);
    const chain = [base, ...this.inherited(ph, type).map((el) => readLevels(path(el, 'txBody', 'lstStyle'), this.cc)), readLevels(path(sp, 'txBody', 'lstStyle'), this.cc)];
    return Array.from({ length: 9 }, (_, i) => chain.reduce<ParaStyle | undefined>((acc, lv) => (lv[i] ? mergePara(acc ?? { run: {} }, lv[i]) : acc), undefined));
  }

  /** A shape with text: its box (as on the slide) and its text styles. */
  textShape(sp: XmlElement, ph: XmlElement | undefined, type: string | undefined, box: Box, opts: { rot?: number; flipH?: boolean; flipV?: boolean } = {}): ShapeLook {
    if (!this.mode) return {};
    const inherited = this.inherited(ph, type);
    const body = mergeBody(...inherited.map((el) => readBody(path(el, 'txBody', 'bodyPr'))), readBody(path(sp, 'txBody', 'bodyPr')));
    const refs = styleRefs(kid(sp, 'style') ?? inherited.map((el) => kid(el, 'style')).filter(Boolean).pop(), this.fc);
    const base: ParaStyle = { run: { ...(refs.color && { color: refs.color }), ...(refs.font && { font: refs.font === 'major' ? this.cc.theme.major : this.cc.theme.minor }) } };
    const styler = this.styler(this.levelsFor(sp, ph, type), body, base);
    if (this.mode !== 'slide') return { styler };
    const u = this.deck.units;
    const z = this.nextZ();
    const decls = [
      ...this.boxDecls(box, z, opts.rot),
      `padding:${u.emu(body.tIns ?? 45720)}cqw ${u.emu(body.rIns ?? 91440)}cqw ${u.emu(body.bIns ?? 45720)}cqw ${u.emu(body.lIns ?? 91440)}cqw`,
      `align-content:${body.anchor === 'ctr' ? 'center' : body.anchor === 'b' ? 'end' : 'start'}`,
      ...(body.wrap === false ? ['white-space:nowrap'] : []),
      ...(body.vert && body.vert !== 'horz' ? ['writing-mode:vertical-rl'] : []),
    ];
    const geometry = this.geometry(sp, inherited, box, refs, opts);
    const cls = this.deck.sheet.cls(decls, geometry, 'x');
    return { box: ['pptx-box', 'pptx-text', cls].filter(Boolean).join(' '), styler, body, size: box };
  }

  /** A picture, table, chart or SmartArt: its box. */
  blockShape(el: XmlElement, kind: string, box: Box, opts: { rot?: number; flipH?: boolean; flipV?: boolean } = {}): string | undefined {
    if (this.mode !== 'slide') return undefined;
    const z = this.nextZ();
    const decls = this.boxDecls(box, z, opts.rot);
    const extra: ((sel: string) => string)[] = [];
    if (kind === 'picture') {
      const spPr = kid(el, 'spPr');
      const prst = attr(kid(spPr, 'prstGeom'), 'prst');
      const shape = cssShape(prst, box.cx, box.cy, adjustValues(kid(spPr, 'prstGeom')));
      if (shape?.kind === 'ellipse') decls.push('border-radius:50%');
      else if (shape?.kind === 'round') decls.push(`border-radius:${this.deck.units.emu(shape.radius)}cqw`);
      const line = mergeLine(lineOf(kid(spPr, 'ln'), this.fc), styleRefs(kid(el, 'style'), this.fc).line);
      if (line.fill && line.fill.kind !== 'none') {
        const w = this.deck.units.emu(line.width ?? 12700);
        decls.push(`outline:${w}cqw solid ${lineColor(line.fill)}`, `outline-offset:-${w / 2}cqw`);
      }
      const src = path(el, 'blipFill', 'srcRect');
      const crop = { l: (num(src, 'l') ?? 0) / 100000, t: (num(src, 't') ?? 0) / 100000, r: (num(src, 'r') ?? 0) / 100000, b: (num(src, 'b') ?? 0) / 100000 };
      const img: string[] = [];
      if (crop.l || crop.t || crop.r || crop.b) {
        const w = 1 - crop.l - crop.r || 1;
        const h = 1 - crop.t - crop.b || 1;
        img.push(`width:${pct(1 / w)}`, `height:${pct(1 / h)}`, `left:${pct(-crop.l / w)}`, `top:${pct(-crop.t / h)}`);
      }
      if (opts.flipH || opts.flipV) img.push(`transform:scale(${opts.flipH ? -1 : 1},${opts.flipV ? -1 : 1})`);
      if (img.length) extra.push((sel) => `${sel} img{${img.join(';')}}`);
    }
    if (kind === 'table') decls.push('border-collapse:collapse');
    const cls = this.deck.sheet.cls(decls, (sel) => extra.map((f) => f(sel)), 'x');
    return ['pptx-box', cls].filter(Boolean).join(' ');
  }

  private boxDecls(box: Box, z: number, rot?: number): string[] {
    const u = this.deck.units;
    return [
      `left:${u.emu(box.x)}cqw`, `top:${u.emu(box.y)}cqw`, `width:${u.emu(box.cx)}cqw`, `height:${u.emu(box.cy)}cqw`, `z-index:${z}`,
      ...(rot ? [`transform:rotate(${Math.round(rot * 100) / 100}deg)`] : []),
    ];
  }

  /**
   * A shape's fill and outline, drawn in its ::before (under its text): CSS for rectangles, rounded rectangles and
   * ellipses, an SVG picture for other shapes.
   */
  private geometry(sp: XmlElement, inherited: (XmlElement | undefined)[], box: Box, refs: { fill?: Fill; line?: Line }, opts: { flipH?: boolean; flipV?: boolean }, fc: FillContext = this.fc): (sel: string) => string[] {
    const spPr = kid(sp, 'spPr');
    const inheritedSpPr = inherited.map((el) => kid(el, 'spPr')).reverse();
    const geomHolder = [spPr, ...inheritedSpPr].find((s) => kid(s, 'prstGeom') || kid(s, 'custGeom'));
    const prstGeom = kid(geomHolder, 'prstGeom');
    const custGeom = kid(geomHolder, 'custGeom');
    const prst = attr(prstGeom, 'prst');
    const isLine = sp.localName === 'cxnSp' || (!!prst && LINE_PRESETS.test(prst));
    let fill = [spPr, ...inheritedSpPr].map((s) => fillIn(s, fc)).find(Boolean) ?? refs.fill;
    const line = mergeLine(...[spPr, ...inheritedSpPr].map((s) => lineOf(kid(s, 'ln'), fc)), refs.line);
    if (isLine) fill = undefined;
    const hasFill = !!fill && fill.kind !== 'none';
    const hasLine = !!line.fill && line.fill.kind !== 'none';
    if (!hasFill && !hasLine) return () => [];
    const u = this.deck.units;
    const css = !custGeom && !isLine ? cssShape(prst, box.cx, box.cy, adjustValues(prstGeom)) : undefined;
    if (css) {
      const decls = ['content:""', 'position:absolute', 'inset:0', 'z-index:-1', 'pointer-events:none', 'box-sizing:border-box'];
      if (hasFill) decls.push(`background:${cssBackground(fill!)}`);
      if (hasLine) decls.push(`border:${Math.max(u.emu(line.width ?? 12700), 0.05)}cqw ${dashStyle(line.dash)} ${lineColor(line.fill!)}`);
      if (css.kind === 'ellipse') decls.push('border-radius:50%');
      if (css.kind === 'round') decls.push(`border-radius:${u.emu(css.radius)}cqw`);
      return (sel) => [`${sel}::before{${decls.join(';')}}`];
    }
    const w = this.deck.px(box.cx);
    const h = this.deck.px(box.cy);
    const d = custGeom ? customPath(custGeom, w, h) : presetPath(prst ?? 'rect', w, h, adjustValues(prstGeom));
    if (!d) {
      this.deck.warnOnce(`Some shapes (${prst ?? 'custom'}) are drawn as rectangles`);
      return this.geometry(withRect(sp), [], box, refs, opts, fc);
    }
    const sw = hasLine ? Math.max(0.5, this.deck.px(line.width ?? 12700)) : 0;
    const heads = [line.head, line.tail].some((t) => t && t !== 'none');
    const pad = sw / 2 + (heads ? sw * 3 : 0) + 0.5;
    const svg = svgShape(d, w, h, pad, hasFill ? fill! : { kind: 'none' }, hasLine ? { ...line, sw } : undefined, opts);
    const inset = Math.round((pad / 9.6) * 1000) / 1000;
    return (sel) => [`${sel}::before{content:"";position:absolute;inset:-${inset}cqw;z-index:-1;pointer-events:none;background:url("data:image/svg+xml,${encodeURIComponent(svg)}") center/100% 100% no-repeat}`];
  }

  /** A drawn shape without text (a rectangle, a line, a picture on the master): an empty, hidden element. */
  decoration(el: XmlElement, box: Box, z: number, rels: Map<string, Rel>, opts: { rot?: number; flipH?: boolean; flipV?: boolean; text?: boolean } = {}): string {
    if (this.mode !== 'slide') return '';
    const fc: FillContext = { cc: this.cc, image: this.deck.image(rels) };
    const decls = this.boxDecls(box, z, opts.rot);
    const extra: ((sel: string) => string[])[] = [];
    if (el.localName === 'pic') {
      const url = this.deck.image(rels)(path(el, 'blipFill', 'blip'));
      if (!url) return '';
      decls.push(`background:url("${url}") center/100% 100% no-repeat`);
    } else {
      const ph = path(el, 'nvSpPr', 'nvPr', 'ph');
      const refs = styleRefs(kid(el, 'style'), fc);
      extra.push(this.geometry(el, ph ? this.inherited(ph, attr(ph, 'type')) : [], box, refs, opts, fc));
      // Text that is not content (a footer, a slide number, a label on the master) is drawn by CSS.
      const txBody = kid(el, 'txBody');
      const lines = kids(txBody, 'p').map((p) => kids(p).filter((r) => r.localName === 'r' || r.localName === 'fld').map((r) => kids(r, 't').map((t) => t.textContent ?? '').join('')).join(''));
      const text = lines.join('\n').trim();
      if (opts.text !== false && text) {
        const body = mergeBody(...(ph ? this.inherited(ph, attr(ph, 'type')) : []).map((s) => readBody(path(s, 'txBody', 'bodyPr'))), readBody(kid(txBody, 'bodyPr')));
        const levels = ph ? this.levelsFor(el, ph, attr(ph, 'type')) : this.levelsFor(el, undefined, undefined);
        const styler = this.styler(levels, body, { run: refs.color ? { color: refs.color } : {} });
        const first = kid(txBody, 'p');
        const para = styler.para(kid(first, 'pPr'), Number(attr(kid(first, 'pPr'), 'lvl') ?? 0));
        const run = readRun(kid(kids(first).find((r) => r.localName === 'r' || r.localName === 'fld'), 'rPr'), this.cc);
        const css = paraCss({ ...para, run: { ...para.run, ...Object.fromEntries(Object.entries(run).filter(([, v]) => v !== undefined)) } }, this.deck.units, { ...this.cssOptions(body), fit: false, noMargins: true });
        const u = this.deck.units;
        decls.push(
          `padding:${u.emu(body.tIns ?? 45720)}cqw ${u.emu(body.rIns ?? 91440)}cqw ${u.emu(body.bIns ?? 45720)}cqw ${u.emu(body.lIns ?? 91440)}cqw`,
          `align-content:${body.anchor === 'ctr' ? 'center' : body.anchor === 'b' ? 'end' : 'start'}`,
        );
        extra.push((sel) => [`${sel}::after{content:${cssString(text)};white-space:pre-line;${css.decls.join(';')}}`]);
      }
    }
    const cls = this.deck.sheet.cls(decls, (sel) => extra.flatMap((f) => f(sel)), 'g');
    return cls ? `<div class="pptx-deco ${cls}" aria-hidden="true"></div>` : '';
  }

  /**
   * SmartArt as PowerPoint last drew it (its saved drawing part): each shape a decoration over the diagram's box, its
   * text drawn by CSS (the diagram's text stays in the page as a list, out of sight).
   */
  smartArtDrawing(drawing: XmlElement | undefined, frame: Box, rels: Map<string, Rel>): string {
    if (this.mode !== 'slide' || !drawing) return '';
    const out: string[] = [];
    const visit = (container: XmlElement | undefined, place: (b: Box) => Box) => {
      for (const child of kids(container)) {
        if (child.localName === 'grpSp') visit(child, groupPlace(child, place));
        else if (child.localName === 'sp') {
          const xfrm = path(child, 'spPr', 'xfrm');
          const own = boxOf(xfrm);
          out.push(this.decoration(child, place({ ...own, x: frame.x + own.x, y: frame.y + own.y }), this.nextZ(), rels, flipsOf(xfrm)));
        }
      }
    };
    visit(kid(drawing, 'spTree'), (b) => b);
    return out.join('');
  }

  /** The master's and layout's own shapes (logos, bars, lines), unless the layout or slide hides them. */
  decorations(): string {
    if (this.mode !== 'slide' || !this.layout) return '';
    if (attr(this.slide, 'showMasterSp') === '0') return '';
    const out: string[] = [];
    const draw = (el: XmlElement | undefined, rels: Map<string, Rel>, z0: number) => {
      let z = z0;
      const visit = (container: XmlElement | undefined, place: (b: Box) => Box) => {
        for (const child of kids(container)) {
          if (child.localName === 'grpSp') visit(child, groupPlace(child, place));
          else if (child.localName === 'sp' || child.localName === 'pic' || child.localName === 'cxnSp') {
            if (path(kids(child).find((k) => k.localName.startsWith('nv')), 'nvPr', 'ph')) continue;
            const xfrm = path(child, 'spPr', 'xfrm');
            out.push(this.decoration(child, place(boxOf(xfrm)), ++z, rels, flipsOf(xfrm)));
          }
        }
      };
      visit(path(el, 'cSld', 'spTree'), (b) => b);
    };
    if (attr(this.layout.el, 'showMasterSp') !== '0') draw(this.layout.master.el, this.layout.master.rels, Z_MASTER);
    draw(this.layout.el, this.layout.rels, Z_LAYOUT);
    return out.join('');
  }

  /** A table's cell classes (cell fills, or the usual table style's banding) and its text styles. */
  table(tbl: XmlElement): { styler?: Styler; cell?: (tc: XmlElement, row: number, header: boolean) => string | undefined } {
    if (!this.mode) return {};
    const master = this.layout?.master;
    const styler = this.styler(master ? this.deck.presDefault(master) : [], undefined, { run: {} });
    if (this.mode !== 'slide') return { styler };
    const tblPr = kid(tbl, 'tblPr');
    const banded = attr(tblPr, 'bandRow') === '1';
    const styled = !!kid(tblPr, 'tableStyleId');
    const accent = this.cc.theme.colors.accent1 ?? '4472C4';
    const u = this.deck.units;
    return {
      styler,
      cell: (tc, row, header) => {
        const tcPr = kid(tc, 'tcPr');
        const fill = fillIn(tcPr, this.fc);
        const decls: string[] = [`padding:${u.emu(num(tcPr, 'marT') ?? 45720)}cqw ${u.emu(num(tcPr, 'marR') ?? 91440)}cqw ${u.emu(num(tcPr, 'marB') ?? 45720)}cqw ${u.emu(num(tcPr, 'marL') ?? 91440)}cqw`];
        if (fill) decls.push(`background:${cssBackground(fill)}`);
        else if (styled) {
          // The usual table style ("Medium Style 2 – Accent 1"): a strong header row, banded rows, white lines.
          const tint = (t: number) => mix(accent, t);
          decls.push(`background:${header ? `#${accent.toLowerCase()}` : banded && (row % 2 === 1) ? tint(0.4) : tint(0.2)}`, 'border:0.1cqw solid #fff');
          if (header) decls.push('color:#fff', 'font-weight:700');
        }
        const anchor = attr(tcPr, 'anchor');
        if (anchor) decls.push(`vertical-align:${anchor === 'ctr' ? 'middle' : anchor === 'b' ? 'bottom' : 'top'}`);
        return this.deck.sheet.cls(decls, undefined, 'c');
      },
    };
  }

  /** A rough check that a text box's text fits (the engine cannot measure fonts): average character widths. */
  overflows(look: ShapeLook, paragraphs: { text: string; style?: ParaStyle }[]): boolean {
    if (this.mode !== 'slide' || !look.size || !look.body || look.body.autofit === 'shape' || look.body.wrap === false) return false;
    const { body, size } = look;
    const px = (v: number) => this.deck.px(v);
    const width = px(size.cx - (body.lIns ?? 91440) - (body.rIns ?? 91440));
    const height = px(size.cy - (body.tIns ?? 45720) - (body.bIns ?? 45720));
    if (width <= 0 || height <= 0) return false;
    const scale = body.autofit === 'norm' ? (body.fontScale ?? 1) : 1;
    let total = 0;
    for (const p of paragraphs) {
      if (!p.text.trim()) continue;
      const fs = px(((p.style?.run.size ?? 1800) / 100) * 12700) * scale;
      const lineHeight = p.style?.line?.pts ? px((p.style.line.pts / 100) * 12700) : fs * 1.2 * (p.style?.line?.pct ?? 1);
      const avail = Math.max(fs, width - px(p.style?.marL ?? 0));
      const lines = Math.max(1, Math.ceil((p.text.length * fs * 0.5) / avail));
      const gap = (s?: { pct?: number; pts?: number }) => (s?.pts ? px((s.pts / 100) * 12700) : s?.pct ? s.pct * fs * 1.2 : 0);
      total += lines * lineHeight + gap(p.style?.before) + gap(p.style?.after);
    }
    return total > height * 1.25;
  }
}

const pct = (v: number) => `${Math.round(v * 100000) / 1000}%`;

function mix(hexColor: string, t: number): string {
  const c = [0, 2, 4].map((i) => parseInt(hexColor.slice(i, i + 2), 16));
  return `#${c.map((x) => Math.round(x * t + 255 * (1 - t)).toString(16).padStart(2, '0')).join('')}`;
}

function lineColor(fill: Fill): string {
  if (fill.kind === 'solid') return cssColor(fill.color);
  if (fill.kind === 'gradient') return cssColor(fill.stops[0].color);
  return 'currentColor';
}

const dashStyle = (dash?: string) => (!dash || dash === 'solid' ? 'solid' : /dot/i.test(dash) && !/dash/i.test(dash) ? 'dotted' : 'dashed');

/** Rotation and flips of a shape's transform. */
export function flipsOf(xfrm: XmlElement | undefined): { rot?: number; flipH?: boolean; flipV?: boolean } {
  const rot = (num(xfrm, 'rot') ?? 0) / 60000;
  return { ...(rot && { rot }), ...(attr(xfrm, 'flipH') === '1' && { flipH: true }), ...(attr(xfrm, 'flipV') === '1' && { flipV: true }) };
}

/** The same shape as a rectangle (for shapes not known here). */
function withRect(sp: XmlElement): XmlElement {
  const clone = sp.cloneNode(true) as XmlElement;
  const spPr = kid(clone, 'spPr');
  for (const g of [kid(spPr, 'prstGeom'), kid(spPr, 'custGeom')]) if (g) spPr!.removeChild(g);
  return clone;
}

function svgShape(d: string, w: number, h: number, pad: number, fill: Fill, line: (Line & { sw: number }) | undefined, opts: { flipH?: boolean; flipV?: boolean }): string {
  const r = (n: number) => Math.round(n * 100) / 100;
  const defs: string[] = [];
  let paint = 'none';
  if (fill.kind === 'solid') paint = cssColor(fill.color);
  else if (fill.kind === 'gradient') {
    const stops = fill.stops.map((s) => `<stop offset="${r(s.pos)}%" stop-color="${cssColor(s.color)}"/>`).join('');
    defs.push(fill.radial ? `<radialGradient id="f">${stops}</radialGradient>` : `<linearGradient id="f" gradientTransform="rotate(${r(fill.angle)} .5 .5)">${stops}</linearGradient>`);
    paint = 'url(#f)';
  } else if (fill.kind === 'image') {
    defs.push(`<pattern id="f" patternUnits="objectBoundingBox" width="1" height="1"><image href="${escapeHtml(fill.url)}" width="${r(w)}" height="${r(h)}" preserveAspectRatio="none"/></pattern>`);
    paint = 'url(#f)';
  }
  let stroke = '';
  if (line?.fill) {
    const sw = line.sw;
    const dash: Record<string, string> = { dash: `${4 * sw} ${3 * sw}`, sysDash: `${3 * sw} ${sw}`, dot: `${sw} ${2 * sw}`, sysDot: `${sw} ${sw}`, lgDash: `${8 * sw} ${3 * sw}`, dashDot: `${4 * sw} ${3 * sw} ${sw} ${3 * sw}` };
    const color = lineColor(line.fill);
    stroke = ` stroke="${color}" stroke-width="${r(sw)}" stroke-linejoin="round"${line.dash && dash[line.dash] ? ` stroke-dasharray="${dash[line.dash]}"` : ''}`;
    const marker = (id: string) => `<marker id="${id}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="3" markerHeight="3" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${color}"/></marker>`;
    if (line.tail && line.tail !== 'none') {
      defs.push(marker('t'));
      stroke += ' marker-end="url(#t)"';
    }
    if (line.head && line.head !== 'none') {
      defs.push(marker('h'));
      stroke += ' marker-start="url(#h)"';
    }
  }
  const flip = opts.flipH || opts.flipV ? ` transform="translate(${opts.flipH ? r(w) : 0},${opts.flipV ? r(h) : 0}) scale(${opts.flipH ? -1 : 1},${opts.flipV ? -1 : 1})"` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${r(-pad)} ${r(-pad)} ${r(w + 2 * pad)} ${r(h + 2 * pad)}" preserveAspectRatio="none">${defs.length ? `<defs>${defs.join('')}</defs>` : ''}<path d="${d}" fill="${paint}" fill-rule="evenodd"${stroke}${flip}/></svg>`;
}

export type { Rgba };
