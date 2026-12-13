import { useState } from 'react';
import { Link } from 'react-router';
import type { Job } from '@/api/admin';
import { formatDateTime } from '@/shared/lib/format';
import Icon, { type IconName } from '@/shared/ui/Icon';
import Dialog from '@/shared/ui/Dialog';
import { Badge } from '@/shared/ui/primitives';
import { canRetry, canCancel, priorityLabel, jobStatusLabel, jobTypeLabel, jobErrorSummary } from '../model/jobs';

function videoId(job: Job) {
  const id = job.video_bvid ?? job.payload.bvid;
  return typeof id === 'string' && /^BV[a-zA-Z0-9]+$/.test(id) ? id : null;
}

function JobStatus({ job }: { job: Job }) {
  return (
    <Badge
      tone={
        job.status === 'failed'
          ? 'danger'
          : job.status === 'succeeded'
            ? 'ok'
            : job.status === 'running'
              ? 'warn'
              : 'default'
      }
    >
      {jobStatusLabel(job.status)}
    </Badge>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [result, setResult] = useState('');
  return (
    <button
      className="jq-link"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setResult('已复制');
        } catch {
          setResult('请手动复制');
        }
      }}
      aria-live="polite"
    >
      {result || label}
    </button>
  );
}

interface ActionProps {
  job: Job;
  busy: boolean;
  onAction: (job: Job) => void;
}

function JobAction({ job, busy, onAction }: ActionProps) {
  if (!canRetry(job.status) && !canCancel(job.status)) return null;
  const retry = canRetry(job.status);
  return (
    <button disabled={busy} className={retry ? 'jq-retry' : 'jq-cancel'} onClick={() => onAction(job)}>
      {busy ? '处理中' : retry ? '重试' : '取消'}
    </button>
  );
}

const icons: Record<string, IconName> = {
  download: 'download',
  meta_refresh: 'refresh',
  danmaku: 'list',
  danmaku_history: 'clock',
  folder_sync: 'folder',
  comment: 'log',
  comment_full: 'log',
  rescue: 'alert',
};
export function JobRow({ job, busy, onAction, onDetails }: ActionProps & { onDetails: (job: Job) => void }) {
  const bv = videoId(job);
  const queued = job.status === 'queued';
  return (
    <tr data-job-id={job.id}>
      <td className="jq-task">
        <button onClick={() => onDetails(job)} title={job.type}>
          <Icon name={icons[job.type] ?? 'refresh'} />
          {jobTypeLabel(job.type)}
        </button>
        {job.error ? (
          <button className="jq-error" onClick={() => onDetails(job)}>
            {jobErrorSummary(job.error)}
          </button>
        ) : (
          <small>
            #{job.id} · 尝试 {job.attempts} 次
          </small>
        )}
      </td>
      <td className="jq-target">
        {bv ? (
          <>
            <Link to={'/watch/' + bv} title={job.video_title ?? bv}>
              {job.video_title || bv}
            </Link>
            {job.video_title && <small>{bv}</small>}
          </>
        ) : (
          <span title={job.target}>{job.target}</span>
        )}
      </td>
      <td className="jq-priority">{priorityLabel(job.priority)}</td>
      <td className="jq-status" data-testid="job-status">
        <JobStatus job={job} />
      </td>
      <td className="jq-time">
        <small>{queued ? '计划' : '创建'}</small>
        {formatDateTime(queued ? job.next_run_at : job.created_at)}
      </td>
      <td className="jq-actions">
        <div>
          <JobAction job={job} busy={busy} onAction={onAction} />
          <button className="jq-link" onClick={() => onDetails(job)}>
            详情
            <Icon name="right" />
          </button>
        </div>
      </td>
    </tr>
  );
}

export default function JobDetails({ job, busy, onAction, onClose }: ActionProps & { onClose: () => void }) {
  const bv = videoId(job);
  return (
    <div className="jq-drawer">
      <Dialog open title={'任务详情 #' + job.id} onClose={onClose}>
        <header>
          <strong>{jobTypeLabel(job.type)}</strong>
          <JobStatus job={job} />
        </header>
        {bv && (
          <div className="jq-video">
            <Link to={'/watch/' + bv}>{job.video_title || bv}</Link>
            <div>
              {bv}
              <CopyButton text={bv} label="复制 BV 号" />
            </div>
          </div>
        )}
        <dl>
          <dt>任务类型</dt>
          <dd>{job.type}</dd>
          <dt>原始目标</dt>
          <dd>{job.target}</dd>
          <dt>优先级</dt>
          <dd>{priorityLabel(job.priority)}</dd>
          <dt>尝试次数</dt>
          <dd>{job.attempts}</dd>
          <dt>创建时间</dt>
          <dd>{formatDateTime(job.created_at)}</dd>
          {job.status === 'queued' && (
            <>
              <dt>计划运行</dt>
              <dd>{formatDateTime(job.next_run_at)}</dd>
            </>
          )}
        </dl>
        {job.error && (
          <>
            <header>
              <strong>错误信息</strong>
              <CopyButton text={job.error} label="复制错误" />
            </header>
            <pre>{job.error}</pre>
          </>
        )}
        <footer>
          <JobAction job={job} busy={busy} onAction={onAction} />
        </footer>
      </Dialog>
    </div>
  );
}
