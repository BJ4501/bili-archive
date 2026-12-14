import type { Revision } from '@/api/types';
import { formatDateTime } from '@/shared/lib/format';
import { Panel } from '@/shared/ui/primitives';

export default function RevisionList({ revisions }: { revisions: Revision[] }) {
  return (
    <Panel>
      <h2>信息变更记录（{revisions.length}）</h2>
      <div className="table-scroll" role="region" aria-label="历史版本滚动区域" tabIndex={0}>
        <table className="revisions w-full border-collapse text-[13px] [&_th]:border-b [&_th]:border-border [&_th]:py-2 [&_th]:pr-3 [&_th]:text-left [&_th]:align-top [&_th]:text-sm [&_th]:font-normal [&_th]:text-weak [&_td]:border-b [&_td]:border-border [&_td]:py-2 [&_td]:pr-3 [&_td]:text-left [&_td]:align-top [&_tbody_tr:last-child_td]:border-0">
          <thead>
            <tr>
              <th>抓取时间</th>
              <th>标题</th>
              <th>来源</th>
            </tr>
          </thead>
          <tbody>
            {revisions.map((revision) => (
              <tr key={revision.id}>
                <td className="nowrap whitespace-nowrap text-muted tabular-nums">
                  {formatDateTime(revision.captured_at)}
                </td>
                <td className="video-title wrap-anywhere">{revision.title || '—'}</td>
                <td>{revision.source === 'view' ? '视频详情' : (revision.source ?? '—')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
