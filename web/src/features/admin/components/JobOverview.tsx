import type { JobList, JobStatus } from '@/api/admin';
import Icon from '@/shared/ui/Icon';
import { priorityLabel, jobStatusLabel, PRIORITIES } from '../model/jobs';

export const activeStatus = 'queued,running';
const summary = [
  [activeStatus, '进行中', 'list'],
  ['queued', '排队中', 'clock'],
  ['running', '运行中', 'play'],
  ['failed', '失败', 'alert'],
] as const;

export default function JobOverview({
  counts,
  status,
  onSelect,
}: {
  counts?: JobList['counts'];
  status: string;
  onSelect: (value: string) => void;
}) {
  function total(key: JobStatus) {
    return Object.values(counts ?? {}).reduce((n, row) => n + (row[key] ?? 0), 0);
  }
  return (
    <div className="jq-overview">
      <div className="jq-metrics" role="group" aria-label="队列概况">
        {summary.map(([value, label, icon]) => (
          <button key={value} aria-pressed={status === value} onClick={() => onSelect(status === value ? '' : value)}>
            <Icon name={icon} />
            <span>{label}</span>
            <strong>
              {!counts ? '—' : value === activeStatus ? total('queued') + total('running') : total(value)}
            </strong>
          </button>
        ))}
      </div>
      <details>
        <summary>
          优先级分布
          <Icon name="down" />
        </summary>
        <table aria-label="各优先级任务数">
          <thead>
            <tr>
              <th>状态</th>
              {PRIORITIES.map((p) => (
                <th key={p}>
                  P{p}
                  <small>{priorityLabel(p).slice(3)}</small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(['queued', 'running', 'failed'] as const).map((s) => (
              <tr key={s}>
                <th scope="row">{jobStatusLabel(s)}</th>
                {PRIORITIES.map((p) => (
                  <td key={p}>{counts?.[p]?.[s] ?? 0}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
