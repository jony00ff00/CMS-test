// How a deck looks (PowerPoint L3 / L4): theme colours and fonts, fills and lines, the text style chain, text box
// settings, all turned into CSS classes. The importer (pptx.ts) uses these to give slides brought in "as on the
// slide" their look, or, in reading order, just the deck's fonts and colours. The CSS goes in the document's
// `meta.styles`, so the HTML only gets class names.
//
// Sizes use container query units (`cqw`, a hundredth of the slide's width): a slide is a size container, so the
// same CSS fits a small preview and a full-screen slide without a script.
import { attr, kid, kids, num, path, type XmlElement } from './pptx-xml';

// ---------------------------------------------------------------------------------------------
// Colours

export interface Rgba {
  r: number;
  g: number;
  b: number;
  /** 0..1 */
  a: number;
}

export interface Theme {
  /** dk1, lt1, dk2, lt2, accent1..6, hlink, folHlink → "RRGGBB". */
  colors: Record<string, string>;
  /** Heading and body fonts. */
  major: string;
  minor: string;
  /** The theme's fill, line and background styles (shapes refer to them by number in `<p:style>` / `<p:bgRef>`). */
  fills: XmlElement[];
  lines: XmlElement[];
  bgFills: XmlElement[];
}

export const DEFAULT_THEME: Theme = {
  colors: {
    dk1: '000000', lt1: 'FFFFFF', dk2: '44546A', lt2: 'E7E6E6', accent1: '4472C4', accent2: 'ED7D31', accent3: 'A5A5A5',
    accent4: 'FFC000', accent5: '5B9BD5', accent6: '70AD47', hlink: '0563C1', folHlink: '954F72',
  },
  major: 'Calibri Light',
  minor: 'Calibri',
  fills: [],
  lines: [],
  bgFills: [],
};

export function readTheme(theme: XmlElement | undefined): Theme {
  const el = kid(theme, 'themeElements');
  if (!el) return DEFAULT_THEME;
  const colors = { ...DEFAULT_THEME.colors };
  for (const c of kids(kid(el, 'clrScheme'))) {
    const srgb = kid(c, 'srgbClr');
    const sys = kid(c, 'sysClr');
    const v = srgb ? attr(srgb, 'val') : sys ? (attr(sys, 'lastClr') ?? (attr(sys, 'val') === 'window' ? 'FFFFFF' : '000000')) : undefined;
    if (v && /^[0-9a-f]{6}$/i.test(v)) colors[c.localName] = v.toUpperCase();
  }
  const fonts = kid(el, 'fontScheme');
  const fmt = kid(el, 'fmtScheme');
  return {
    colors,
    major: attr(path(fonts, 'majorFont', 'latin'), 'typeface') || DEFAULT_THEME.major,
    minor: attr(path(fonts, 'minorFont', 'latin'), 'typeface') || DEFAULT_THEME.minor,
    fills: kids(kid(fmt, 'fillStyleLst')),
    lines: kids(kid(fmt, 'lnStyleLst')),
    bgFills: kids(kid(fmt, 'bgFillStyleLst')),
  };
}

/** Which theme colour bg1, tx1, … stand for (a master's `<p:clrMap>`, a layout's or slide's override). */
export type ColorMap = Record<string, string>;
export const DEFAULT_COLOR_MAP: ColorMap = {
  bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2', accent1: 'accent1', accent2: 'accent2', accent3: 'accent3',
  accent4: 'accent4', accent5: 'accent5', accent6: 'accent6', hlink: 'hlink', folHlink: 'folHlink',
};

export function readColorMap(clrMap: XmlElement | undefined, base: ColorMap = DEFAULT_COLOR_MAP): ColorMap {
  if (!clrMap) return base;
  const out = { ...base };
  for (const key of Object.keys(DEFAULT_COLOR_MAP)) {
    const v = attr(clrMap, key);
    if (v) out[key] = v;
  }
  return out;
}

/** A layout's or slide's `<p:clrMapOvr>`: an override, or the master's map. */
export const colorMapOverride = (holder: XmlElement | undefined, base: ColorMap) => readColorMap(path(holder, 'clrMapOvr', 'overrideClrMapping'), base);

export interface ColorContext {
  theme: Theme;
  map: ColorMap;
  /** The colour a theme style is used with (`phClr`). */
  ph?: Rgba;
}

const PRESET_COLORS: Record<string, string> = {
  black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF', yellow: 'FFFF00', gray: '808080',
  grey: '808080', orange: 'FFA500', purple: '800080', navy: '000080', silver: 'C0C0C0', maroon: '800000', teal: '008080',
  ltGray: 'D3D3D3', dkGray: 'A9A9A9', cyan: '00FFFF', magenta: 'FF00FF', lime: '00FF00', olive: '808000',
};

const hex = (v: string | undefined): Rgba | undefined =>
  v && /^[0-9a-f]{6}$/i.test(v) ? { r: parseInt(v.slice(0, 2), 16), g: parseInt(v.slice(2, 4), 16), b: parseInt(v.slice(4, 6), 16), a: 1 } : undefined;

const COLOR_TAGS = new Set(['srgbClr', 'schemeClr', 'sysClr', 'prstClr', 'scrgbClr', 'hslClr']);

/** The colour inside an element that holds one (`<a:solidFill>`, `<a:buClr>`, `<a:gs>`, …). */
export function colorIn(holder: XmlElement | undefined, cc: ColorContext): Rgba | undefined {
  const c = kids(holder).find((k) => COLOR_TAGS.has(k.localName));
  return c ? colorOf(c, cc) : undefined;
}

function colorOf(c: XmlElement, cc: ColorContext): Rgba | undefined {
  let base: Rgba | undefined;
  switch (c.localName) {
    case 'srgbClr':
      base = hex(attr(c, 'val'));
      break;
    case 'schemeClr': {
      const v = attr(c, 'val') ?? '';
      base = v === 'phClr' ? (cc.ph ? { ...cc.ph } : undefined) : hex(cc.theme.colors[cc.map[v] ?? v]);
      break;
    }
    case 'sysClr':
      base = hex(attr(c, 'lastClr') ?? (attr(c, 'val') === 'window' ? 'FFFFFF' : '000000'));
      break;
    case 'prstClr':
      base = hex(PRESET_COLORS[attr(c, 'val') ?? '']);
      break;
    case 'scrgbClr': {
      // Linear RGB in percent.
      const ch = (n: string) => {
        const l = Math.max(0, Math.min(1, (num(c, n) ?? 0) / 100000));
        return Math.round(255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055));
      };
      base = { r: ch('r'), g: ch('g'), b: ch('b'), a: 1 };
      break;
    }
    case 'hslClr':
      base = { ...fromHsl((num(c, 'hue') ?? 0) / 60000 / 360, (num(c, 'sat') ?? 0) / 100000, (num(c, 'lum') ?? 0) / 100000), a: 1 };
      break;
  }
  return base && applyMods(base, kids(c));
}

function toHsl({ r, g, b }: Rgba): [number, number, number] {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return [h / 6, s, l];
}

function fromHsl(h: number, s: number, l: number): { r: number; g: number; b: number } {
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  [s, l] = [clamp(s), clamp(l)];
  h = ((h % 1) + 1) % 1;
  if (s === 0) return { r: Math.round(l * 255), g: Math.round(l * 255), b: Math.round(l * 255) };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const t = (x: number) => {
    x = ((x % 1) + 1) % 1;
    const v = x < 1 / 6 ? p + (q - p) * 6 * x : x < 1 / 2 ? q : x < 2 / 3 ? p + (q - p) * (2 / 3 - x) * 6 : p;
    return Math.round(v * 255);
  };
  return { r: t(h + 1 / 3), g: t(h), b: t(h - 1 / 3) };
}

/** Colour modifiers: lumMod / lumOff (as PowerPoint's "Lighter 40%"), tint, shade, saturation, alpha. */
function applyMods(c: Rgba, mods: XmlElement[]): Rgba {
  let out = { ...c };
  const hsl = (f: (h: number, s: number, l: number) => [number, number, number]) => {
    const [h, s, l] = f(...toHsl(out));
    out = { ...fromHsl(h, s, l), a: out.a };
  };
  for (const m of mods) {
    const v = (num(m, 'val') ?? 0) / 100000;
    const each = (f: (x: number) => number) => {
      out = { r: Math.round(Math.max(0, Math.min(255, f(out.r)))), g: Math.round(Math.max(0, Math.min(255, f(out.g)))), b: Math.round(Math.max(0, Math.min(255, f(out.b)))), a: out.a };
    };
    switch (m.localName) {
      case 'lumMod':
        hsl((h, s, l) => [h, s, l * v]);
        break;
      case 'lumOff':
        hsl((h, s, l) => [h, s, l + v]);
        break;
      case 'satMod':
        hsl((h, s, l) => [h, s * v, l]);
        break;
      case 'satOff':
        hsl((h, s, l) => [h, s + v, l]);
        break;
      case 'hueOff':
        hsl((h, s, l) => [h + (num(m, 'val') ?? 0) / 60000 / 360, s, l]);
        break;
      case 'tint':
        each((x) => x * v + 255 * (1 - v));
        break;
      case 'shade':
        each((x) => x * v);
        break;
      case 'inv':
        each((x) => 255 - x);
        break;
      case 'gray': {
        const y = 0.299 * out.r + 0.587 * out.g + 0.114 * out.b;
        each(() => y);
        break;
      }
      case 'alpha':
        out.a = v;
        break;
      case 'alphaMod':
        out.a *= v;
        break;
      case 'alphaOff':
        out.a = Math.max(0, Math.min(1, out.a + v));
        break;
    }
  }
  return out;
}

const round = (n: number, digits = 3) => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};

export function cssColor(c: Rgba): string {
  if (c.a >= 0.999) return `#${[c.r, c.g, c.b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
  return `rgb(${c.r} ${c.g} ${c.b} / ${round(c.a)})`;
}

// ---------------------------------------------------------------------------------------------
// Fills and lines

export type Fill =
  | { kind: 'none' }
  | { kind: 'solid'; color: Rgba }
  | { kind: 'gradient'; stops: { pos: number; color: Rgba }[]; angle: number; radial: boolean }
  | { kind: 'image'; url: string };

export interface FillContext {
  cc: ColorContext;
  /** A picture fill's image as a URL (`asset:<id>`), stored by the importer. */
  image?: (blip: XmlElement | undefined) => string | undefined;
  /** The fill of the group a shape is in (`<a:grpFill>`). */
  group?: Fill;
}

const FILL_TAGS = new Set(['noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill']);

/** The fill set inside `holder` (`<p:spPr>`, `<a:ln>`, `<p:bgPr>`, `<a:tcPr>`), or undefined when it sets none. */
export function fillIn(holder: XmlElement | undefined, fc: FillContext): Fill | undefined {
  const f = kids(holder).find((k) => FILL_TAGS.has(k.localName));
  return f && fillOf(f, fc);
}

export function fillOf(f: XmlElement, fc: FillContext): Fill | undefined {
  switch (f.localName) {
    case 'noFill':
      return { kind: 'none' };
    case 'solidFill': {
      const color = colorIn(f, fc.cc);
      return color ? { kind: 'solid', color } : undefined;
    }
    case 'gradFill': {
      const stops = kids(kid(f, 'gsLst'), 'gs')
        .map((gs) => ({ pos: (num(gs, 'pos') ?? 0) / 1000, color: colorIn(gs, fc.cc) }))
        .filter((s): s is { pos: number; color: Rgba } => !!s.color)
        .sort((a, b) => a.pos - b.pos);
      if (stops.length === 0) return undefined;
      if (stops.length === 1) return { kind: 'solid', color: stops[0].color };
      const lin = kid(f, 'lin');
      return { kind: 'gradient', stops, angle: (num(lin, 'ang') ?? 0) / 60000, radial: !lin && !!kid(f, 'path') };
    }
    case 'blipFill': {
      const url = fc.image?.(kid(f, 'blip'));
      return url ? { kind: 'image', url } : undefined;
    }
    case 'pattFill': {
      const color = colorIn(kid(f, 'fgClr'), fc.cc);
      return color ? { kind: 'solid', color } : undefined;
    }
    case 'grpFill':
      return fc.group;
    default:
      return undefined;
  }
}

/** A fill as a CSS `background`. */
export function cssBackground(fill: Fill): string {
  switch (fill.kind) {
    case 'none':
      return 'transparent';
    case 'solid':
      return cssColor(fill.color);
    case 'gradient': {
      const stops = fill.stops.map((s) => `${cssColor(s.color)} ${round(s.pos, 1)}%`).join(', ');
      // DrawingML angles start at "left to right" and go clockwise; CSS starts at "to top".
      return fill.radial ? `radial-gradient(circle, ${stops})` : `linear-gradient(${round((fill.angle + 90) % 360, 2)}deg, ${stops})`;
    }
    case 'image':
      return `url("${fill.url}") center / 100% 100% no-repeat`;
  }
}

export interface Line {
  /** EMU; PowerPoint's default is 12700 (1 pt). */
  width?: number;
  fill?: Fill;
  dash?: string;
  head?: string;
  tail?: string;
}

export function lineOf(ln: XmlElement | undefined, fc: FillContext): Line {
  if (!ln) return {};
  return defined({
    width: num(ln, 'w'),
    fill: fillIn(ln, fc),
    dash: attr(kid(ln, 'prstDash'), 'val'),
    head: attr(kid(ln, 'headEnd'), 'type'),
    tail: attr(kid(ln, 'tailEnd'), 'type'),
  });
}

export const mergeLine = (...lines: (Line | undefined)[]): Line => Object.assign({}, ...lines.filter(Boolean).reverse().map((l) => defined(l!)));

/** A shape's `<p:style>`: the theme's fill / line by number, with a colour, and the font colour. */
export function styleRefs(style: XmlElement | undefined, fc: FillContext): { fill?: Fill; line?: Line; color?: Rgba; font?: 'major' | 'minor' } {
  if (!style) return {};
  const { theme } = fc.cc;
  const out: { fill?: Fill; line?: Line; color?: Rgba; font?: 'major' | 'minor' } = {};
  const fillRef = kid(style, 'fillRef');
  if (fillRef) {
    const idx = num(fillRef, 'idx') ?? 0;
    const ph = colorIn(fillRef, fc.cc);
    const item = idx >= 1001 ? theme.bgFills[idx - 1001] : idx > 0 ? theme.fills[idx - 1] : undefined;
    out.fill = idx === 0 ? { kind: 'none' } : item ? fillOf(item, { ...fc, cc: { ...fc.cc, ph } }) : ph ? { kind: 'solid', color: ph } : undefined;
  }
  const lnRef = kid(style, 'lnRef');
  if (lnRef) {
    const idx = num(lnRef, 'idx') ?? 0;
    const ph = colorIn(lnRef, fc.cc);
    const item = idx > 0 ? theme.lines[idx - 1] : undefined;
    out.line = idx === 0 ? { fill: { kind: 'none' } } : item ? lineOf(item, { ...fc, cc: { ...fc.cc, ph } }) : ph ? { width: 12700, fill: { kind: 'solid', color: ph } } : undefined;
  }
  const fontRef = kid(style, 'fontRef');
  if (fontRef) {
    out.color = colorIn(fontRef, fc.cc);
    const idx = attr(fontRef, 'idx');
    if (idx === 'major' || idx === 'minor') out.font = idx;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Text styles: presentation defaults → master text styles → master placeholder → layout placeholder → the shape's
// list styles → the paragraph → the run.

export interface RunStyle {
  /** Hundredths of a point. */
  size?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  font?: string;
  color?: Rgba;
  caps?: 'all' | 'small' | 'none';
  /** Letter spacing, hundredths of a point. */
  spacing?: number;
}

/** Line or paragraph spacing: a share of a line (1 = single), or points (hundredths). */
export interface Spacing {
  pct?: number;
  pts?: number;
}

export interface Bullet {
  none?: boolean;
  char?: string;
  font?: string;
  auto?: string;
  color?: Rgba;
  /** A share of the text size. */
  size?: number;
}

export interface ParaStyle {
  align?: string;
  /** EMU. */
  marL?: number;
  indent?: number;
  line?: Spacing;
  before?: Spacing;
  after?: Spacing;
  bullet?: Bullet;
  run: RunStyle;
}

export type Levels = (ParaStyle | undefined)[];

function defined<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

const bool = (v: string | undefined) => (v === undefined ? undefined : v === '1' || v === 'true');

/** "+mj-lt" and friends are the theme's heading / body fonts. */
export function themeFont(name: string | undefined, theme: Theme): string | undefined {
  if (!name) return undefined;
  if (name.startsWith('+mj')) return theme.major;
  if (name.startsWith('+mn')) return theme.minor;
  return name;
}

export function readRun(rPr: XmlElement | undefined, cc: ColorContext): RunStyle {
  if (!rPr) return {};
  const u = attr(rPr, 'u');
  const strike = attr(rPr, 'strike');
  const cap = attr(rPr, 'cap');
  const grad = kid(rPr, 'gradFill');
  return defined({
    size: num(rPr, 'sz'),
    bold: bool(attr(rPr, 'b')),
    italic: bool(attr(rPr, 'i')),
    underline: u === undefined ? undefined : u !== 'none',
    strike: strike === undefined ? undefined : strike !== 'noStrike',
    font: themeFont(attr(kid(rPr, 'latin'), 'typeface'), cc.theme),
    color: colorIn(kid(rPr, 'solidFill'), cc) ?? (grad ? colorIn(kid(kid(grad, 'gsLst'), 'gs'), cc) : undefined),
    caps: cap === 'all' || cap === 'small' || cap === 'none' ? cap : undefined,
    spacing: num(rPr, 'spc'),
  });
}

const spacing = (el: XmlElement | undefined): Spacing | undefined => {
  if (!el) return undefined;
  const pct = num(kid(el, 'spcPct'), 'val');
  const pts = num(kid(el, 'spcPts'), 'val');
  return pct !== undefined ? { pct: pct / 100000 } : pts !== undefined ? { pts } : undefined;
};

export function readPara(pPr: XmlElement | undefined, cc: ColorContext): ParaStyle {
  if (!pPr) return { run: {} };
  const bullet: Bullet = defined({
    none: kid(pPr, 'buNone') ? true : undefined,
    char: attr(kid(pPr, 'buChar'), 'char'),
    auto: attr(kid(pPr, 'buAutoNum'), 'type'),
    font: attr(kid(pPr, 'buFont'), 'typeface'),
    color: colorIn(kid(pPr, 'buClr'), cc),
    size: num(kid(pPr, 'buSzPct'), 'val') !== undefined ? num(kid(pPr, 'buSzPct'), 'val')! / 100000 : undefined,
  });
  return defined({
    align: attr(pPr, 'algn'),
    marL: num(pPr, 'marL'),
    indent: num(pPr, 'indent'),
    line: spacing(kid(pPr, 'lnSpc')),
    before: spacing(kid(pPr, 'spcBef')),
    after: spacing(kid(pPr, 'spcAft')),
    bullet: Object.keys(bullet).length ? bullet : undefined,
    run: readRun(kid(pPr, 'defRPr'), cc),
  });
}

export function mergePara(a: ParaStyle, b: ParaStyle | undefined): ParaStyle {
  if (!b) return a;
  let bullet = a.bullet;
  if (b.bullet) {
    // A new bullet character or numbering turns "no bullet" off, and the other way round.
    const base = b.bullet.none ? {} : b.bullet.char || b.bullet.auto ? { ...a.bullet, none: undefined } : { ...a.bullet };
    bullet = defined({ ...base, ...b.bullet });
  }
  const { run, bullet: _b, ...rest } = b;
  return { ...a, ...defined(rest), ...(bullet && { bullet }), run: { ...a.run, ...defined(run) } };
}

/** A list style (`<a:lstStyle>`, `<p:titleStyle>`, …): one paragraph style per level. */
export function readLevels(lst: XmlElement | undefined, cc: ColorContext): Levels {
  if (!lst) return [];
  const def = kid(lst, 'defPPr');
  return Array.from({ length: 9 }, (_, i) => {
    const l = kid(lst, `lvl${i + 1}pPr`);
    if (!l && !def) return undefined;
    return mergePara(def ? readPara(def, cc) : { run: {} }, l ? readPara(l, cc) : undefined);
  });
}

/** Text box settings: where the text sits, its margins, wrapping, autofit. */
export interface BodyStyle {
  anchor?: string;
  /** EMU; PowerPoint's defaults are 91440 left / right and 45720 top / bottom. */
  lIns?: number;
  tIns?: number;
  rIns?: number;
  bIns?: number;
  wrap?: boolean;
  vert?: string;
  autofit?: 'norm' | 'shape' | 'none';
  fontScale?: number;
  lineReduction?: number;
}

export function readBody(bodyPr: XmlElement | undefined): BodyStyle {
  if (!bodyPr) return {};
  const norm = kid(bodyPr, 'normAutofit');
  return defined({
    anchor: attr(bodyPr, 'anchor'),
    lIns: num(bodyPr, 'lIns'),
    tIns: num(bodyPr, 'tIns'),
    rIns: num(bodyPr, 'rIns'),
    bIns: num(bodyPr, 'bIns'),
    wrap: attr(bodyPr, 'wrap') === undefined ? undefined : attr(bodyPr, 'wrap') !== 'none',
    vert: attr(bodyPr, 'vert'),
    autofit: norm ? 'norm' : kid(bodyPr, 'spAutoFit') ? 'shape' : kid(bodyPr, 'noAutofit') ? 'none' : undefined,
    fontScale: norm && num(norm, 'fontScale') !== undefined ? num(norm, 'fontScale')! / 100000 : undefined,
    lineReduction: norm && num(norm, 'lnSpcReduction') !== undefined ? num(norm, 'lnSpcReduction')! / 100000 : undefined,
  });
}

export const mergeBody = (...bodies: BodyStyle[]): BodyStyle => Object.assign({}, ...bodies.map(defined));

// ---------------------------------------------------------------------------------------------
// CSS

/** Sizes on a slide of a given width, in `cqw` (hundredths of the slide's width). */
export class Units {
  constructor(readonly slideWidth: number) {}
  /** EMU → cqw. */
  emu(v: number): number {
    return round((v / this.slideWidth) * 100, 3);
  }
  /** Hundredths of a point → cqw. */
  pt(v: number): number {
    return this.emu((v / 100) * 12700);
  }
}

/** Generated classes, one per distinct set of declarations. */
export class CssSheet {
  private byKey = new Map<string, string>();
  private count = 0;
  readonly rules: string[] = [];
  constructor(readonly prefix: string) {}

  /** A class for these declarations (plus rules for its pseudo-elements), or undefined when there are none. */
  cls(decls: string[], extra: (sel: string) => string[] = () => [], letter = 'c'): string | undefined {
    const ds = decls.filter(Boolean);
    const probe = extra('&');
    if (!ds.length && !probe.length) return undefined;
    const key = `${letter}|${ds.join(';')}|${probe.join('')}`;
    const known = this.byKey.get(key);
    if (known) return known;
    const name = `${this.prefix}-${letter}${++this.count}`;
    this.byKey.set(key, name);
    if (ds.length) this.rules.push(`.${name}{${ds.join(';')}}`);
    this.rules.push(...extra(`.${name}`));
    return name;
  }

  add(rule: string) {
    this.rules.push(rule);
  }
}

/** A font name and fallbacks that look alike (Carlito and Caladea have Calibri's and Cambria's sizes). */
export function fontStack(name: string): string {
  const alike: Record<string, string> = { calibri: 'Carlito', 'calibri light': 'Carlito', cambria: 'Caladea', arial: 'Liberation Sans', 'times new roman': 'Liberation Serif', 'courier new': 'Liberation Mono' };
  const generic = /courier|consol|mono|code/i.test(name) ? 'monospace' : /times|georgia|garamond|cambria|palatino|book|serif|minion/i.test(name) ? 'serif' : 'sans-serif';
  const twin = alike[name.toLowerCase()];
  return [`"${name.replace(/"/g, '')}"`, ...(twin ? [`"${twin}"`] : []), generic].join(',');
}

export interface CssOptions {
  /** Sizes, spacing and indents ("as on the slide"); off: only fonts, colours and alignment. */
  sizes: boolean;
  /** Font sizes follow the fit-text script's `--fit`. */
  fit: boolean;
  /** Text box autofit: font scale and line spacing reduction. */
  fontScale?: number;
  lineReduction?: number;
}

const sameColor = (a?: Rgba, b?: Rgba) => (a && b ? cssColor(a) === cssColor(b) : a === b);

const size = (v: number, u: Units, o: CssOptions) => {
  const cq = round(u.pt(v) * (o.fontScale ?? 1), 3);
  return o.fit ? `calc(${cq}cqw * var(--fit, 1))` : `${cq}cqw`;
};

/** A run's look, only what differs from `base` (the paragraph's). */
export function runCss(r: RunStyle, base: RunStyle | undefined, u: Units, o: CssOptions): string[] {
  const out: string[] = [];
  const differs = <K extends keyof RunStyle>(k: K) => r[k] !== undefined && r[k] !== base?.[k];
  if (o.sizes && differs('size')) out.push(`font-size:${size(r.size!, u, o)}`);
  if (differs('bold')) out.push(`font-weight:${r.bold ? 700 : 400}`);
  if (differs('italic')) out.push(`font-style:${r.italic ? 'italic' : 'normal'}`);
  if (differs('underline') || differs('strike')) {
    const under = r.underline ?? base?.underline;
    const strike = r.strike ?? base?.strike;
    out.push(`text-decoration-line:${[under && 'underline', strike && 'line-through'].filter(Boolean).join(' ') || 'none'}`);
  }
  if (differs('font')) out.push(`font-family:${fontStack(r.font!)}`);
  if (r.color && !sameColor(r.color, base?.color)) out.push(`color:${cssColor(r.color)}`);
  if (differs('caps')) out.push(r.caps === 'small' ? 'font-variant:small-caps' : `text-transform:${r.caps === 'all' ? 'uppercase' : 'none'}`);
  if (o.sizes && differs('spacing')) out.push(`letter-spacing:${u.pt(r.spacing!)}cqw`);
  return out;
}

const ALIGN: Record<string, string> = { l: 'left', ctr: 'center', r: 'right', just: 'justify', dist: 'justify', justLow: 'justify', thaiDist: 'justify' };

/** Symbol fonts' bullet characters as the characters they show. */
const SYMBOL_BULLETS: Record<string, string> = {
  '§': '■', Ø: '➢', ü: '✓', q: '❑', v: '❖', n: '■', l: '●', o: '○', Ü: '➢', è: '➔', à: '➔', Ÿ: '•', w: '◆', u: '◆', ª: '★', '·': '•', '': '•',
};
const AUTO_NUMBERS: [RegExp, string][] = [
  [/^alphaLc/, 'lower-alpha'], [/^alphaUc/, 'upper-alpha'], [/^romanLc/, 'lower-roman'], [/^romanUc/, 'upper-roman'], [/./, 'decimal'],
];

export function bulletChar(b: Bullet): string | undefined {
  if (!b.char) return undefined;
  let ch = b.char;
  // Symbol fonts in the private use area (U+F0xx) and their ASCII equivalents.
  if (ch.length === 1 && ch.charCodeAt(0) >= 0xf000 && ch.charCodeAt(0) <= 0xf0ff) ch = String.fromCharCode(ch.charCodeAt(0) - 0xf000);
  if (/wingdings|symbol|webdings/i.test(b.font ?? '') || SYMBOL_BULLETS[ch] === '•') ch = SYMBOL_BULLETS[ch] ?? (/[a-z0-9]/i.test(ch) ? '•' : ch);
  return ch;
}

export interface ParaCssOptions extends CssOptions {
  /** A list item (bullets) or a paragraph. */
  list?: boolean;
  /** The `marL` of the list item this one is nested in (margins are relative to it). */
  parentMarL?: number;
  /** Leave margins and indents out (an element that is also the text box, e.g. a title). */
  noMargins?: boolean;
}

/** A paragraph's look: alignment, spacing, indents, bullet, and its text's look. */
export function paraCss(p: ParaStyle, u: Units, o: ParaCssOptions): { decls: string[]; extra: (sel: string) => string[] } {
  const out: string[] = [];
  if (p.align && ALIGN[p.align]) out.push(`text-align:${ALIGN[p.align]}`);
  if (o.sizes) {
    const lineFactor = 1 - (o.lineReduction ?? 0);
    if (p.line?.pct !== undefined) out.push(`line-height:${round(p.line.pct * 1.2 * lineFactor, 3)}`);
    else if (p.line?.pts !== undefined) out.push(`line-height:${round(u.pt(p.line.pts) * lineFactor, 3)}cqw`);
    if (!o.noMargins) {
      const gap = (s: Spacing | undefined) => (s?.pts !== undefined ? `${u.pt(s.pts)}cqw` : s?.pct !== undefined ? `${round(s.pct * 1.2, 3)}em` : '0');
      out.push(`margin-top:${gap(p.before)}`, `margin-bottom:${gap(p.after)}`);
      const marL = p.marL ?? 0;
      if (o.list) out.push(`margin-left:${u.emu(marL - (o.parentMarL ?? 0))}cqw`);
      else {
        out.push(`margin-left:${u.emu(marL)}cqw`);
        if (p.indent) out.push(`text-indent:${u.emu(p.indent)}cqw`);
      }
    }
  }
  if (o.list && p.bullet) {
    const ch = bulletChar(p.bullet);
    if (p.bullet.none) out.push('list-style-type:none');
    else if (ch) out.push(`list-style-type:"${ch.replace(/["\\]/g, '\\$&')}  "`);
    else if (p.bullet.auto) out.push(`list-style-type:${AUTO_NUMBERS.find(([re]) => re.test(p.bullet!.auto!))![1]}`);
  }
  out.push(...runCss(p.run, undefined, u, o));
  const marker: string[] = [];
  if (o.list && p.bullet?.color) marker.push(`color:${cssColor(p.bullet.color)}`);
  if (o.list && o.sizes && p.bullet?.size) marker.push(`font-size:${round(p.bullet.size, 3)}em`);
  return { decls: out, extra: (sel) => (marker.length ? [`${sel}::marker{${marker.join(';')}}`] : []) };
}
