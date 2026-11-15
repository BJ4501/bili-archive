import { Link } from 'react-router';
import type { PageInfo } from '@/api/types';
import { formatDate, formatDuration } from '@/shared/lib/format';
import { Badge, Panel } from '@/shared/ui/primitives';
import { groupPages, trackSummary } from '../model/pages';

/** 同一分 P 下同时保留当前和历史 cid 的入口，已下线版本仍可选中回放。 */
export default function PageList({
  pages,
  selected,
  cid,
}: {
  pages: PageInfo[];
  selected: number | null;
  cid: string | null;
}) {
  const groups = groupPages(pages);

  return (
    <Panel>
      <h2>分 P（{groups.length}）</h2>
      <ol className="page-list max-h-[360px] list-none overflow-y-auto">
        {groups.map((group) => (
          <li
            key={group.page_no}
            className={`flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-button p-2 wrap-anywhere not-first:mt-[2px] ${group.page_no === selected ? 'active bg-accent-soft' : 'hover:bg-surface-hover'}`}
          >
            {group.current ? (
              <Link
                to={{ search: `?p=${group.page_no}` }}
                aria-current={group.current.cid === cid ? 'page' : undefined}
                className={`hover:text-accent hover:no-underline ${group.page_no === selected ? 'font-medium text-accent' : 'text-content'}`}
              >
                P{group.page_no} {group.current.part_title}
              </Link>
            ) : (
              <span>P{group.page_no}</span>
            )}
            {group.current && (
              <span className="ml-auto text-sm text-weak">
                {formatDuration(group.current.duration)} · {trackSummary(group.current.media_tracks)}
              </span>
            )}
            {group.previous.length > 0 && (
              <ul className="old-versions basis-full list-disc pl-4 text-sm">
                {group.previous.map((old) => (
                  <li key={old.cid} className="text-muted">
                    <Link
                      to={{ search: `?${new URLSearchParams({ p: String(group.page_no), cid: old.cid })}` }}
                      aria-current={old.cid === cid ? 'page' : undefined}
                      className="aria-[current=page]:font-medium"
                    >
                      旧版本 cid {old.cid}
                      {old.part_title && `「${old.part_title}」`}
                    </Link>
                    {old.removed_at && (
                      <>
                        <Badge className="ml-1">已下线</Badge> · {formatDate(old.removed_at)} 被替换
                      </>
                    )}
                    {' · '}
                    {trackSummary(old.media_tracks)}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>
    </Panel>
  );
}
