import { describe, expect, it } from 'vitest'
import type { OpsSeries } from '../api/admin'
import { metricSeries, opsMetrics, queueSeries } from './opsCharts'

const data: OpsSeries = {
  metrics: ['videos', 'queue_by_priority.4'],
  items: [
    { captured_at: '2026-10-01T00:00:00Z', values: { videos: 1, 'queue_by_priority.4': 3 } },
    { captured_at: '2026-10-01T00:30:00Z', values: { videos: null } },
  ],
}

describe('opsCharts', () => {
  it('asks for library, queue and endpoint paths', () => {
    expect(opsMetrics(['api.bilibili.com/x/web-interface/view'])).toEqual([
      'videos',
      'danmaku',
      'comments',
      'media_bytes',
      'disk_free_bytes',
      'queue_by_priority.0',
      'queue_by_priority.1',
      'queue_by_priority.2',
      'queue_by_priority.3',
      'queue_by_priority.4',
      'endpoint_success.api.bilibili.com/x/web-interface/view',
    ])
  })

  it('maps samples to series with gaps for null or missing values', () => {
    expect(metricSeries(data, 'videos', '视频').points.map((p) => p.v)).toEqual([1, null])
    const queue = queueSeries(data)
    expect(queue.map((s) => s.label)[4]).toBe('P4 回填')
    expect(queue[4]!.points.map((p) => p.v)).toEqual([3, null])
    expect(metricSeries(null, 'videos', '视频').points).toEqual([])
  })
})
