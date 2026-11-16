import { useState } from 'react';
import { getLogs } from '@/api/admin';
import { useResource } from '@/shared/hooks/useResource';
import { localToIso } from '@/shared/lib/format';
import FilterSelect from '@/shared/ui/FilterSelect';
import StatusMessage from '@/shared/ui/StatusMessage';
import { Badge, Button, DataTable, Input, fieldClass } from '@/shared/ui/primitives';
import Icon from '@/shared/ui/Icon';
import { AdminPage, AdminHeader, AdminFilters, cellErrorClass, nowrapClass } from '../components/structure';

const LOG_LEVELS = ['DEBUG', 'INFO', 'WARNING', 'ERROR', 'CRITICAL'] as const;
const levelOptions = LOG_LEVELS.map((level) => ({ value: level, label: `${level} 及以上` }));
const limitOptions = ['100', '200', '500', '2000'].map((limit) => ({ value: limit, label: `${limit} 条` }));
const extraClass = 'log-extra mt-1 text-sm whitespace-pre-wrap wrap-anywhere text-muted';

const formatTs = (ts: string): string => {
  const date = new Date(ts);
  return Number.isNaN(date.getTime()) ? ts : date.toLocaleString('zh-CN', { hour12: false });
};

/** 按级别和本地起始时间查询日志快照；修改筛选或手动刷新时重新读取。 */
export default function LogsPage() {
  const [level, setLevel] = useState('INFO');
  const [since, setSince] = useState('');
  const [limit, setLimit] = useState('200');
  const query = { level, since: localToIso(since), limit: Number(limit) };
  const { data, error, loading, reload } = useResource((signal) => getLogs(query, signal), JSON.stringify(query));

  return (
    <AdminPage>
      <AdminHeader>
        <h1>
          <Icon name="log" />
          日志
        </h1>
        <Button disabled={loading} onClick={reload}>
          <Icon name="refresh" />
          刷新
        </Button>
      </AdminHeader>
      <AdminFilters>
        <FilterSelect value={level} onChange={setLevel} label="级别" options={levelOptions} />
        <label className={fieldClass}>
          <span>起始时间</span>
          <Input
            value={since}
            onChange={(event) => setSince(event.currentTarget.value)}
            type="datetime-local"
            name="since"
          />
        </label>
        <FilterSelect value={limit} onChange={setLimit} label="条数" options={limitOptions} />
      </AdminFilters>
      <StatusMessage loading={loading && !data} error={error} />
      {data && !data.items.length && <p className="text-muted">没有符合条件的日志。</p>}
      {!!data?.items.length && (
        <DataTable className="logs" aria-label="日志">
          <thead>
            <tr>
              <th>时间</th>
              <th>级别</th>
              <th>来源</th>
              <th>内容</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((entry, index) => (
              <tr key={`${entry.ts}-${index}`} className={`level-${entry.level.toLowerCase()}`}>
                <td className={nowrapClass}>{formatTs(entry.ts)}</td>
                <td
                  className={`log-level ${nowrapClass} ${['ERROR', 'CRITICAL'].includes(entry.level) ? 'text-danger' : entry.level === 'WARNING' ? 'text-warn' : ''}`}
                >
                  <Badge
                    tone={
                      ['ERROR', 'CRITICAL'].includes(entry.level)
                        ? 'danger'
                        : entry.level === 'WARNING'
                          ? 'warn'
                          : 'default'
                    }
                  >
                    {entry.level}
                  </Badge>
                </td>
                <td className="text-sm text-muted">{entry.logger}</td>
                <td className={cellErrorClass}>
                  {entry.message}
                  {(entry.extra || entry.exc) && (
                    <details className="log-details">
                      <summary>详情</summary>
                      {entry.extra && <pre className={extraClass}>{JSON.stringify(entry.extra, null, 1)}</pre>}
                      {entry.exc && <pre className={extraClass}>{entry.exc}</pre>}
                    </details>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      )}
    </AdminPage>
  );
}
