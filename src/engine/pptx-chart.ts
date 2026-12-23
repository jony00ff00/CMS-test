// Charts drawn from their data (PowerPoint L7): a chart part's cached values as an SVG picture, used as a CSS
// background (so its labels are not part of the page's text: the chart's table below it still is). Bar and column
// (clustered, stacked, 100%), line, area, pie and doughnut, and scatter as lines; other kinds draw as columns.
import { attr, descendants, kid, kids, type XmlElement } from './pptx-xml';

export interface ChartData {
  kind: 'bar' | 'line' | 'area' | 'pie' | 'doughnut';
  horizontal: boolean;
  grouping: 'clustered' | 'stacked' | 'percent';
  title: string;
  categories: string[];
  series: { name: string; values: number[]; color?: string }[];
  /** Pie: one colour per slice. */
  pointColors?: (string | undefined)[];
}

const texts = (el: XmlElement | undefined) => descendants(el, 't').map((t) => t.textContent ?? '').join('');
const srgb = (spPr: XmlElement | undefined) => {
  const v = attr(kid(kid(spPr, 'solidFill'), 'srgbClr'), 'val');
  return v ? `#${v.toLowerCase()}` : undefined;
};

/** The chart's kind and cached data, or undefined when it holds none. */
export function readChart(chartSpace: XmlElement): ChartData | undefined {
  const chart = kid(chartSpace, 'chart');
  const plot = kid(chart, 'plotArea');
  const group = kids(plot).find((k) => /Chart$/.test(k.localName));
  if (!group) return undefined;
  const name = group.localName;
  const kind: ChartData['kind'] = /^pie|ofPie/.test(name) ? 'pie' : name === 'doughnutChart' ? 'doughnut' : /^line|^scatter|^radar|^stock/.test(name) ? 'line' : /^area/.test(name) ? 'area' : 'bar';
  const grouping = attr(kid(group, 'grouping'), 'val');
  const sers = kids(group, 'ser');
  if (!sers.length) return undefined;
  const points = (el: XmlElement | undefined) => {
    const out = new Map<number, string>();
    for (const pt of descendants(el, 'pt')) out.set(Number(attr(pt, 'idx') ?? 0), kid(pt, 'v')?.textContent ?? '');
    return out;
  };
  const cats = points(kid(sers[0], 'cat') ?? kid(sers[0], 'xVal'));
  const values = sers.map((s) => points(kid(s, 'val') ?? kid(s, 'yVal')));
  const count = Math.max(cats.size, ...values.map((v) => (v.size ? Math.max(...v.keys()) + 1 : 0)));
  return {
    kind,
    horizontal: attr(kid(group, 'barDir'), 'val') === 'bar',
    grouping: grouping === 'stacked' ? 'stacked' : grouping === 'percentStacked' ? 'percent' : 'clustered',
    title: texts(kid(chart, 'title')).trim(),
    categories: Array.from({ length: count }, (_, i) => cats.get(i) ?? String(i + 1)),
    series: sers.map((s, i) => ({
      name: descendants(kid(s, 'tx'), 'v')[0]?.textContent ?? `Series ${i + 1}`,
      values: Array.from({ length: count }, (_, k) => Number(values[i].get(k) ?? 0) || 0),
      color: srgb(kid(s, 'spPr')),
    })),
    pointColors: (kind === 'pie' || kind === 'doughnut') && sers[0] ? Array.from({ length: count }, (_, k) => srgb(kid(kids(sers[0], 'dPt').find((d) => attr(kid(d, 'idx'), 'val') === String(k)), 'spPr'))) : undefined,
  };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const round = (n: number) => Math.round(n * 10) / 10;

/** Round numbers for a value axis from 0 (or the lowest value below 0) to the highest. */
function ticks(min: number, max: number): number[] {
  if (max === min) max = min + 1;
  const raw = (max - min) / 5;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.floor(min / step) * step; v <= max + step * 0.001; v += step) out.push(Math.round(v / step) * step);
  if (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
  return out;
}

const label = (n: number) => (Math.abs(n) >= 1e6 ? `${round(n / 1e6)}M` : Math.abs(n) >= 1e4 ? `${round(n / 1e3)}k` : String(round(n)));

/** The chart as an SVG picture `width` × `height`, coloured from `palette` (the deck's accent colours). */
export function chartSvg(data: ChartData, width: number, height: number, palette: string[], withTitle: boolean): string {
  const font = 'font-family="Carlito, Calibri, Arial, sans-serif"';
  const fs = Math.max(10, Math.min(16, height / 22));
  const colors = data.series.map((s, i) => s.color ?? palette[i % palette.length]);
  const parts: string[] = [];
  let top = 8;
  if (withTitle && data.title) {
    parts.push(`<text x="${width / 2}" y="${top + fs * 1.3}" text-anchor="middle" font-size="${round(fs * 1.3)}" fill="#404040" ${font}>${esc(data.title)}</text>`);
    top += fs * 2;
  }
  const pie = data.kind === 'pie' || data.kind === 'doughnut';
  const legendItems = pie ? data.categories.map((c, i) => ({ name: c, color: data.pointColors?.[i] ?? palette[i % palette.length] })) : data.series.map((s, i) => ({ name: s.name, color: colors[i] }));
  const showLegend = pie || data.series.length > 1;
  let bottom = height - 8;
  if (showLegend) {
    // One row of legend items at the bottom (they wrap onto more rows when they do not fit).
    const itemW = (n: string) => fs * 1.4 + n.length * fs * 0.55 + fs;
    const rows: { name: string; color: string }[][] = [[]];
    let x = 0;
    for (const item of legendItems) {
      if (x + itemW(item.name) > width - 16 && rows[rows.length - 1].length) {
        rows.push([]);
        x = 0;
      }
      rows[rows.length - 1].push(item);
      x += itemW(item.name);
    }
    bottom -= rows.length * fs * 1.5;
    rows.forEach((row, r) => {
      const total = row.reduce((n, it) => n + itemW(it.name), 0);
      let lx = (width - total) / 2;
      const y = bottom + fs * 1.5 * (r + 1);
      for (const it of row) {
        parts.push(`<rect x="${round(lx)}" y="${round(y - fs * 0.8)}" width="${round(fs * 0.8)}" height="${round(fs * 0.8)}" fill="${it.color}"/>`);
        parts.push(`<text x="${round(lx + fs * 1.2)}" y="${round(y)}" font-size="${round(fs)}" fill="#595959" ${font}>${esc(it.name)}</text>`);
        lx += itemW(it.name);
      }
    });
  }
  if (pie) {
    const values = data.series[0]?.values ?? [];
    const total = values.reduce((a, b) => a + Math.max(0, b), 0) || 1;
    const cx = width / 2;
    const cy = (top + bottom) / 2;
    const r = Math.max(10, Math.min(width, bottom - top) / 2 - 6);
    let angle = -Math.PI / 2;
    values.forEach((v, i) => {
      const a = (Math.max(0, v) / total) * Math.PI * 2;
      if (a <= 0) return;
      const color = data.pointColors?.[i] ?? palette[i % palette.length];
      if (a >= Math.PI * 2 - 1e-6) parts.push(`<circle cx="${round(cx)}" cy="${round(cy)}" r="${round(r)}" fill="${color}"/>`);
      else {
        const x1 = cx + r * Math.cos(angle);
        const y1 = cy + r * Math.sin(angle);
        const x2 = cx + r * Math.cos(angle + a);
        const y2 = cy + r * Math.sin(angle + a);
        parts.push(`<path d="M${round(cx)},${round(cy)} L${round(x1)},${round(y1)} A${round(r)},${round(r)} 0 ${a > Math.PI ? 1 : 0} 1 ${round(x2)},${round(y2)} Z" fill="${color}" stroke="#fff" stroke-width="1.5"/>`);
      }
      // The share, inside the slice.
      const mid = angle + a / 2;
      const lr = data.kind === 'doughnut' ? r * 0.78 : r * 0.62;
      if (a > 0.3) parts.push(`<text x="${round(cx + lr * Math.cos(mid))}" y="${round(cy + lr * Math.sin(mid) + fs * 0.35)}" text-anchor="middle" font-size="${round(fs)}" fill="#fff" ${font}>${Math.round((Math.max(0, v) / total) * 100)}%</text>`);
      angle += a;
    });
    if (data.kind === 'doughnut') parts.push(`<circle cx="${round(cx)}" cy="${round(cy)}" r="${round(r * 0.55)}" fill="#fff"/>`);
    return svg(width, height, parts);
  }

  // Axes.
  const n = data.categories.length;
  const stacked = data.grouping !== 'clustered' && data.kind !== 'line';
  const sums = data.categories.map((_, k) => data.series.reduce((a, s) => a + Math.max(0, s.values[k]), 0));
  const all = data.series.flatMap((s) => s.values);
  const max = data.grouping === 'percent' && stacked ? 100 : stacked ? Math.max(0, ...sums) : Math.max(0, ...all);
  const min = Math.min(0, ...all);
  const tickValues = ticks(min, max);
  const lo = tickValues[0];
  const hi = tickValues[tickValues.length - 1];
  const valueLabelW = Math.max(...tickValues.map((t) => label(t).length)) * fs * 0.6 + 8;
  const catLabelH = fs * 1.6;
  const left = data.horizontal ? Math.min(width * 0.35, Math.max(...data.categories.map((c) => c.length)) * fs * 0.55 + 10) : valueLabelW;
  const plot = { x: left, y: top + fs * 0.5, w: width - left - 12, h: bottom - top - fs * 0.5 - (data.horizontal ? catLabelH : catLabelH) };
  const scale = (v: number) => (v - lo) / (hi - lo);
  // Grid lines and value labels.
  for (const t of tickValues) {
    if (data.horizontal) {
      const x = plot.x + scale(t) * plot.w;
      parts.push(`<line x1="${round(x)}" y1="${round(plot.y)}" x2="${round(x)}" y2="${round(plot.y + plot.h)}" stroke="#d9d9d9"/>`);
      parts.push(`<text x="${round(x)}" y="${round(plot.y + plot.h + fs * 1.3)}" text-anchor="middle" font-size="${round(fs)}" fill="#595959" ${font}>${label(t)}</text>`);
    } else {
      const y = plot.y + plot.h - scale(t) * plot.h;
      parts.push(`<line x1="${round(plot.x)}" y1="${round(y)}" x2="${round(plot.x + plot.w)}" y2="${round(y)}" stroke="#d9d9d9"/>`);
      parts.push(`<text x="${round(plot.x - 6)}" y="${round(y + fs * 0.35)}" text-anchor="end" font-size="${round(fs)}" fill="#595959" ${font}>${label(t)}</text>`);
    }
  }
  const band = (data.horizontal ? plot.h : plot.w) / Math.max(1, n);
  // Category labels (every other one when they would crowd).
  const every = Math.max(1, Math.ceil((Math.max(...data.categories.map((c) => c.length)) * fs * 0.55) / band));
  data.categories.forEach((c, k) => {
    if (k % every) return;
    const text = esc(c.length > 24 ? `${c.slice(0, 23)}…` : c);
    if (data.horizontal) parts.push(`<text x="${round(plot.x - 6)}" y="${round(plot.y + band * (k + 0.5) + fs * 0.35)}" text-anchor="end" font-size="${round(fs)}" fill="#595959" ${font}>${text}</text>`);
    else parts.push(`<text x="${round(plot.x + band * (k + 0.5))}" y="${round(plot.y + plot.h + fs * 1.3)}" text-anchor="middle" font-size="${round(fs)}" fill="#595959" ${font}>${text}</text>`);
  });
  const zero = scale(Math.max(lo, 0));
  if (data.kind === 'bar') {
    const groups = stacked ? 1 : data.series.length;
    const barW = (band * 0.7) / groups;
    data.categories.forEach((_, k) => {
      let acc = 0;
      data.series.forEach((s, i) => {
        let v = s.values[k];
        if (data.grouping === 'percent' && stacked) v = sums[k] ? (Math.max(0, v) / sums[k]) * 100 : 0;
        const from = stacked ? scale(acc) : zero;
        const to = stacked ? scale(acc + Math.max(0, v)) : scale(v);
        if (stacked) acc += Math.max(0, v);
        const offset = band * 0.15 + (stacked ? 0 : i * barW);
        const a = Math.min(from, to);
        const len = Math.abs(to - from);
        if (data.horizontal) parts.push(`<rect x="${round(plot.x + a * plot.w)}" y="${round(plot.y + band * k + offset)}" width="${round(len * plot.w)}" height="${round(barW)}" fill="${colors[i]}"/>`);
        else parts.push(`<rect x="${round(plot.x + band * k + offset)}" y="${round(plot.y + plot.h - (a + len) * plot.h)}" width="${round(barW)}" height="${round(len * plot.h)}" fill="${colors[i]}"/>`);
      });
    });
  } else {
    const acc = data.categories.map(() => 0);
    data.series.forEach((s, i) => {
      const pts = s.values.map((v, k) => {
        let y = v;
        if (stacked) {
          acc[k] += data.grouping === 'percent' ? (sums[k] ? (Math.max(0, v) / sums[k]) * 100 : 0) : v;
          y = acc[k];
        }
        return [plot.x + band * (k + 0.5), plot.y + plot.h - scale(y) * plot.h];
      });
      const line = pts.map(([x, y]) => `${round(x)},${round(y)}`).join(' ');
      if (data.kind === 'area') {
        const base = plot.y + plot.h - zero * plot.h;
        parts.push(`<polygon points="${round(pts[0][0])},${round(base)} ${line} ${round(pts[pts.length - 1][0])},${round(base)}" fill="${colors[i]}" fill-opacity="0.75"/>`);
      } else {
        parts.push(`<polyline points="${line}" fill="none" stroke="${colors[i]}" stroke-width="2.5" stroke-linejoin="round"/>`);
        for (const [x, y] of pts) parts.push(`<circle cx="${round(x)}" cy="${round(y)}" r="3" fill="${colors[i]}"/>`);
      }
    });
  }
  // The axis line at zero.
  if (data.horizontal) parts.push(`<line x1="${round(plot.x + zero * plot.w)}" y1="${round(plot.y)}" x2="${round(plot.x + zero * plot.w)}" y2="${round(plot.y + plot.h)}" stroke="#a6a6a6"/>`);
  else parts.push(`<line x1="${round(plot.x)}" y1="${round(plot.y + plot.h - zero * plot.h)}" x2="${round(plot.x + plot.w)}" y2="${round(plot.y + plot.h - zero * plot.h)}" stroke="#a6a6a6"/>`);
  return svg(width, height, parts);
}

const svg = (w: number, h: number, parts: string[]) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${round(w)} ${round(h)}" width="${round(w)}" height="${round(h)}">${parts.join('')}</svg>`;

/** A data URI for CSS `url(…)` (no quotes needed: quotes and brackets are encoded). */
export const svgDataUri = (svgText: string) => `data:image/svg+xml,${encodeURIComponent(svgText).replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29')}`;
