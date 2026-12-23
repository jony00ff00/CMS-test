// Shape outlines (PowerPoint L4): the common preset shapes and custom geometry as SVG paths, in a box of w × h.
// Rectangles, rounded rectangles and ellipses are drawn with CSS instead (`cssShape`); shapes not known here are
// drawn as rectangles.
import { attr, kid, kids, num, type XmlElement } from './pptx-xml';

const r = (n: number) => Math.round(n * 100) / 100;

/** Adjust values (`<a:avLst><a:gd name="adj" fmla="val 25000"/>`), as fractions of 100000. */
export function adjustValues(prstGeom: XmlElement | undefined): Map<string, number> {
  const out = new Map<string, number>();
  for (const gd of kids(kid(prstGeom, 'avLst'), 'gd')) {
    const m = /^val\s+(-?\d+)/.exec(attr(gd, 'fmla') ?? '');
    if (m) out.set(attr(gd, 'name') ?? '', Number(m[1]) / 100000);
  }
  return out;
}

export type CssShape = { kind: 'rect' } | { kind: 'round'; radius: number } | { kind: 'ellipse' };

/** Shapes CSS can draw (with a border and border-radius). */
export function cssShape(prst: string | undefined, w: number, h: number, adj: Map<string, number>): CssShape | undefined {
  if (!prst || prst === 'rect' || prst === 'flowChartProcess') return { kind: 'rect' };
  if (prst === 'roundRect' || prst === 'flowChartAlternateProcess') return { kind: 'round', radius: (adj.get('adj') ?? 0.16667) * Math.min(w, h) };
  if (prst === 'ellipse' || prst === 'flowChartConnector') return { kind: 'ellipse' };
  return undefined;
}

const poly = (pts: [number, number][]) => `M${pts.map(([x, y]) => `${r(x)},${r(y)}`).join(' L')} Z`;

/** Line-like presets (connectors): drawn from corner to corner, never filled. */
export const LINE_PRESETS = /^(line|lineInv|straightConnector1|bentConnector\d|curvedConnector\d)$/;

/** A preset shape's outline, or undefined when it is drawn with CSS or not known. */
export function presetPath(prst: string, w: number, h: number, adj: Map<string, number>): string | undefined {
  const ss = Math.min(w, h);
  const a = (name: string, def: number) => adj.get(name) ?? def;
  switch (prst) {
    case 'line':
    case 'straightConnector1':
    case 'bentConnector2':
    case 'bentConnector3':
    case 'bentConnector4':
    case 'bentConnector5':
    case 'curvedConnector2':
    case 'curvedConnector3':
    case 'curvedConnector4':
    case 'curvedConnector5':
      if (prst.startsWith('bentConnector3')) {
        const x = w * a('adj1', 0.5);
        return `M0,0 L${r(x)},0 L${r(x)},${r(h)} L${r(w)},${r(h)}`;
      }
      if (prst.startsWith('curvedConnector3')) return `M0,0 C${r(w / 2)},0 ${r(w / 2)},${r(h)} ${r(w)},${r(h)}`;
      return `M0,0 L${r(w)},${r(h)}`;
    case 'lineInv':
      return `M0,${r(h)} L${r(w)},0`;
    case 'triangle':
    case 'flowChartExtract':
      return poly([[w * a('adj', 0.5), 0], [w, h], [0, h]]);
    case 'flowChartMerge':
      return poly([[0, 0], [w, 0], [w / 2, h]]);
    case 'rtTriangle':
      return poly([[0, 0], [0, h], [w, h]]);
    case 'diamond':
    case 'flowChartDecision':
      return poly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]);
    case 'parallelogram':
    case 'flowChartInputOutput': {
      const o = Math.min(w, ss * a('adj', 0.25));
      return poly([[o, 0], [w, 0], [w - o, h], [0, h]]);
    }
    case 'trapezoid': {
      const o = Math.min(w / 2, ss * a('adj', 0.25));
      return poly([[0, h], [o, 0], [w - o, 0], [w, h]]);
    }
    case 'pentagon':
      return poly([[w / 2, 0], [w, h * 0.382], [w * 0.809, h], [w * 0.191, h], [0, h * 0.382]]);
    case 'hexagon': {
      const o = Math.min(w / 2, ss * a('adj', 0.25));
      return poly([[o, 0], [w - o, 0], [w, h / 2], [w - o, h], [o, h], [0, h / 2]]);
    }
    case 'octagon': {
      const o = Math.min(w / 2, h / 2, ss * a('adj', 0.29289));
      return poly([[o, 0], [w - o, 0], [w, o], [w, h - o], [w - o, h], [o, h], [0, h - o], [0, o]]);
    }
    case 'homePlate': {
      const o = Math.min(w, ss * a('adj', 0.5));
      return poly([[0, 0], [w - o, 0], [w, h / 2], [w - o, h], [0, h]]);
    }
    case 'chevron': {
      const o = Math.min(w, ss * a('adj', 0.5));
      return poly([[0, 0], [w - o, 0], [w, h / 2], [w - o, h], [0, h], [o, h / 2]]);
    }
    case 'plus':
    case 'mathPlus': {
      const o = ss * a('adj', 0.25);
      return poly([[o, 0], [w - o, 0], [w - o, o], [w, o], [w, h - o], [w - o, h - o], [w - o, h], [o, h], [o, h - o], [0, h - o], [0, o], [o, o]]);
    }
    case 'rightArrow':
    case 'leftArrow':
    case 'upArrow':
    case 'downArrow': {
      // Drawn as a right arrow in a box of the arrow's own length × width, then turned.
      const vertical = prst === 'upArrow' || prst === 'downArrow';
      const [L, W] = vertical ? [h, w] : [w, h];
      const shaft = (W * a('adj1', 0.5)) / 2;
      const head = Math.min(L, Math.min(L, W) * a('adj2', 0.5));
      const pts: [number, number][] = [[0, W / 2 - shaft], [L - head, W / 2 - shaft], [L - head, 0], [L, W / 2], [L - head, W], [L - head, W / 2 + shaft], [0, W / 2 + shaft]];
      const turn: Record<string, (p: [number, number]) => [number, number]> = {
        rightArrow: (p) => p,
        leftArrow: ([x, y]) => [L - x, y],
        downArrow: ([x, y]) => [y, x],
        upArrow: ([x, y]) => [y, L - x],
      };
      return poly(pts.map(turn[prst]));
    }
    case 'leftRightArrow': {
      const shaft = (h * a('adj1', 0.5)) / 2;
      const head = Math.min(w / 2, ss * a('adj2', 0.5));
      return poly([[0, h / 2], [head, 0], [head, h / 2 - shaft], [w - head, h / 2 - shaft], [w - head, 0], [w, h / 2], [w - head, h], [w - head, h / 2 + shaft], [head, h / 2 + shaft], [head, h]]);
    }
    case 'star4':
    case 'star5':
    case 'star6':
    case 'star8':
    case 'star10':
    case 'star12': {
      const n = Number(prst.slice(4));
      const inner = a('adj', n === 5 ? 0.19098 : n === 4 ? 0.125 : 0.25) * 2;
      const pts: [number, number][] = [];
      for (let i = 0; i < n * 2; i++) {
        const ang = -Math.PI / 2 + (i * Math.PI) / n;
        const rad = i % 2 ? inner : 1;
        pts.push([w / 2 + (w / 2) * rad * Math.cos(ang), h / 2 + (h / 2) * rad * Math.sin(ang)]);
      }
      return poly(pts);
    }
    case 'flowChartTerminator':
      return `M${r(h / 2)},0 L${r(w - h / 2)},0 A${r(h / 2)},${r(h / 2)} 0 0 1 ${r(w - h / 2)},${r(h)} L${r(h / 2)},${r(h)} A${r(h / 2)},${r(h / 2)} 0 0 1 ${r(h / 2)},0 Z`;
    case 'snip1Rect': {
      const o = ss * a('adj', 0.16667);
      return poly([[0, 0], [w - o, 0], [w, o], [w, h], [0, h]]);
    }
    case 'round1Rect': {
      const o = ss * a('adj', 0.16667);
      return `M0,0 L${r(w - o)},0 A${r(o)},${r(o)} 0 0 1 ${r(w)},${r(o)} L${r(w)},${r(h)} L0,${r(h)} Z`;
    }
    case 'wedgeRectCallout':
    case 'wedgeRoundRectCallout': {
      const tx = w / 2 + w * a('adj1', -0.20833);
      const ty = h / 2 + h * a('adj2', 0.625);
      return poly([[0, 0], [w, 0], [w, h], [w * 0.583, h], [tx, ty], [w * 0.292, h], [0, h]]);
    }
    case 'donut': {
      const t = ss * a('adj', 0.25);
      const [rx, ry] = [w / 2, h / 2];
      const [ix, iy] = [Math.max(0, rx - t), Math.max(0, ry - t)];
      return `M0,${r(ry)} A${r(rx)},${r(ry)} 0 1 1 ${r(w)},${r(ry)} A${r(rx)},${r(ry)} 0 1 1 0,${r(ry)} Z M${r(t)},${r(ry)} A${r(ix)},${r(iy)} 0 1 0 ${r(w - t)},${r(ry)} A${r(ix)},${r(iy)} 0 1 0 ${r(t)},${r(ry)} Z`;
    }
    default:
      return undefined;
  }
}

/** Custom geometry (`<a:custGeom>`): its paths, scaled to w × h. */
export function customPath(custGeom: XmlElement, w: number, h: number): string | undefined {
  const parts: string[] = [];
  for (const p of kids(kid(custGeom, 'pathLst'), 'path')) {
    const pw = num(p, 'w') || w;
    const ph = num(p, 'h') || h;
    const sx = w / pw;
    const sy = h / ph;
    let cur: [number, number] = [0, 0];
    const pt = (el: XmlElement): [number, number] => [(num(el, 'x') ?? 0) * sx, (num(el, 'y') ?? 0) * sy];
    const fmt = ([x, y]: [number, number]) => `${r(x)},${r(y)}`;
    for (const c of kids(p)) {
      const pts = kids(c, 'pt').map(pt);
      switch (c.localName) {
        case 'moveTo':
          if (pts[0]) parts.push(`M${fmt((cur = pts[0]))}`);
          break;
        case 'lnTo':
          if (pts[0]) parts.push(`L${fmt((cur = pts[0]))}`);
          break;
        case 'cubicBezTo':
          if (pts.length === 3) {
            parts.push(`C${pts.map(fmt).join(' ')}`);
            cur = pts[2];
          }
          break;
        case 'quadBezTo':
          if (pts.length === 2) {
            parts.push(`Q${pts.map(fmt).join(' ')}`);
            cur = pts[1];
          }
          break;
        case 'arcTo': {
          const rx = (num(c, 'wR') ?? 0) * sx;
          const ry = (num(c, 'hR') ?? 0) * sy;
          const st = ((num(c, 'stAng') ?? 0) / 60000) * (Math.PI / 180);
          const sw = ((num(c, 'swAng') ?? 0) / 60000) * (Math.PI / 180);
          const cx = cur[0] - rx * Math.cos(st);
          const cy = cur[1] - ry * Math.sin(st);
          const end: [number, number] = [cx + rx * Math.cos(st + sw), cy + ry * Math.sin(st + sw)];
          parts.push(`A${r(rx)},${r(ry)} 0 ${Math.abs(sw) > Math.PI ? 1 : 0} ${sw > 0 ? 1 : 0} ${fmt(end)}`);
          cur = end;
          break;
        }
        case 'close':
          parts.push('Z');
          break;
      }
    }
  }
  return parts.length ? parts.join(' ') : undefined;
}
