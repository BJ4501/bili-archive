export interface Point {
  t: number;
  v: number | null;
}

export interface Series {
  key: string;
  label: string;
  points: Point[];
}

export interface Extent {
  t0: number;
  t1: number;
  v0: number;
  v1: number;
}

export type Scale = (value: number) => number;

export function extent(series: Series[]): Extent | null {
  const points = series.flatMap((s) => s.points);
  const values = points.flatMap((p) => (p.v === null ? [] : [p.v]));
  if (!values.length) return null;
  const times = points.map((p) => p.t);
  return { t0: Math.min(...times), t1: Math.max(...times), v0: Math.min(...values), v1: Math.max(...values) };
}

function step(span: number, count: number): number {
  const raw = span / Math.max(1, count);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const unit = [1, 2, 5, 10].find((m) => m * magnitude >= raw) ?? 10;
  return unit * magnitude;
}

export function niceTicks(min: number, max: number, count = 4): number[] {
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 1;
    return niceTicks(min - pad, max + pad, count);
  }
  const size = step(max - min, count);
  const ticks: number[] = [];
  for (let v = Math.floor(min / size) * size; v < max + size; v += size) {
    ticks.push(Number(v.toPrecision(12)));
    if (v >= max) break;
  }
  return ticks;
}

export function scale(domain: [number, number], range: [number, number]): Scale {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  if (d0 === d1) return () => (r0 + r1) / 2;
  return (value) => r0 + ((value - d0) / (d1 - d0)) * (r1 - r0);
}

export function segments(points: Point[]): { t: number; v: number }[][] {
  const runs: { t: number; v: number }[][] = [];
  let run: { t: number; v: number }[] = [];
  for (const p of points) {
    if (p.v === null) {
      if (run.length) runs.push(run);
      run = [];
    } else run.push({ t: p.t, v: p.v });
  }
  if (run.length) runs.push(run);
  return runs;
}

export function linePath(run: { t: number; v: number }[], x: Scale, y: Scale): string {
  return run.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
}

export function timeline(series: Series[]): number[] {
  return [...new Set(series.flatMap((s) => s.points.map((p) => p.t)))].sort((a, b) => a - b);
}

export function nearest(times: number[], t: number): number {
  return times.reduce((best, time, i) => (Math.abs(time - t) < Math.abs((times[best] ?? time) - t) ? i : best), 0);
}

export function valueAt(series: Series, t: number): number | null {
  return series.points.find((p) => p.t === t)?.v ?? null;
}

const pad = (n: number): string => String(n).padStart(2, '0');

export function formatTick(t: number, span: number): string {
  const d = new Date(t);
  const day = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return span < 2 * 86_400_000 ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : day;
}

export function timeTicks(t0: number, t1: number, count = 4): number[] {
  if (t0 === t1) return [t0];
  return Array.from({ length: count + 1 }, (_, i) => t0 + ((t1 - t0) * i) / count);
}
