import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode, type PointerEvent } from 'react';
import { formatDateTime } from '@/shared/lib/format';
import { DataTable } from '../primitives';
import {
  extent,
  formatTick,
  linePath,
  nearest,
  niceTicks,
  scale,
  segments,
  timeTicks,
  timeline,
  valueAt,
  type Series,
} from './model';

interface Props {
  title: string;
  series: Series[];
  height?: number;
  format?: (value: number) => string;
  empty?: string;
  interactiveLegend?: boolean;
  caption?: ReactNode;
  renderTable?: (series: Series[], times: number[]) => ReactNode;
}

const MARGIN = { top: 8, right: 12, bottom: 22, left: 56 };
const markerClass = 'mr-1 inline-block h-[2px] w-3 rounded-[1px] align-middle';

/** 自适应采样曲线及数据表；缺失值断线，孤立采样绘点，全无有效值时展示空态。 */
export default function LineChart({
  title,
  series: allSeries,
  interactiveLegend = false,
  caption,
  renderTable,
  height = 160,
  format = String,
  empty = '暂无数据',
}: Props) {
  const [hidden, setHidden] = useState<string[]>([]);
  const series = useMemo(
    () => (interactiveLegend ? allSeries.filter((item) => !hidden.includes(item.key)) : allSeries),
    [allSeries, interactiveLegend, hidden],
  );
  const root = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(600);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    if (!root.current || typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.max(240, Math.round(entry.contentRect.width)));
    });
    observer.observe(root.current);

    return () => observer.disconnect();
  }, []);

  const { bounds, yTicks, plot, x, y, xTicks, lines, times } = useMemo(() => {
    const bounds = extent(series);
    const yTicks = bounds ? niceTicks(bounds.v0, bounds.v1) : [];
    const plot = { left: MARGIN.left, right: width - MARGIN.right, top: MARGIN.top, bottom: height - MARGIN.bottom };
    const x = scale([bounds?.t0 ?? 0, bounds?.t1 ?? 1], [plot.left, plot.right]);
    const y = scale([yTicks[0] ?? 0, yTicks[yTicks.length - 1] ?? 1], [plot.bottom, plot.top]);

    const xTicks = bounds
      ? timeTicks(bounds.t0, bounds.t1, width < 400 ? 2 : 4).map((t) => ({
          t,
          label: formatTick(t, bounds.t1 - bounds.t0),
        }))
      : [];

    const lines = series.map((item) => {
      const runs = segments(item.points);

      return {
        key: item.key,
        label: item.label,
        color: `var(--series-${allSeries.indexOf(item) + 1})`,
        paths: runs.filter((run) => run.length > 1).map((run) => linePath(run, x, y)),
        // 单点路径没有可见线段，另绘圆点以保留孤立采样。
        dots: runs.flatMap((run) => (run.length === 1 ? run : [])).map((point) => ({ cx: x(point.t), cy: y(point.v) })),
      };
    });

    return { bounds, yTicks, plot, x, y, xTicks, lines, times: timeline(series) };
  }, [series, allSeries, width, height]);

  const time = hover === null ? undefined : times[hover];
  const hovered =
    time === undefined
      ? null
      : {
          t: time,
          left: x(time),
          rows: series.map((item) => ({
            key: item.key,
            label: item.label,
            value: valueAt(item, time),
            color: `var(--series-${allSeries.indexOf(item) + 1})`,
          })),
        };

  function track(event: PointerEvent<SVGSVGElement>): void {
    if (!times.length) return;

    const box = event.currentTarget.getBoundingClientRect();
    // SVG 可能被 CSS 缩放，先把指针位置还原到 viewBox 坐标。
    const px = ((event.clientX - box.left) / (box.width || 1)) * width;
    const t0 = bounds?.t0 ?? 0;
    const t1 = bounds?.t1 ?? 0;
    setHover(nearest(times, t0 + ((px - plot.left) / Math.max(1, plot.right - plot.left)) * (t1 - t0)));
  }

  const show = (value: number | null) => (value === null ? '—' : format(value));

  return (
    <figure ref={root} className="line-chart min-w-0" aria-label={title}>
      <figcaption className="line-chart-head mb-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="line-chart-title font-semibold">{caption ?? title}</span>
        {allSeries.length > 1 && (
          <span className="line-chart-legend flex flex-wrap gap-x-3 gap-y-1 text-[13px] text-muted">
            {interactiveLegend
              ? allSeries.map((item, index) => {
                  const shown = !hidden.includes(item.key);
                  return (
                    <button
                      key={item.key}
                      type="button"
                      className="line-chart-key"
                      aria-pressed={shown}
                      disabled={shown && series.length === 1}
                      onClick={() => {
                        setHover(null);
                        setHidden(shown ? [...hidden, item.key] : hidden.filter((k) => k !== item.key));
                      }}
                    >
                      <i className={markerClass} style={{ background: 'var(--series-' + (index + 1) + ')' }} />
                      {item.label}
                    </button>
                  );
                })
              : lines.map((line) => (
                  <span key={line.key} className="line-chart-key">
                    <i className={markerClass} style={{ background: line.color }} />
                    {line.label}
                  </span>
                ))}
          </span>
        )}
      </figcaption>
      {!bounds ? (
        <p className="line-chart-empty flex items-center justify-center text-muted" style={{ height }}>
          {empty}
        </p>
      ) : (
        <div className="line-chart-body relative">
          <svg
            width={width}
            height={height}
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={title}
            onPointerMove={track}
            onPointerLeave={() => setHover(null)}
            className="block max-w-full touch-pan-y"
          >
            <g className="line-chart-grid [&_line]:stroke-border [&_line]:stroke-1 [&_text]:fill-muted [&_text]:text-[11px] [&_text]:tabular-nums">
              {yTicks.map((tick) => (
                <Fragment key={tick}>
                  <line x1={plot.left} x2={plot.right} y1={y(tick)} y2={y(tick)} />
                  <text x={plot.left - 6} y={y(tick)} textAnchor="end" dominantBaseline="middle">
                    {format(tick)}
                  </text>
                </Fragment>
              ))}
              {xTicks.map((tick, index) => (
                <text
                  key={tick.t}
                  x={x(tick.t)}
                  y={height - 6}
                  textAnchor={index === 0 ? 'start' : index === xTicks.length - 1 ? 'end' : 'middle'}
                >
                  {tick.label}
                </text>
              ))}
            </g>
            {hovered && (
              <line
                className="line-chart-crosshair stroke-muted stroke-1"
                x1={hovered.left}
                x2={hovered.left}
                y1={plot.top}
                y2={plot.bottom}
              />
            )}
            {lines.map((line) => (
              <g key={line.key} data-series={line.key}>
                {line.paths.map((path, index) => (
                  <path
                    key={index}
                    className="line-chart-line"
                    d={path}
                    stroke={line.color}
                    fill="none"
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                ))}
                {line.dots.map((dot, index) => (
                  <circle
                    key={index}
                    className="line-chart-dot"
                    cx={dot.cx}
                    cy={dot.cy}
                    r={4}
                    fill={line.color}
                    stroke="var(--surface)"
                    strokeWidth={2}
                  />
                ))}
              </g>
            ))}
            {hovered?.rows.map(
              (row) =>
                row.value !== null && (
                  <circle
                    key={row.key}
                    className="line-chart-dot"
                    cx={hovered.left}
                    cy={y(row.value)}
                    r={4}
                    fill={row.color}
                    stroke="var(--surface)"
                    strokeWidth={2}
                  />
                ),
            )}
          </svg>
          {hovered && (
            <div
              className="line-chart-tip pointer-events-none absolute top-1 z-1 rounded-[8px] border border-border bg-surface px-2 py-[6px] text-[13px] whitespace-nowrap tabular-nums shadow-[0_2px_8px_rgb(0_0_0/12%)]"
              role="status"
              style={{
                left: hovered.left,
                transform: hovered.left > width / 2 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)',
              }}
            >
              <div className="text-muted">{formatDateTime(new Date(hovered.t).toISOString())}</div>
              {hovered.rows.map((row) => (
                <div key={row.key}>
                  <i className={markerClass} style={{ background: row.color }} />
                  {row.label} <strong>{show(row.value)}</strong>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {renderTable ? (
        renderTable(series, times)
      ) : (
        <details className="line-chart-table">
          <summary className="cursor-pointer text-[13px] text-muted">数据表</summary>
          <DataTable>
            <thead>
              <tr>
                <th>时间</th>
                {series.map((item) => (
                  <th key={item.key}>{item.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {times.map((time) => (
                <tr key={time}>
                  <th scope="row">{formatDateTime(new Date(time).toISOString())}</th>
                  {series.map((item) => (
                    <td key={item.key}>{show(valueAt(item, time))}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </DataTable>
        </details>
      )}
    </figure>
  );
}
