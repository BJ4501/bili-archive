import { useEffect, useRef } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { getVideo } from '@/api/videos';
import { useResource } from '@/shared/hooks/useResource';
import StatusMessage from '@/shared/ui/StatusMessage';
import { groupPages } from './model/pages';
import { parseStartTime } from './model/links';
import { selectPage } from './player/model/tracks';
import VideoPlayer, { type VideoPlayerHandle } from './player/VideoPlayer';
import CommentList from './components/CommentList';
import PageList from './components/PageList';
import RevisionList from './components/RevisionList';
import StatChart from './components/StatChart';
import VideoActions from './components/VideoActions';
import VideoInfo from './components/VideoInfo';

/** 以 URL 选择分 P 和历史版本，连接播放器、归档详情及评论锚点。 */
export default function WatchPage() {
  const { bvid = '' } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const query = new URLSearchParams(location.search);
  const { data, error, loading } = useResource((signal) => getVideo(bvid, signal), bvid);
  const selection = selectPage(groupPages(data?.pages ?? []), query.get('p'), query.get('cid'));
  const player = useRef<VideoPlayerHandle>(null);

  useEffect(() => {
    if (!data || !location.hash) return;

    let id: string;
    try {
      id = decodeURIComponent(location.hash.slice(1));
    } catch {
      return;
    }

    document.getElementById(id)?.scrollIntoView();
  }, [data, location.hash]);

  function seekFromQuery(): void {
    const start = parseStartTime(query.get('t'));
    if (start === null) return;

    player.current?.seekTo(start);
    // t 只消费一次，避免切换清晰度再次触发元数据加载后跳回原位置。
    const next = new URLSearchParams(query);
    next.delete('t');
    void navigate({ search: next.toString(), hash: location.hash }, { replace: true });
  }

  function selectVersion(cid: string): void {
    if (!selection) return;

    const next = new URLSearchParams(query);
    next.set('p', String(selection.group.page_no));
    if (selection.group.current?.cid === cid) next.delete('cid');
    else next.set('cid', cid);
    void navigate({ search: next.toString() }, { replace: true });
  }

  return (
    <section>
      <StatusMessage loading={loading} error={error} />
      {data && (
        <article className="watch flex flex-col gap-4">
          {selection && (
            <VideoPlayer
              ref={player}
              key={selection.page.cid}
              page={selection.page}
              group={selection.group}
              onVersion={selectVersion}
              onLoaded={seekFromQuery}
            />
          )}
          <VideoInfo video={data} />
          <VideoActions
            key={data.bvid}
            video={data}
            onDeleted={() => {
              void navigate('/', { replace: true });
            }}
          />
          <div className="watch-panels grid grid-cols-[repeat(auto-fit,minmax(320px,1fr))] items-start gap-4">
            <PageList
              pages={data.pages}
              selected={selection?.group.page_no ?? null}
              cid={selection?.page.cid ?? null}
            />
            <RevisionList revisions={data.revisions} />
          </div>
          <StatChart bvid={data.bvid} />
          <CommentList bvid={data.bvid} />
        </article>
      )}
    </section>
  );
}
