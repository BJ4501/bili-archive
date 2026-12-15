import { useState } from 'react';
import type { StatSnapshot } from '@/api/types';
import { getStatSeries } from '@/api/videos';
import { useResource } from '@/shared/hooks/useResource';
import { formatCount } from '@/shared/lib/format';
import TrendDetails from '@/shared/ui/charts/TrendDetails';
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
  const { data, error, loading, reload } = useResource(
    (signal) => getStatSeries(bvid, { from: rangeFrom(range) }, signal),
    `${bvid}:${range}`,
  );

  const label = FIELDS.find((option) => option.value === field)?.label ?? field;
  const series = [toSeries(data?.items ?? [], field, label, (item) => item[field])];

  const points = series[0]!.points;
  const first = points[0]?.v,
    last = points.at(-1)?.v;
  const delta = first != null && last != null && points.length > 1 ? last - first : null;
  return (
    <Panel className="stat-chart" aria-label="统计曲线">
      <div className="watch-metrics" role="group" aria-label="指标">
        {FIELDS.map((f) => (
          <button key={f.value} aria-pressed={field === f.value} onClick={() => setField(f.value)}>
            {f.label}
          </button>
        ))}
      </div>
      <div className="watch-range">
        <strong>{formatCount(last ?? null)}</strong>
        <span>区间变化 {delta === null ? '—' : (delta > 0 ? '+' : '') + delta}</span>
        <div role="group" aria-label="范围">
          {[...RANGES].reverse().map((r) => (
            <button key={r.value} aria-pressed={range === r.value} onClick={() => setRange(r.value)}>
              {r.label}
            </button>
          ))}
        </div>
      </div>
      <StatusMessage error={error} onRetry={reload} stale={!!data} skeleton="list" />
      <LineChart
        height={210}
        renderTable={(items, times) => (
          <TrendDetails
            title={label}
            series={items}
            times={times}
            range={RANGES.find((r) => r.value === range)?.label}
            format={formatCount}
          />
        )}
        title={data ? `${label}（${data.items.length} 次采样）` : label}
        series={series}
        format={formatCount}
        empty={loading && !data ? '加载中…' : '暂无数据'}
      />
    </Panel>
  );
}
