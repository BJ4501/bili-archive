import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cancelJob, listJobs, retryJob, type Job } from '@/api/admin';
import { useAction } from '@/shared/hooks/useAction';
import { useResource } from '@/shared/hooks/useResource';
import { formatDateTime } from '@/shared/lib/format';
import ActionResult from '@/shared/ui/ActionResult';
import FilterSelect from '@/shared/ui/FilterSelect';
import Pager from '@/shared/ui/Pager';
import StatusMessage from '@/shared/ui/StatusMessage';
import { Badge, Button, DataTable, checkClass } from '@/shared/ui/primitives';
import Icon from '@/shared/ui/Icon';
import { JOB_STATUSES, PRIORITIES, canCancel, canRetry, jobStatusLabel, priorityLabel } from '../model/jobs';
import {
  AdminFilters,
  AdminHeader,
  AdminPage,
  cellTitleClass,
  cellErrorClass,
  nowrapClass,
} from '../components/structure';

const PAGE_SIZE = 50;
const REFRESH_MS = 5000;
const statusOptions = [
  { value: '', label: '全部' },
  { value: 'queued,running', label: '进行中' },
  ...JOB_STATUSES.map((status) => ({ value: status, label: jobStatusLabel(status) })),
];
const priorityOptions = [
  { value: '', label: '全部' },
  ...PRIORITIES.map((priority) => ({ value: String(priority), label: priorityLabel(priority) })),
];

/** 按条件查看任务；重试或取消期间跳过定时刷新，完成后主动重载。 */
export default function JobsPage() {
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');
  const [page, setPage] = useState(1);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const action = useAction();
  const busy = useRef(action.busy);

  useLayoutEffect(() => {
    busy.current = action.busy;
  }, [action.busy]);

  const query = {
    status: status || undefined,
    priority: priority === '' ? undefined : Number(priority),
    page,
    page_size: PAGE_SIZE,
  };
  const { data, error, loading, reload } = useResource((signal) => listJobs(query, signal), JSON.stringify(query));

  useEffect(() => {
    if (!autoRefresh) return;

    // 定时器读取最新操作状态，无需随按钮状态变化反复重建。
    const timer = setInterval(() => {
      if (!busy.current) void reload();
    }, REFRESH_MS);

    return () => clearInterval(timer);
  }, [autoRefresh, reload]);

  const retry = (job: Job) =>
    action.run(async () => {
      await retryJob(job.id);
      await reload();
      return `任务 #${job.id} 已重新排队`;
    });

  const cancel = (job: Job) =>
    action.run(async () => {
      await cancelJob(job.id);
      await reload();
      return `任务 #${job.id} 已取消`;
    });

  return (
    <AdminPage>
      <AdminHeader>
        <h1>
          <Icon name="download" />
          任务队列
        </h1>
        <label className={checkClass}>
          <input
            type="checkbox"
            checked={autoRefresh}
            onChange={(event) => setAutoRefresh(event.currentTarget.checked)}
          />
          自动刷新
        </label>
        <Button disabled={loading} onClick={reload}>
          <Icon name="refresh" />
          刷新
        </Button>
      </AdminHeader>
      <ul className="queue-chips" aria-label="队列概况">
        {Object.entries(data?.counts ?? {}).map(([priority, counts]) => (
          <li key={priority} className="queue-card">
            <span className="font-medium">{priorityLabel(Number(priority))}</span>
            <dl>
              <div>
                <dt>排队</dt>
                <dd>{counts.queued ?? 0}</dd>
              </div>
              <div>
                <dt>运行</dt>
                <dd className="text-accent-ink">{counts.running ?? 0}</dd>
              </div>
              <div>
                <dt>失败</dt>
                <dd className={counts.failed ? 'text-danger' : ''}>{counts.failed ?? 0}</dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
      <AdminFilters>
        <FilterSelect
          value={status}
          label="状态"
          options={statusOptions}
          onChange={(value) => {
            setStatus(value);
            setPage(1);
          }}
        />
        <FilterSelect
          value={priority}
          label="优先级"
          options={priorityOptions}
          onChange={(value) => {
            setPriority(value);
            setPage(1);
          }}
        />
      </AdminFilters>
      <StatusMessage loading={loading && !data} error={error} />
      <ActionResult {...action} />
      {data && !data.items.length && <p className="text-muted">没有符合条件的任务。</p>}
      {!!data?.items.length && (
        <DataTable aria-label="任务列表">
          <thead>
            <tr>
              <th>#</th>
              <th>类型</th>
              <th>目标</th>
              <th>优先级</th>
              <th>状态</th>
              <th>尝试</th>
              <th>下次运行</th>
              <th>错误</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.items.map((job) => (
              <tr key={job.id} data-job-id={job.id}>
                <td>{job.id}</td>
                <td>{job.type}</td>
                <td className={cellTitleClass}>{String(job.payload.bvid ?? job.target)}</td>
                <td className={nowrapClass}>{priorityLabel(job.priority)}</td>
                <td className={nowrapClass} data-testid="job-status">
                  <Badge
                    tone={
                      job.status === 'succeeded'
                        ? 'ok'
                        : job.status === 'failed'
                          ? 'danger'
                          : job.status === 'running'
                            ? 'warn'
                            : 'default'
                    }
                  >
                    {jobStatusLabel(job.status)}
                  </Badge>
                </td>
                <td>{job.attempts}</td>
                <td className={nowrapClass}>{formatDateTime(job.next_run_at)}</td>
                <td className={cellErrorClass}>{job.error ?? ''}</td>
                <td className={nowrapClass}>
                  {canRetry(job.status) && (
                    <Button disabled={action.busy} onClick={() => retry(job)}>
                      重试
                    </Button>
                  )}
                  {canCancel(job.status) && (
                    <Button variant="danger" disabled={action.busy} onClick={() => cancel(job)}>
                      取消
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      )}
      {data && <Pager page={data.page} pageSize={data.page_size} total={data.total} onGo={setPage} />}
    </AdminPage>
  );
}
