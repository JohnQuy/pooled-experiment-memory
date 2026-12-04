/**
 * Zero-dependency static SVG charts for paper/README figures.
 * Palette: validated categorical slots 1–3 (blue, orange, aqua) on a light surface; direct labels
 * on every series (aqua is below 3:1 contrast, so identity never relies on colour alone).
 */
export const C = {
  surface: '#fcfcfb',
  text: '#0b0b0b',
  muted: '#52514e',
  grid: '#e7e6e1',
  axis: '#b9b8b2',
  s1: '#2a78d6',
  s2: '#eb6834',
  s3: '#1baf7a',
};
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const FONT = `font-family="Inter, 'Helvetica Neue', Arial, sans-serif"`;

export interface Series { name: string; color: string; points: Array<[number, number]>; dash?: string }

export function lineChart(o: {
  title: string; subtitle?: string; xLabel: string; yLabel: string; series: Series[];
  xMin: number; xMax: number; yMin: number; yMax: number; xTicks: number[]; yTicks: number[];
  hlines?: Array<{ y: number; label: string }>; vlines?: number[]; width?: number; height?: number; logX?: boolean;
}): string {
  const W = o.width ?? 820, H = o.height ?? 420;
  const m = { l: 56, r: 250, t: o.subtitle ? 64 : 44, b: 52 };
  const fx = (x: number) => {
    const f = o.logX ? (Math.log(x) - Math.log(o.xMin)) / (Math.log(o.xMax) - Math.log(o.xMin)) : (x - o.xMin) / (o.xMax - o.xMin);
    return m.l + f * (W - m.l - m.r);
  };
  const fy = (y: number) => H - m.b - ((y - o.yMin) / (o.yMax - o.yMin)) * (H - m.t - m.b);
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(o.title)}" ${FONT}>`);
  out.push(`<rect width="${W}" height="${H}" fill="${C.surface}"/>`);
  out.push(`<text x="${m.l}" y="22" font-size="15" font-weight="600" fill="${C.text}">${esc(o.title)}</text>`);
  if (o.subtitle) out.push(`<text x="${m.l}" y="42" font-size="12" fill="${C.muted}">${esc(o.subtitle)}</text>`);
  for (const y of o.yTicks) {
    out.push(`<line x1="${m.l}" x2="${W - m.r}" y1="${fy(y)}" y2="${fy(y)}" stroke="${y === 0 ? C.axis : C.grid}" stroke-width="1"/>`);
    out.push(`<text x="${m.l - 8}" y="${fy(y) + 4}" font-size="11" fill="${C.muted}" text-anchor="end">${y}</text>`);
  }
  for (const x of o.xTicks) out.push(`<text x="${fx(x)}" y="${H - m.b + 18}" font-size="11" fill="${C.muted}" text-anchor="middle">${x.toLocaleString('en-GB')}</text>`);
  for (const x of o.vlines ?? []) out.push(`<line x1="${fx(x)}" x2="${fx(x)}" y1="${m.t}" y2="${H - m.b}" stroke="${C.grid}" stroke-width="1" stroke-dasharray="2 4"/>`);
  for (const h of o.hlines ?? []) {
    out.push(`<line x1="${m.l}" x2="${W - m.r}" y1="${fy(h.y)}" y2="${fy(h.y)}" stroke="${C.muted}" stroke-width="1.25" stroke-dasharray="6 4"/>`);
    out.push(`<text x="${W - m.r - 6}" y="${fy(h.y) + 15}" font-size="11" fill="${C.muted}" text-anchor="end">${esc(h.label)}</text>`);
  }
  out.push(`<text x="${(m.l + W - m.r) / 2}" y="${H - 12}" font-size="12" fill="${C.muted}" text-anchor="middle">${esc(o.xLabel)}</text>`);
  out.push(`<text transform="translate(16 ${(m.t + H - m.b) / 2}) rotate(-90)" font-size="12" fill="${C.muted}" text-anchor="middle">${esc(o.yLabel)}</text>`);
  // lines
  const ends: Array<{ y: number; s: Series; last: [number, number] }> = [];
  for (const s of o.series) {
    const d = s.points.map(([x, y], i) => `${i ? 'L' : 'M'}${fx(x).toFixed(1)},${fy(Math.max(o.yMin, Math.min(o.yMax, y))).toFixed(1)}`).join(' ');
    out.push(`<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"${s.dash ? ` stroke-dasharray="${s.dash}"` : ''}/>`);
    const last = s.points[s.points.length - 1];
    if (last) ends.push({ y: fy(Math.max(o.yMin, Math.min(o.yMax, last[1]))), s, last });
  }
  // direct labels at line ends, nudged apart to avoid collisions
  ends.sort((a, b) => a.y - b.y);
  const GAP = 34, lo = m.t + 4, hi = H - m.b - 22;
  for (let i = 0; i < ends.length; i += 1) {
    const e = ends[i] as { y: number };
    e.y = Math.max(e.y, lo, i ? (ends[i - 1]?.y ?? 0) + GAP : lo);
  }
  for (let i = ends.length - 1; i >= 0; i -= 1) {
    const e = ends[i] as { y: number };
    e.y = Math.min(e.y, i === ends.length - 1 ? hi : (ends[i + 1]?.y ?? hi) - GAP);
  }
  for (const e of ends) {
    const x = fx(e.last[0]);
    out.push(`<circle cx="${x}" cy="${fy(Math.max(o.yMin, Math.min(o.yMax, e.last[1])))}" r="4" fill="${e.s.color}" stroke="${C.surface}" stroke-width="2"/>`);
    const [l1, l2] = e.s.name.split('|');
    out.push(`<text x="${x + 10}" y="${e.y + 4}" font-size="12" fill="${C.text}">${esc(l1 ?? '')}</text>`);
    if (l2) out.push(`<text x="${x + 10}" y="${e.y + 18}" font-size="11" fill="${C.muted}">${esc(l2)}</text>`);
  }
  out.push('</svg>');
  return out.join('\n');
}

export function barChart(o: { title: string; subtitle?: string; items: Array<{ label: string; value: number; valueLabel: string; color?: string }>; xLabel: string; width?: number }): string {
  const W = o.width ?? 760, rowH = 34, m = { l: 230, r: 90, t: o.subtitle ? 64 : 44, b: 40 };
  const H = m.t + m.b + o.items.length * rowH;
  const max = Math.max(...o.items.map((i) => i.value));
  const fx = (v: number) => m.l + (v / max) * (W - m.l - m.r);
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(o.title)}" ${FONT}>`);
  out.push(`<rect width="${W}" height="${H}" fill="${C.surface}"/>`);
  out.push(`<text x="16" y="22" font-size="15" font-weight="600" fill="${C.text}">${esc(o.title)}</text>`);
  if (o.subtitle) out.push(`<text x="16" y="42" font-size="12" fill="${C.muted}">${esc(o.subtitle)}</text>`);
  o.items.forEach((it, i) => {
    const y = m.t + i * rowH;
    const w = Math.max(2, fx(it.value) - m.l);
    out.push(`<text x="${m.l - 10}" y="${y + rowH / 2 + 4}" font-size="12" fill="${C.text}" text-anchor="end">${esc(it.label)}</text>`);
    out.push(`<path d="M${m.l},${y + 8} h${w - 4} a4,4 0 0 1 4,4 v${rowH - 24} a4,4 0 0 1 -4,4 h${-(w - 4)} z" fill="${it.color ?? C.s1}"/>`);
    out.push(`<text x="${m.l + w + 8}" y="${y + rowH / 2 + 4}" font-size="12" fill="${C.text}">${esc(it.valueLabel)}</text>`);
  });
  out.push(`<line x1="${m.l}" x2="${m.l}" y1="${m.t}" y2="${H - m.b + 6}" stroke="${C.axis}"/>`);
  out.push(`<text x="${(m.l + W - m.r) / 2}" y="${H - 12}" font-size="12" fill="${C.muted}" text-anchor="middle">${esc(o.xLabel)}</text>`);
  out.push('</svg>');
  return out.join('\n');
}
