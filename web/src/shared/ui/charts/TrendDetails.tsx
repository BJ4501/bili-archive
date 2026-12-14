import './trend-details.css';
import { useState } from 'react';
import Dialog from '@/shared/ui/Dialog';
import Icon from '@/shared/ui/Icon';
import { Button } from '@/shared/ui/primitives';
import { formatDateTime } from '@/shared/lib/format';
import { valueAt, type Series } from '@/shared/ui/charts/model';

interface Props {
  title: string;
  range?: string;
  source?: string;
  series: Series[];
  times: number[];
  format: (value: number) => string;
}

const pageSize = 10;

export default function TrendDetails({ title, range, source, series, times, format }: Props) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(times.length / pageSize));
  const end = times.length - (page - 1) * pageSize;
  const rows = times.slice(Math.max(0, end - pageSize), end).reverse();
  const queue = series.some((item) => item.key.startsWith('queue_by_priority.'));
  return (
    <>
      <button
        type="button"
        className="trend-details"
        aria-haspopup="dialog"
        disabled={!times.length}
        onClick={() => {
          setPage(1);
          setOpen(true);
        }}
      >
        <Icon name="list" />
        查看数据表
        <Icon name="right" />
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title={title + ' · 数据表'}>
        {open && (
          <>
            <div className="trend-meta">
              {range} · 共 {times.length} 次采样 · 最新在前
            </div>
            {source && <div className="trend-source">{source}</div>}
            {queue && (
              <div className="trend-columns">
                {series.map((item) => (
                  <span key={item.key}>{item.label}</span>
                ))}
              </div>
            )}
            <div key={page} className="trend-scroll" tabIndex={0}>
              <table>
                <thead>
                  <tr>
                    <th scope="col">采样时间</th>
                    {series.map((item) => (
                      <th scope="col" key={item.key} aria-label={item.label}>
                        {queue ? item.label.split(' ')[0] : item.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((time) => (
                    <tr key={time}>
                      <th scope="row">{formatDateTime(new Date(time).toISOString())}</th>
                      {series.map((item) => {
                        const value = valueAt(item, time);
                        return <td key={item.key}>{value == null ? '—' : format(value)}</td>;
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="trend-pages">
              <Button disabled={page <= 1} onClick={() => setPage(page - 1)}>
                上一页
              </Button>
              <span aria-live="polite">
                {page} / {pages}
              </span>
              <Button disabled={page >= pages} onClick={() => setPage(page + 1)}>
                下一页
              </Button>
            </div>
          </>
        )}
      </Dialog>
    </>
  );
}
