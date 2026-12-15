import { useListScroll, usePageLimit } from '@/shared/hooks/useListScroll';
import EmptyState from '@/shared/ui/EmptyState';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { cancelJob, listJobs, retryJob, type Job } from '@/api/admin';
import { useResource } from '@/shared/hooks/useResource';
import { describeError } from '@/shared/lib/errors';
import { useToast } from '@/shared/ui/Toast';
import Pager from '@/shared/ui/Pager';
import StatusMessage from '@/shared/ui/StatusMessage';
import { Button } from '@/shared/ui/primitives';
import { ConfirmDialog } from '@/shared/ui/Dialog';
import Icon from '@/shared/ui/Icon';
import { JOB_STATUSES, PRIORITIES, canRetry, jobStatusLabel, jobTypeLabel, priorityLabel } from '../model/jobs';
import { AdminHeader, AdminPage } from '../components/structure';
import JobOverview, { activeStatus } from '../components/JobOverview';
import JobDetails, { JobRow } from '../components/JobDetails';
import './jobs.css';

const statuses = ['', activeStatus, ...JOB_STATUSES];
const pageSize = 50;
const refreshMs = 5000;

export default function JobsPage() {
  const [params, setParams] = useSearchParams();
  const status = statuses.find((s) => s === params.get('status')) ?? '';
  const priority = PRIORITIES.find((p) => String(p) === params.get('priority'));
  const q = params.get('q')?.trim().slice(0, 200) ?? '';
  const requested = Number(params.get('page'));
  const page = Number.isSafeInteger(requested) && requested > 0 && requested < 1e8 ? requested : 1;
  const [auto, setAuto] = useState(true);
  const [detail, setDetail] = useState<Job | null>(null);
  const [cancel, setCancel] = useState<Job | null>(null);
  const pending = useRef(new Set<number>());
  const [working, setWorking] = useState<number[]>([]);
  const notify = useToast();
  const [failure, setFailure] = useState('');
  const query = {
    status: status || undefined,
    priority,
    q: q || undefined,
    page,
    page_size: pageSize,
    include_video: 'true',
  };
  const key = JSON.stringify(query);
  const { data, error, loading, reload } = useResource(
    async (signal) => ({ list: await listJobs(query, signal), updated: new Date(), key }),
    key,
  );
  const list = data?.key === key ? data.list : null;
  useListScroll(!!list);
  usePageLimit(page, list?.total, pageSize);
  function filter(changes: Record<string, string>) {
    const next = new URLSearchParams(params);
    next.delete('page');
    for (const [name, value] of Object.entries(changes)) {
      if (value) next.set(name, value);
      else next.delete(name);
    }
    setParams(next);
  }
  useEffect(() => {
    if (!auto || loading || working.length || detail || cancel) return;
    const timer = setTimeout(() => void reload(), refreshMs);
    return () => clearTimeout(timer);
  }, [auto, loading, working, detail, cancel, reload]);

  async function execute(job: Job) {
    if (pending.current.has(job.id)) return;
    pending.current.add(job.id);
    setWorking([...pending.current]);
    setFailure('');
    try {
      const retry = canRetry(job.status);
      await (retry ? retryJob : cancelJob)(job.id);
      if (!retry) setCancel(null);
      notify({ message: '任务 #' + job.id + (retry ? ' 已重新排队' : ' 已取消') });
      await reload();
    } catch (err) {
      const message = '任务 #' + job.id + ' 操作失败：' + describeError(err);
      if (canRetry(job.status)) notify({ message, tone: 'error' });
      else setFailure(message);
    } finally {
      pending.current.delete(job.id);
      setWorking([...pending.current]);
    }
  }
  function act(job: Job) {
    setDetail(null);
    if (canRetry(job.status)) void execute(job);
    else {
      setFailure('');
      setCancel(job);
    }
  }
  const filtered = !!status || priority !== undefined || !!q;
  const reset = () => setParams({});
  return (
    <AdminPage className="jobs-view">
      <AdminHeader>
        <h1>
          <Icon name="download" />
          任务队列
        </h1>
        <span className="jq-updated">
          {data && '更新于 ' + data.updated.toLocaleTimeString('zh-CN', { hour12: false })}
        </span>
        <label className="jq-auto" title="每 5 秒刷新，查看详情或操作时暂停">
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.currentTarget.checked)} />
          自动刷新
        </label>
        <Button disabled={loading} onClick={reload}>
          <Icon className={loading ? 'motion-safe:animate-spin' : ''} name="refresh" />
          刷新
        </Button>
      </AdminHeader>
      <JobOverview counts={data?.list.counts} status={status} onSelect={(value) => filter({ status: value })} />

      <section className="jq-list">
        <div className="jq-toolbar">
          <div className="jq-tabs" role="group" aria-label="任务状态">
            {statuses.map((s) => (
              <button key={s} aria-pressed={s === status} onClick={() => filter({ status: s })}>
                {!s ? '全部' : s === activeStatus ? '进行中' : jobStatusLabel(s)}
              </button>
            ))}
          </div>
          <div className="jq-filters">
            <form
              key={q}
              role="search"
              aria-label="搜索任务"
              onSubmit={(event) => {
                event.preventDefault();
                filter({ q: String(new FormData(event.currentTarget).get('q') ?? '').trim() });
              }}
            >
              <input
                type="search"
                aria-label="任务关键词"
                placeholder="视频标题、BV 号或任务编号"
                name="q"
                maxLength={200}
                defaultValue={q}
                onChange={(e) => {
                  if (!e.target.value && q) filter({ q: '' });
                }}
              />
              <button type="submit" aria-label="搜索任务">
                <Icon name="search" />
              </button>
            </form>
            <label>
              <select
                aria-label="优先级"
                value={priority ?? ''}
                onChange={(e) => filter({ priority: e.currentTarget.value })}
              >
                <option value="">全部优先级</option>
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {priorityLabel(p)}
                  </option>
                ))}
              </select>
              <Icon name="down" />
            </label>
            {filtered && (
              <button className="jq-link" onClick={reset}>
                重置筛选
              </button>
            )}
            <span>{list && '共 ' + list.total + ' 条任务'}</span>
          </div>
        </div>
        <StatusMessage loading={loading && !list} error={error} onRetry={reload} stale={!!list} skeleton="list" />
        {list && !list.items.length && (
          <EmptyState icon={'list'}>
            <strong>{filtered ? '没有符合条件的任务。' : '暂无任务'}</strong>
            {!filtered && <p>开启收藏夹同步后，可在这里查看归档进度。</p>}
            {filtered && <Button onClick={reset}>查看全部任务</Button>}
          </EmptyState>
        )}
        {!!list?.items.length && (
          <table className="jq-table" aria-label="任务列表">
            <thead>
              <tr>
                {['任务', '目标', '优先级', '状态', '时间', '操作'].map((label) => (
                  <th key={label}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.items.map((job) => (
                <JobRow key={job.id} job={job} busy={working.includes(job.id)} onAction={act} onDetails={setDetail} />
              ))}
            </tbody>
          </table>
        )}
      </section>
      {list && (
        <Pager
          page={list.page}
          pageSize={pageSize}
          total={list.total}
          onGo={(n) => {
            filter({ page: n === 1 ? '' : String(n) });
            window.scrollTo(0, 0);
          }}
        />
      )}
      {detail && (
        <JobDetails job={detail} busy={working.includes(detail.id)} onAction={act} onClose={() => setDetail(null)} />
      )}
      <ConfirmDialog
        open={!!cancel}
        title="取消任务"
        danger
        cancelLabel="保留任务"
        confirmLabel="确认取消任务"
        error={failure}
        busy={!!cancel && working.includes(cancel.id)}
        onClose={() => setCancel(null)}
        onConfirm={() => {
          if (cancel) void execute(cancel);
        }}
      >
        {cancel && (
          <>
            确定取消任务 #{cancel.id}「{jobTypeLabel(cancel.type)}」？
            <p className="mt-2 wrap-anywhere">任务目标：{cancel.video_title || cancel.video_bvid || cancel.target}</p>
          </>
        )}
      </ConfirmDialog>
    </AdminPage>
  );
}
