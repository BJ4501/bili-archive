import { useState } from 'react';
import { getOpsSeries } from '@/api/admin';
import { useResource } from '@/shared/hooks/useResource';
import { formatCount, formatDateTime } from '@/shared/lib/format';
import Icon from '@/shared/ui/Icon';
import type { Series } from '@/shared/ui/charts/model';
import TrendDetails from '@/shared/ui/charts/TrendDetails';
import StatusMessage from '@/shared/ui/StatusMessage';
import LineChart from '@/shared/ui/charts/LineChart';
import { RANGES, rangeFrom } from '@/shared/ui/charts/series';
import { Panel } from '@/shared/ui/primitives';
import {
  LIBRARY_METRICS,
  OPS_METRICS,
  endpointNames,
  endpointSeries,
  formatPercent,
  metricSeries,
  queueSeries,
} from '../model/charts';
import { adminGridClass } from './structure';

function TrendSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <label className="trend-select">
      <select aria-label={label} title={value} value={value} onChange={(e) => onChange(e.currentTarget.value)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <Icon name="down" />
    </label>
  );
}

function latest(series: Series, format: (value: number) => string) {
  const point = series.points.at(-1);
  return (
    <span className="trend-latest">
      <span>最近一次采样</span>
      <strong>{point?.v == null ? '—' : format(point.v)}</strong>
    </span>
  );
}

/** 一次读取多个运维指标，切换图表选项复用采样，仅时间范围变化时重新请求。 */
export default function OpsCharts({ endpoints, updated }: { endpoints: string[]; updated: string }) {
  const [range, setRange] = useState('7');
  const [library, setLibrary] = useState('videos');
  const [selectedEndpoint, setEndpoint] = useState('');
  const { data, error, loading, reload } = useResource(
    (signal) => getOpsSeries(OPS_METRICS, { from: rangeFrom(range) }, signal),
    range + ':' + updated,
  );

  const metric = LIBRARY_METRICS.find((item) => item.value === library) ?? LIBRARY_METRICS[0]!;
  const names = endpointNames(data, endpoints);
  const endpoint = names.includes(selectedEndpoint) ? selectedEndpoint : (names[0] ?? '');

  const librarySeries = metricSeries(data, metric.value, metric.label);
  const success = endpointSeries(data, endpoint);
  const rangeLabel = RANGES.find((item) => item.value === range)?.label;
  const details =
    (title: string, format: (value: number) => string, source?: string) => (series: Series[], times: number[]) => (
      <TrendDetails title={title} range={rangeLabel} source={source} series={series} times={times} format={format} />
    );

  return (
    <section className="ops-charts" aria-label="趋势">
      <div className="stats-trend-head">
        <h2>历史趋势</h2>
        <div role="group" aria-label="范围">
          {[...RANGES].reverse().map(({ value, label }) => (
            <button type="button" key={value} aria-pressed={value === range} onClick={() => setRange(value)}>
              {label}
            </button>
          ))}
        </div>
        <span className="text-sm text-muted">
          {loading
            ? '正在更新…'
            : data?.items.length
              ? '最近采样 ' + formatDateTime(data.items.at(-1)?.captured_at)
              : ''}
        </span>
      </div>
      <StatusMessage loading={loading && !data} error={error} onRetry={reload} stale={!!data} skeleton="metrics" />
      {data && (
        <div className={adminGridClass}>
          <Panel>
            <div className="trend-header">
              <h3>库规模</h3>
              <TrendSelect value={library} onChange={setLibrary} label="库规模" options={LIBRARY_METRICS} />
            </div>
            <LineChart
              title={metric.label}
              caption={latest(librarySeries, metric.format)}
              series={[librarySeries]}
              height={164}
              format={metric.format}
              renderTable={details('库规模 · ' + metric.label, metric.format)}
            />
          </Panel>
          <Panel>
            <div className="trend-header">
              <h3>任务队列</h3>
              <span>排队中 + 运行中</span>
            </div>
            <LineChart
              interactiveLegend
              title="队列（排队 + 运行中）"
              caption={false}
              series={queueSeries(data)}
              height={164}
              format={formatCount}
              renderTable={details('任务队列', String)}
            />
          </Panel>
          <Panel>
            <div className="trend-header">
              <h3>接口成功率</h3>
              {names.length > 0 && (
                <TrendSelect
                  value={endpoint}
                  onChange={setEndpoint}
                  label="接口"
                  options={names.map((name) => ({
                    value: name,
                    label: name === 'api.bilibili.com/x/web-interface/view' ? '视频详情' : name,
                  }))}
                />
              )}
            </div>
            <LineChart
              title="接口成功率"
              caption={latest(success, formatPercent)}
              series={[success]}
              height={164}
              format={formatPercent}
              renderTable={details('接口成功率', formatPercent, endpoint)}
            />
          </Panel>
        </div>
      )}
      <p className="trend-note">接口成功率计数保存在内存中，服务重启后曲线会出现断点。</p>
    </section>
  );
}
