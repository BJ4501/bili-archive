import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Series } from './model';
import LineChart from './LineChart';

const T0 = Date.UTC(2026, 9, 1);
const HOUR = 3_600_000;

async function render(series: Series[]): Promise<string> {
  return renderToStaticMarkup(<LineChart title="播放量" series={series} />);
}

describe('LineChart', () => {
  it('draws one path per non-null run and a dot for isolated points', async () => {
    const html = await render([
      {
        key: 'view',
        label: '播放',
        points: [
          { t: T0, v: 1 },
          { t: T0 + HOUR, v: 2 },
          { t: T0 + 2 * HOUR, v: null },
          { t: T0 + 3 * HOUR, v: 4 },
        ],
      },
    ]);
    expect(html.match(/class="line-chart-line"/g)).toHaveLength(1);
    expect(html.match(/class="line-chart-dot"/g)).toHaveLength(1);
    expect(html).not.toContain('line-chart-legend');
    expect(html).toContain('数据表');
    expect(html).toContain('<td>—</td>');
  });

  it('shows a legend for several series', async () => {
    const html = await render([
      {
        key: 'a',
        label: '视频',
        points: [
          { t: T0, v: 1 },
          { t: T0 + HOUR, v: 2 },
        ],
      },
      {
        key: 'b',
        label: '弹幕',
        points: [
          { t: T0, v: 3 },
          { t: T0 + HOUR, v: 5 },
        ],
      },
    ]);
    expect(html).toContain('line-chart-legend');
    expect(html).toContain('var(--series-2)');
    expect(html.match(/class="line-chart-line"/g)).toHaveLength(2);
  });

  it('says there is no data when every value is null', async () => {
    const html = await render([{ key: 'a', label: '视频', points: [{ t: T0, v: null }] }]);
    expect(html).toContain('暂无数据');
    expect(html).toContain('height:160px');
    expect(html).not.toContain('<svg');
  });
});
