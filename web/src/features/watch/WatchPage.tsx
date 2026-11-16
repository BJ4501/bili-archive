import { useEffect, useMemo, useRef } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { getVideo } from '@/api/videos';
import { useResource } from '@/shared/hooks/useResource';
import StatusMessage from '@/shared/ui/StatusMessage';
import { Panel } from '@/shared/ui/primitives';
import { groupPages } from './model/pages';
import { parseStartTime } from './model/links';
import { selectPage } from './player/model/tracks';
import { usePlayback } from './player/PlaybackProvider';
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
  const { setSession } = usePlayback();
  const requested = useRef<string | null>(null);
  const query = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const { data: loaded, error, loading } = useResource((signal) => getVideo(bvid, signal), bvid);
  const data = loaded?.bvid === bvid ? loaded : null;
  const selection = useMemo(
    () => selectPage(groupPages(data?.pages ?? []), query.get('p') ?? undefined, query.get('cid')),
    [data?.pages, query],
  );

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

  useEffect(() => {
    if (!data) return;
    if (!selection) {
      setSession((current) => (current?.bvid === bvid ? null : current));
      return;
    }
    const start = parseStartTime(query.get('t'));
    // t 只消费一次，避免切换清晰度再次触发元数据加载后跳回原位置。
    const seek = requested.current === location.key || start === null ? null : { time: start, key: location.key };
    requested.current = location.key;
    setSession((current) => ({
      bvid: data.bvid,
      title: data.title || data.bvid,
      page: selection.page,
      group: selection.group,
      seek: seek ?? (current?.bvid === bvid && current.page.cid === selection.page.cid ? current.seek : null),
    }));
  }, [data, selection, bvid, query, location.key, setSession]);

  return (
    <section className="watch-route">
      <StatusMessage loading={loading} error={error} />
      {data && (
        <article className="watch">
          <VideoInfo video={data} />
          <div className="watch-content">
            <div className="watch-primary">
              <VideoActions
                key={data.bvid}
                video={data}
                onDeleted={() => {
                  setSession((current) => (current?.bvid === data.bvid ? null : current));
                  void navigate('/', { replace: true });
                }}
              />
            </div>
            <aside className="watch-panels" aria-label="视频详情">
              <PageList
                pages={data.pages}
                selected={selection?.group.page_no ?? null}
                cid={selection?.page.cid ?? null}
              />
              <RevisionList revisions={data.revisions} />
            </aside>
            <div className="watch-details">
              <Panel aria-label="归档信息">
                <h2>归档信息</h2>
                <VideoInfo video={data} details />
              </Panel>
              <StatChart bvid={data.bvid} />
              <CommentList bvid={data.bvid} />
            </div>
          </div>
        </article>
      )}
    </section>
  );
}
