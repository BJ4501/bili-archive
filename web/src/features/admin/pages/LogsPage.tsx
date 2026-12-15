import { useListScroll, usePageLimit } from '@/shared/hooks/useListScroll';
import { useEffect, useState, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router';
import { getLogs, type LogEntry } from '@/api/admin';
import { useResource } from '@/shared/hooks/useResource';
import { localToIso } from '@/shared/lib/format';
import { Button } from '@/shared/ui/primitives';
import StatusMessage from '@/shared/ui/StatusMessage';
import Pager from '@/shared/ui/Pager';
import Icon from '@/shared/ui/Icon';
import { AdminPage, AdminHeader } from '../components/structure';
import LogDetails, { Level, logTime } from '../components/LogDetails';
import { levels, ranges, limits, levelOf, logQuery, filterLogs, newCount } from '../model/logs';
import './logs.css';

const tabs = [
  ['', '全部'],
  ['CRITICAL', '严重'],
  ['ERROR', '错误'],
  ['WARNING', '警告'],
  ['INFO', '信息'],
  ['DEBUG', '调试'],
] as const;
const pageSize = 50;
type Snapshot = { key: string; items: LogEntry[]; updated: Date };

export default function LogsPage() {
  const [params, setParams] = useSearchParams();
  const filter = useMemo(() => logQuery(params), [params]);
  const { level, limit, range, from, to, q, source, exact } = filter;
  const [auto, setAuto] = useState(0);
  const [detail, setDetail] = useState<LogEntry | null>(null);
  const [frozen, setFrozen] = useState<Snapshot | null>(null);
  const [advanced, setAdvanced] = useState(range === 'custom');
  const requested = Number(params.get('page'));
  const page = Number.isSafeInteger(requested) && requested > 0 ? requested : 1;
  const start = useRef<HTMLDivElement>(null);
  const key = JSON.stringify([level, range, from, limit]);
  const invalid = !!to && !!from && from > to;
  const { data, error, loading, reload } = useResource<Snapshot>(async (signal) => {
    const since =
      range && range !== 'custom' ? new Date(Date.now() - Number(range) * 60000).toISOString() : localToIso(from);
    const { items } = await getLogs({ level, limit: Number(limit), since }, signal);
    return { items, key, updated: new Date() };
  }, key);
  const latest = data?.key === key ? data : null;
  const snapshot = frozen?.key === key ? frozen : latest;
  useListScroll(!!snapshot);
  const sources = useMemo(() => [...new Set(snapshot?.items.map((row) => row.logger))].sort(), [snapshot]);
  const { rows, counts, total } = useMemo(() => filterLogs(snapshot?.items ?? [], filter), [snapshot, filter]);
  const pending = useMemo(
    () => (snapshot && latest && snapshot !== latest ? newCount(rows, filterLogs(latest.items, filter).rows) : 0),
    [latest, snapshot, rows, filter],
  );
  usePageLimit(page, snapshot ? rows.length : undefined, pageSize);
  const current = Math.min(page, Math.max(1, Math.ceil(rows.length / pageSize)));
  const filtered = !!(exact || q || source || range || level !== 'DEBUG' || limit !== '200');
  function change(patch: Record<string, string>, replace = false) {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    next.delete('page');
    setFrozen(null);
    setParams(next, { replace, preventScrollReset: true });
  }
  function clear() {
    setAdvanced(false);
    setFrozen(null);
    setParams({});
  }
  function go(n: number) {
    const next = new URLSearchParams(params);
    if (n > 1) next.set('page', String(n));
    else next.delete('page');
    setParams(next);
    start.current?.scrollIntoView({ block: 'start' });
  }
  useEffect(() => {
    if (!auto || loading || detail || invalid) return;
    const timer = setInterval(() => {
      if (!document.hidden) {
        // 翻页或滚离表头后冻结已读列表，避免轮询把正在看的日志挤走。
        if (current > 1 || (start.current?.getBoundingClientRect().top ?? 0) < 0) setFrozen(snapshot);
        void reload();
      }
    }, auto * 1000);
    return () => clearInterval(timer);
  }, [auto, loading, detail, invalid, current, snapshot, reload]);
  return (
    <AdminPage className="logs-view">
      <AdminHeader>
        <h1>
          <Icon name="log" />
          日志
        </h1>
        <span className="lg-updated" role="status">
          {latest && '更新于 ' + latest.updated.toLocaleTimeString('zh-CN', { hour12: false })}
        </span>
        <label className="lg-select lg-auto">
          <span className={auto ? 'live' : ''} />
          <select
            aria-label="自动刷新"
            value={auto}
            onChange={(e) => {
              setAuto(Number(e.target.value));
              if (!Number(e.target.value)) setFrozen(null);
            }}
          >
            <option value="0">手动刷新</option>
            {[5, 10, 30].map((s) => (
              <option key={s} value={s}>
                每 {s} 秒
              </option>
            ))}
          </select>
          <Icon name="down" />
        </label>
        <Button
          disabled={loading || invalid}
          onClick={() => {
            setFrozen(null);
            void reload();
          }}
        >
          <Icon name="refresh" className={loading ? 'motion-safe:animate-spin' : ''} />
          刷新
        </Button>
      </AdminHeader>
      <div className="lg-panel" ref={start}>
        <div className="lg-tabs" role="group" aria-label="精确级别">
          {tabs.map(([value, label]) => (
            <button
              key={value}
              title={value || '全部级别'}
              data-level={value}
              aria-pressed={exact === value}
              onClick={() => change({ exact: value, level: value ? '' : level })}
            >
              {label}
              <span data-empty={!!value && !counts.get(value)}>
                {invalid ? '—' : value ? (counts.get(value) ?? 0) : total}
              </span>
            </button>
          ))}
        </div>
        <div className="lg-tools">
          <label className="lg-search">
            <Icon name="search" />
            <input
              type="search"
              aria-label="搜索日志"
              placeholder="搜索内容、来源或编号"
              value={q}
              onChange={(e) => change({ q: e.target.value }, true)}
            />
          </label>
          <label className="lg-select lg-source">
            <select aria-label="日志来源" value={source} onChange={(e) => change({ source: e.target.value })}>
              <option value="">全部来源</option>
              {(source && !sources.includes(source) ? [source, ...sources] : sources).map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <Icon name="down" />
          </label>
          <label className="lg-select lg-period">
            <select
              aria-label="时间范围"
              value={range}
              onChange={(e) => {
                change({ range: e.target.value, from: '', to: '' });
                if (e.target.value === 'custom') setAdvanced(true);
              }}
            >
              {ranges.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
            <Icon name="down" />
          </label>
          <Button aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
            <Icon name="filter" />
            筛选
          </Button>
        </div>
        {advanced && (
          <section className="lg-advanced">
            <label>
              最低级别
              <select
                aria-label="最低级别"
                value={level}
                onChange={(e) => change({ level: e.target.value, exact: '' })}
              >
                {levels.map((l) => (
                  <option key={l} value={l}>
                    {l} 及以上
                  </option>
                ))}
              </select>
            </label>
            <label>
              读取条数
              <select value={limit} onChange={(e) => change({ limit: e.target.value })}>
                {limits.map((l) => (
                  <option key={l} value={l}>
                    {l} 条
                  </option>
                ))}
              </select>
            </label>
            <label>
              起始时间
              <input
                type="datetime-local"
                value={from}
                onChange={(e) => change({ range: 'custom', from: e.target.value })}
              />
            </label>
            <label>
              结束时间
              <input
                type="datetime-local"
                value={to}
                onChange={(e) => change({ range: 'custom', to: e.target.value })}
              />
            </label>
          </section>
        )}
        <div className="lg-meta">
          <span>
            {invalid
              ? '时间范围无效'
              : snapshot
                ? '最近 ' +
                  limit +
                  ' 条内 · 已读取 ' +
                  snapshot.items.length +
                  ' 条' +
                  (filtered ? ' · 匹配 ' + rows.length + ' 条' : '')
                : error
                  ? '未能读取日志'
                  : '正在读取日志…'}
          </span>
          {level !== 'DEBUG' && <button onClick={() => change({ level: '' })}>{level} 及以上 ×</button>}
          {range === 'custom' && (
            <button onClick={() => change({ range: '', from: '', to: '' })}>
              {from.replace('T', ' ') || '不限'} 至 {to.replace('T', ' ') || '现在'} ×
            </button>
          )}
          {filtered && <button onClick={clear}>重置筛选</button>}
        </div>
        {error && (
          <div role="alert" className="lg-error">
            读取失败 · {error}
            {snapshot ? '，仍显示上次加载的数据。' : ''}
            <button onClick={reload}>重试</button>
          </div>
        )}
        <StatusMessage loading={loading && !snapshot && !invalid} skeleton="list" />
        {pending > 0 && (
          <button
            className="lg-new"
            onClick={() => {
              setFrozen(null);
              go(1);
            }}
          >
            ↑ 有 {pending} 条新日志，点击查看
          </button>
        )}
        {invalid ? (
          <p className="lg-empty" role="alert">
            结束时间不能早于起始时间
          </p>
        ) : (
          snapshot &&
          (!rows.length ? (
            <div className="lg-empty">
              <Icon name="log" />
              <strong>{filtered ? '没有符合条件的日志。' : '暂无日志'}</strong>
              {filtered && (
                <>
                  <span>试试其他关键词或扩大时间范围</span>
                  <Button onClick={clear}>清除筛选</Button>
                </>
              )}
            </div>
          ) : (
            <table className="lg-table" aria-label="日志">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>级别</th>
                  <th>来源</th>
                  <th>内容</th>
                  <th aria-label="操作" />
                </tr>
              </thead>
              <tbody>
                {rows.slice((current - 1) * pageSize, current * pageSize).map((row, i) => (
                  <tr
                    key={row.ts + i}
                    data-level={levelOf(row.level)}
                    onClick={() => {
                      if (!window.getSelection()?.toString()) setDetail(row);
                    }}
                  >
                    <td>
                      <time title={row.ts}>{logTime(row.ts)}</time>
                    </td>
                    <td>
                      <Level name={row.level} />
                    </td>
                    <td title={row.logger}>
                      <span>{row.logger}</span>
                    </td>
                    <td>
                      <span>{row.message || row.exc || '—'}</span>
                    </td>
                    <td>
                      <button
                        aria-label={'查看日志详情 ' + ((current - 1) * pageSize + i + 1)}
                        onClick={(e) => {
                          e.stopPropagation();
                          setDetail(row);
                        }}
                      >
                        <Icon name="right" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))
        )}
        {!invalid && <Pager page={current} pageSize={pageSize} total={rows.length} onGo={go} />}
      </div>
      {detail && <LogDetails entry={detail} onClose={() => setDetail(null)} />}
    </AdminPage>
  );
}
