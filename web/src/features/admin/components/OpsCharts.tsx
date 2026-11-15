import { useState } from 'react';
import { getOpsSeries } from '@/api/admin';
import { useResource } from '@/shared/hooks/useResource';
import { formatCount } from '@/shared/lib/format';
import FilterSelect from '@/shared/ui/FilterSelect';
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

/** 一次读取多个运维指标，切换图表选项复用采样，仅时间范围变化时重新请求。 */
export default function OpsCharts({ endpoints }: { endpoints: string[] }) {
  const [range, setRange] = useState('7');
  const [library, setLibrary] = useState('videos');
  const [selectedEndpoint, setEndpoint] = useState('');
  const { data, error, loading } = useResource(
    (signal) => getOpsSeries(OPS_METRICS, { from: rangeFrom(range) }, signal),
    range,
  );

  const metric = LIBRARY_METRICS.find((item) => item.value === library) ?? LIBRARY_METRICS[0]!;
  const names = endpointNames(data, endpoints);
  const endpoint = names.includes(selectedEndpoint) ? selectedEndpoint : (names[0] ?? '');

  return (
    <section className="ops-charts" aria-label="趋势">
      <div className="admin-head mb-3 flex flex-wrap items-end gap-4">
        <h2 className="mr-auto mb-[6px]">趋势</h2>
        <FilterSelect value={range} onChange={setRange} label="范围" options={RANGES} />
      </div>
      <StatusMessage loading={loading && !data} error={error} />
      {data && (
        <div className={adminGridClass}>
          <Panel>
            <FilterSelect value={library} onChange={setLibrary} label="库规模" options={LIBRARY_METRICS} />
            <LineChart
              title={metric.label}
              series={[metricSeries(data, metric.value, metric.label)]}
              height={140}
              format={metric.format}
            />
          </Panel>
          <Panel>
            <LineChart title="队列（排队 + 运行中）" series={queueSeries(data)} height={164} format={formatCount} />
          </Panel>
          <Panel>
            {names.length > 0 && (
              <FilterSelect
                value={endpoint}
                onChange={setEndpoint}
                label="接口"
                options={names.map((name) => ({ value: name, label: name }))}
              />
            )}
            <LineChart
              title="接口成功率"
              series={[endpointSeries(data, endpoint)]}
              height={140}
              format={formatPercent}
            />
            <p className="text-sm text-muted">成功率计数保存在内存中，服务重启后曲线会出现断点。</p>
          </Panel>
        </div>
      )}
    </section>
  );
}
