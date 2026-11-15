import { useState } from 'react';
import type { StatSnapshot } from '@/api/types';
import { getStatSeries } from '@/api/videos';
import { useResource } from '@/shared/hooks/useResource';
import { formatCount } from '@/shared/lib/format';
import FilterSelect from '@/shared/ui/FilterSelect';
import StatusMessage from '@/shared/ui/StatusMessage';
import LineChart from '@/shared/ui/charts/LineChart';
import { RANGES, rangeFrom, toSeries } from '@/shared/ui/charts/series';
import { Panel } from '@/shared/ui/primitives';

type StatField = Exclude<keyof StatSnapshot, 'captured_at'>;
const FIELDS: { value: StatField; label: string }[] = [
  { value: 'view', label: '播放' },
  { value: 'like', label: '点赞' },
  { value: 'coin', label: '投币' },
  { value: 'fav', label: '收藏' },
  { value: 'danmaku', label: '弹幕' },
  { value: 'reply', label: '评论' },
];

/** 指标切换复用同批统计快照，只有视频或时间范围变化时重新请求。 */
export default function StatChart({ bvid }: { bvid: string }) {
  const [field, setField] = useState<StatField>('view');
  const [range, setRange] = useState('all');
  const { data, error, loading } = useResource(
    (signal) => getStatSeries(bvid, { from: rangeFrom(range) }, signal),
    `${bvid}:${range}`,
  );

  const label = FIELDS.find((option) => option.value === field)?.label ?? field;
  const series = [toSeries(data?.items ?? [], field, label, (item) => item[field])];

  return (
    <Panel className="stat-chart" aria-label="统计曲线">
      <h2>统计曲线</h2>
      <div className="stat-chart-filters mb-3 flex flex-wrap gap-x-4 gap-y-2">
        <FilterSelect label="指标" value={field} options={FIELDS} onChange={(value) => setField(value as StatField)} />
        <FilterSelect label="范围" value={range} options={RANGES} onChange={setRange} />
      </div>
      <StatusMessage error={error} />
      <LineChart
        title={data ? `${label}（${data.items.length} 次采样）` : label}
        series={series}
        format={formatCount}
        empty={loading && !data ? '加载中…' : '暂无数据'}
      />
    </Panel>
  );
}
