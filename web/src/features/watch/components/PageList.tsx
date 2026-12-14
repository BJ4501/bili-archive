import { useState, useEffect, useRef } from 'react';
import { Link } from 'react-router';
import type { PageInfo } from '@/api/types';
import { formatDate, formatDuration } from '@/shared/lib/format';
import { Badge, Panel } from '@/shared/ui/primitives';
import Icon from '@/shared/ui/Icon';
import { groupPages, trackSummary } from '../model/pages';
import { usePlayback } from '../player/PlaybackProvider';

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
  const { continuous, setContinuous } = usePlayback();
  const [expanded, setExpanded] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const box = list.current;
    const item = box?.querySelector<HTMLElement>('li.active');
    if (!box || !item) return;
    // 只滚动选集容器，避免覆盖评论搜索结果的页面锚点。
    box.scrollLeft = item.offsetLeft;
    box.scrollTop = item.offsetTop;
  }, [cid, expanded]);
  return (
    <Panel className="episodes" data-expanded={expanded}>
      <header>
        <h2>
          视频选集{' '}
          <small>
            {groups.findIndex((g) => g.page_no === selected) + 1} / {groups.length}
          </small>
        </h2>
        {groups.length > 1 && (
          <>
            <label>
              自动连播
              <input
                type="checkbox"
                role="switch"
                checked={continuous}
                onChange={(e) => setContinuous(e.target.checked)}
              />
            </label>
            <button className="all-parts" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? '收起' : '全部'}
              <Icon name="down" />
            </button>
          </>
        )}
      </header>
      <ol ref={list} className="page-list">
        {groups.map((group) => {
          const current = group.current;
          const part = group.page_no;
          const active = part === selected;
          const title =
            current?.part_title?.replace(new RegExp('^P' + part + '(?:\\s+|$)', 'i'), '') || '第 ' + part + ' 集';
          const tracks = trackSummary(current?.media_tracks ?? []);
          return (
            <li key={part} className={active ? 'active' : ''}>
              {current ? (
                <Link
                  to={'?p=' + part}
                  aria-current={current.cid === cid ? 'page' : undefined}
                  title={title + ' · ' + tracks}
                >
                  <strong>
                    <span>P{part}</span> {title}
                  </strong>
                  <small>
                    {tracks.split(' / ')[0]} <time>{formatDuration(current.duration)}</time>
                  </small>
                </Link>
              ) : (
                <strong>P{part} · 仅历史版本</strong>
              )}
              {group.previous.length > 0 && (
                <details key={cid} open={!current || (active && current.cid !== cid)}>
                  <summary>历史版本 · {group.previous.length}</summary>
                  {group.previous.map((old) => (
                    <Link
                      key={old.cid}
                      to={'?' + new URLSearchParams({ p: String(part), cid: old.cid })}
                      aria-current={old.cid === cid ? 'page' : undefined}
                    >
                      {old.part_title || '旧版本'} · CID {old.cid}
                      <small>
                        {old.removed_at && <Badge>源站已下线</Badge>}{' '}
                        {old.media_tracks.some((t) => t.kind === 'video') ? '本地已归档' : '未下载'}
                      </small>
                      <small>
                        {old.removed_at && formatDate(old.removed_at) + ' · '}
                        {trackSummary(old.media_tracks)}
                      </small>
                    </Link>
                  ))}
                </details>
              )}
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}
