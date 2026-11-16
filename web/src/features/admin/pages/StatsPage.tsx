import { Fragment } from 'react';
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
  const { data, error, loading, reload } = useResource(getStats);
  const low = data?.storage.disk.low ?? false;
  const endpoints = Object.entries(data?.endpoints ?? {});
  const queue = Object.entries(data?.queue.by_priority ?? {});
  const counts = data
    ? ([
        ['视频', data.library.videos],
        ['分 P', data.library.pages],
        ['媒体轨', data.library.tracks],
        ['弹幕', data.library.danmaku],
        ['评论', data.library.comments],
      ] as const)
    : [];

  return (
    <AdminPage>
      <AdminHeader>
        <h1>
          <Icon name="chart" />
          统计
        </h1>
        <Button disabled={loading} onClick={reload}>
          <Icon name="refresh" />
          刷新
        </Button>
      </AdminHeader>
      <StatusMessage loading={loading && !data} error={error} />
      {data && (
        <>
          <div className="metric-grid">
            <div className="metric-card">
              <Icon name="library" />
              <span>归档视频</span>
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
            <Panel aria-label="存储">
              <h2>存储</h2>
              <dl className={kvClass}>
                <dt>媒体占用</dt>
                <dd>{formatBytes(data.storage.media_bytes)}</dd>
                <dt>磁盘剩余</dt>
                <dd>
                  <span className={low ? 'text-danger' : ''}>{formatBytes(data.storage.disk.free)}</span> /{' '}
                  {formatBytes(data.storage.disk.total)}
                </dd>
                {counts.map(([label, value]) => (
                  <Fragment key={label}>
                    <dt>{label}</dt>
                    <dd>{formatCount(value)}</dd>
                  </Fragment>
                ))}
              </dl>
            </Panel>
            <Panel aria-label="熔断与限流">
              <h2>熔断与限流</h2>
              <dl className={kvClass}>
                <dt>熔断状态</dt>
                <dd data-testid="circuit-state">{CIRCUIT_LABELS[data.circuit.state] ?? data.circuit.state}</dd>
                <dt>累计熔断</dt>
                <dd>{data.circuit.trips} 次</dd>
                <dt>令牌桶速率</dt>
                <dd>
                  {data.rate_limit.rps} 次/秒（等待 {data.rate_limit.waiting}）
                </dd>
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
            <Panel aria-label="归档状态">
              <h2>归档状态</h2>
              <dl className={kvClass}>
                {Object.entries(data.library.archive_status).map(([status, count]) => (
                  <Fragment key={status}>
                    <dt>{archiveLabel(status)}</dt>
                    <dd>{count}</dd>
                  </Fragment>
                ))}
                {Object.entries(data.library.remote_status)
                  .filter(([, count]) => count)
                  .map(([status, count]) => (
                    <Fragment key={status}>
                      <dt>B 站{remoteLabel(status)}</dt>
                      <dd>{count}</dd>
                    </Fragment>
                  ))}
              </dl>
            </Panel>
          </div>
          <OpsCharts endpoints={endpoints.map(([name]) => name)} />
          <h2>队列长度</h2>
          <DataTable aria-label="队列长度">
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
                    <td key={status}>{row[status] ?? 0}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </DataTable>
          <h2>接口成功率</h2>
          {!endpoints.length ? (
            <p className="text-muted">暂无接口调用。</p>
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
