import { Link } from 'react-router';
import './stats.css';
import { getStats } from '@/api/admin';
import { useResource } from '@/shared/hooks/useResource';
import { formatBytes, formatCount, formatDateTime } from '@/shared/lib/format';
import { archiveLabel, remoteLabel } from '@/shared/model/video';
import StatusMessage from '@/shared/ui/StatusMessage';
import { Button, DataTable, Panel } from '@/shared/ui/primitives';
import Icon from '@/shared/ui/Icon';
import OpsCharts from '../components/OpsCharts';
import { AdminHeader, AdminPage, adminGridClass, invalidBannerClass, kvClass } from '../components/structure';
import { JOB_STATUSES, jobStatusLabel, priorityLabel } from '../model/jobs';
import { CIRCUIT_LABELS, diskThresholdText, formatRate, rateClass } from '../model/stats';

const rateColors: Record<string, string> = { danger: 'text-danger', warn: 'text-warn', ok: 'text-ok' };

/** 展示即时运维状态并挂载独立的历史趋势；缺失计数显示占位符，不当作零。 */
export default function StatsPage() {
  const {
    data: snapshot,
    error,
    loading,
    reload,
  } = useResource(async (signal) => ({
    stats: await getStats(signal),
    updated: new Date().toISOString(),
  }));
  const data = snapshot?.stats;
  const low = data?.storage.disk.low ?? false;
  const endpoints = Object.entries(data?.endpoints ?? {});
  const queue = Object.entries(data?.queue.by_priority ?? {});
  const failed = queue.reduce((sum, [, row]) => sum + (row.failed ?? 0), 0);
  const disk = data?.storage.disk;
  const used = disk?.total && disk.free != null ? Math.max(0, disk.total - disk.free) : null;
  const videos = data?.library.videos;
  const complete = data?.library.archive_status.complete;
  const archive = Object.entries(data?.library.archive_status ?? {}).sort(
    ([a], [b]) => Number(b === 'complete') - Number(a === 'complete'),
  );

  return (
    <AdminPage className="stats-page">
      <AdminHeader>
        <h1>
          <Icon name="chart" />
          统计
        </h1>
        {snapshot && (
          <span className="text-sm text-muted" title={formatDateTime(snapshot.updated)}>
            更新于 {new Date(snapshot.updated).toLocaleTimeString('zh-CN', { hour12: false })}
          </span>
        )}
        <Button disabled={loading} onClick={reload}>
          <Icon name="refresh" />
          {loading ? '刷新中…' : '刷新'}
        </Button>
      </AdminHeader>
      <StatusMessage loading={loading && !data} error={error} onRetry={reload} stale={!!data} skeleton="metrics" />
      {data && (
        <>
          {failed > 0 && (
            <Link className="stats-alert" to="/admin/jobs">
              <span>
                有 <b>{failed}</b> 个任务失败
              </span>
              <span className="flex items-center">
                查看任务队列
                <Icon name="right" />
              </span>
            </Link>
          )}
          <div className="metric-grid">
            <div className="metric-card">
              <Icon name="library" />
              <span>视频总数</span>
              <strong>{formatCount(data.library.videos)}</strong>
            </div>
            <div className="metric-card">
              <Icon name="archive" />
              <span>媒体占用</span>
              <strong>{formatBytes(data.storage.media_bytes)}</strong>
            </div>
            <div className="metric-card">
              <Icon name="list" />
              <span>归档弹幕</span>
              <strong>{formatCount(data.library.danmaku)}</strong>
            </div>
            <div className="metric-card">
              <Icon name="log" />
              <span>归档评论</span>
              <strong>{formatCount(data.library.comments)}</strong>
            </div>
          </div>
          {low && (
            <p className={invalidBannerClass} role="alert">
              磁盘剩余空间不足（剩余 {formatBytes(data.storage.disk.free)} / 共 {formatBytes(data.storage.disk.total)}，
              {diskThresholdText(data.storage.disk)}），P1 视频下载已暂停
            </p>
          )}
          {data.circuit.state !== 'closed' && (
            <p className={invalidBannerClass} role="alert">
              API 熔断：{CIRCUIT_LABELS[data.circuit.state]}
              {data.circuit.reason ? `（${data.circuit.reason}）` : ''}，约 {Math.ceil(data.circuit.retry_in)}{' '}
              秒后重试。{data.circuit.notice}
            </p>
          )}
          <div className={adminGridClass}>
            <Panel aria-label="归档状态">
              <h2>
                归档完成率 <strong>{formatRate(videos && complete != null ? complete / videos : null)}</strong>
              </h2>
              <div className="stats-bar" aria-hidden="true">
                {archive.map(([status, count]) => (
                  <span
                    key={status}
                    data-status={status}
                    style={{ width: videos ? (count / videos) * 100 + '%' : '0%' }}
                  />
                ))}
              </div>
              <div className="archive-links">
                {archive.map(([status, count]) => (
                  <Link key={status} to={'/?archive_status=' + encodeURIComponent(status)}>
                    <i data-status={status} />
                    {archiveLabel(status)} <b>{formatCount(count)}</b>
                  </Link>
                ))}
              </div>
              <div className="remote-links">
                B 站状态
                {Object.entries(data.library.remote_status)
                  .filter(([, count]) => count)
                  .map(([status, count]) => (
                    <Link key={status} to={'/?remote_status=' + encodeURIComponent(status)}>
                      {remoteLabel(status)} {formatCount(count)}
                    </Link>
                  ))}
              </div>
            </Panel>
            <Panel aria-label="存储">
              <h2>
                磁盘使用率{' '}
                <strong className={low ? 'text-danger' : ''}>
                  {formatRate(used != null && disk?.total ? used / disk.total : null)}
                </strong>
              </h2>
              <div className="stats-bar" aria-hidden="true">
                <span
                  style={{
                    width: used != null && disk?.total ? (used / disk.total) * 100 + '%' : '0%',
                    background: low ? 'var(--danger)' : 'var(--series-1)',
                  }}
                />
              </div>
              <dl className={kvClass}>
                <dt>剩余 / 总容量</dt>
                <dd>
                  {formatBytes(disk?.free)} / {formatBytes(disk?.total)}
                </dd>
                <dt>归档媒体占用</dt>
                <dd>{formatBytes(data.storage.media_bytes)}</dd>
                <dt>分 P / 媒体轨</dt>
                <dd>
                  {formatCount(data.library.pages)} / {formatCount(data.library.tracks)}
                </dd>
              </dl>
            </Panel>
            <Panel aria-label="运行状态">
              <h2>
                运行状态{' '}
                <span className={data.circuit.state === 'closed' ? 'text-ok' : 'text-danger'}>
                  熔断器 ·{' '}
                  <span data-testid="circuit-state">{CIRCUIT_LABELS[data.circuit.state] ?? data.circuit.state}</span>
                </span>
              </h2>
              <dl className={kvClass}>
                <dt>请求速率上限</dt>
                <dd>{data.rate_limit.rps} 次/秒</dd>
                <dt>等待请求</dt>
                <dd>{data.rate_limit.waiting}</dd>
                <dt>累计熔断</dt>
                <dd>{data.circuit.trips} 次</dd>
                <dt>连续失败</dt>
                <dd>{data.jobs.failure_streak}</dd>
                {!!data.queue.worker?.paused.length && (
                  <>
                    <dt>暂停原因</dt>
                    <dd>{data.queue.worker.paused.join('、')}</dd>
                  </>
                )}
              </dl>
            </Panel>
          </div>
          <OpsCharts updated={snapshot.updated} endpoints={endpoints.map(([name]) => name)} />
          <h2>任务队列</h2>
          <DataTable className="stats-queue" aria-label="队列长度">
            <thead>
              <tr>
                <th>优先级</th>
                {JOB_STATUSES.map((status) => (
                  <th key={status}>{jobStatusLabel(status)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {queue.map(([priority, row]) => (
                <tr key={priority}>
                  <th scope="row">{priorityLabel(Number(priority))}</th>
                  {JOB_STATUSES.map((status) => (
                    <td key={status} className={status === 'failed' && row[status] ? 'text-danger font-semibold' : ''}>
                      {row[status] ?? 0}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </DataTable>
          <h2>本次运行接口统计</h2>
          {!endpoints.length ? (
            <p className="text-muted">本次服务启动后暂无接口调用。</p>
          ) : (
            <DataTable aria-label="接口成功率">
              <thead>
                <tr>
                  <th>端点</th>
                  <th>请求</th>
                  <th>成功</th>
                  <th>业务错误</th>
                  <th>HTTP 错误</th>
                  <th>风控</th>
                  <th>成功率</th>
                  <th>最近代码</th>
                </tr>
              </thead>
              <tbody>
                {endpoints.map(([name, endpoint]) => (
                  <tr key={name}>
                    <th scope="row">{name}</th>
                    <td>{endpoint.total}</td>
                    <td>{endpoint.ok}</td>
                    <td>{endpoint.api_error}</td>
                    <td>{endpoint.http_error}</td>
                    <td>{endpoint.risk}</td>
                    <td
                      className={`rate-${rateClass(endpoint.success_rate)} ${rateColors[rateClass(endpoint.success_rate)] ?? ''}`}
                    >
                      {formatRate(endpoint.success_rate)}
                    </td>
                    <td>{endpoint.last_code ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          )}
          {!!data.alerts.length && (
            <>
              <h2>最近告警</h2>
              <ul className="plain-list list-none">
                {data.alerts.map((alert) => (
                  <li key={`${alert.key}-${alert.at}`}>
                    <span className="text-muted">{formatDateTime(alert.at)}</span> {alert.message}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </AdminPage>
  );
}
