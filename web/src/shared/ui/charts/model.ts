/** t 为 Unix 毫秒时间戳；v 为 null 表示该次采样缺失，不按零处理。 */
export interface Point {
  t: number;
  v: number | null;
}

/** 同一指标的采样序列；调用方按时间顺序提供 points，连线时不重新排序。 */
export interface Series {
  key: string;
  label: string;
  points: Point[];
}

/** 有效值的纵轴范围及全部采样点的时间范围。 */
export interface Extent {
  t0: number;
  t1: number;
  v0: number;
  v1: number;
}

export type Scale = (value: number) => number;

/** 忽略缺失指标计算纵轴范围，但保留其时间位置；全为空时不生成坐标范围。 */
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
  // 用 1、2、5 的十进制倍数生成易读刻度，避免任意小数步长。
  const unit = [1, 2, 5, 10].find((m) => m * magnitude >= raw) ?? 10;

  return unit * magnitude;
}

/** 生成包住数据范围的刻度；常量序列先扩展范围，避免纵轴退化。 */
export function niceTicks(min: number, max: number, count = 4): number[] {
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 1;
    return niceTicks(min - pad, max + pad, count);
  }

  const size = step(max - min, count);
  const ticks: number[] = [];
  for (let v = Math.floor(min / size) * size; v < max + size; v += size) {
    // 消除浮点累加尾差，避免刻度标签出现无意义的长小数。
    ticks.push(Number(v.toPrecision(12)));
    if (v >= max) break;
  }

  return ticks;
}

/** 线性映射坐标；定义域退化为一点时映射到绘图区中点，避免除以零。 */
export function scale(domain: [number, number], range: [number, number]): Scale {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  if (d0 === d1) return () => (r0 + r1) / 2;
  return (value) => r0 + ((value - d0) / (d1 - d0)) * (r1 - r0);
}

/** 在缺失采样处分段，禁止跨越 null 连线而暗示数据连续。 */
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

/** 将一个连续分段转为 SVG 路径，像素坐标只保留一位小数。 */
export function linePath(run: { t: number; v: number }[], x: Scale, y: Scale): string {
  return run.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
}

/** 合并各指标的采样时刻，供悬浮提示和数据表共用同一时间轴。 */
export function timeline(series: Series[]): number[] {
  return [...new Set(series.flatMap((s) => s.points.map((p) => p.t)))].sort((a, b) => a - b);
}

/** 返回最近采样点下标；距离相同时保留先出现的点。 */
export function nearest(times: number[], t: number): number {
  return times.reduce((best, time, i) => (Math.abs(time - t) < Math.abs((times[best] ?? time) - t) ? i : best), 0);
}

/** 只读取精确时刻的值，不对缺失采样插值或沿用上一条数据。 */
export function valueAt(series: Series, t: number): number | null {
  return series.points.find((p) => p.t === t)?.v ?? null;
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** 短于两天的范围显示本地时分，更长范围显示月日，减少刻度拥挤。 */
export function formatTick(t: number, span: number): string {
  const d = new Date(t);
  const day = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return span < 2 * 86_400_000 ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : day;
}

/** 时间刻度包含范围两端；单一采样时刻只保留一个刻度。 */
export function timeTicks(t0: number, t1: number, count = 4): number[] {
  if (t0 === t1) return [t0];

  return Array.from({ length: count + 1 }, (_, i) => t0 + ((t1 - t0) * i) / count);
}
