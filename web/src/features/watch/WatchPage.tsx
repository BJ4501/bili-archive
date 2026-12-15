import { useEffect, useState, useMemo, useRef } from 'react';
import { Link, useNavigationType, useLocation, useNavigate, useParams } from 'react-router';
import './watch.css';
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
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  const { setSession } = usePlayback();
  const [tab, setTab] = useState('评论');
  const [count, setCount] = useState<number>();
  const requested = useRef<string | null>(null);
  const query = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const { data: loaded, error, loading, reload } = useResource((signal) => getVideo(bvid, signal), bvid);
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

    if (tab !== '评论' && id.startsWith('comment')) return;
    const comment = id.startsWith('comment-');
    const target = document.getElementById(id);
    const destination = target ?? (comment ? document.getElementById('comments-title') : null);
    destination?.scrollIntoView({ block: comment && target ? 'center' : 'start' });
  }, [data, location.hash, tab, count]);
  useEffect(() => {
    if (location.hash) setTab('评论');
  }, [location.hash]);
  // 跳过缺失视频轨的分 P，避免自动连播停在待下载页。
  const next = groupPages(data?.pages ?? []).find(
    (g) => g.page_no > (selection?.group.page_no ?? 0) && g.current?.media_tracks.some((t) => t.kind === 'video'),
  )?.page_no;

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
      next,
      autoStart: navigationType === 'PUSH' && Boolean(location.state?.continuous),
      seek: seek ?? (current?.bvid === bvid && current.page.cid === selection.page.cid ? current.seek : null),
    }));
  }, [data, selection, bvid, query, location.key, location.state, navigationType, next, setSession]);

  return (
    <section className="watch-route">
      <StatusMessage loading={loading} error={error} onRetry={reload} stale={!!data} skeleton="list" />
      {error && <Link to="/">返回视频库</Link>}
      {data && (
        <article className="watch">
          <div className="watch-heading">
            <VideoInfo video={data} />

            <VideoActions
              key={data.bvid}
              missing={!selection?.page.media_tracks.some((t) => t.kind === 'video')}
              video={data}
              onDeleted={() => {
                setSession((current) => (current?.bvid === data.bvid ? null : current));
                void navigate('/', { replace: true });
              }}
            />
          </div>
          <div className="watch-content">
            <aside className="watch-panels" aria-label="视频详情">
              <PageList
                pages={data.pages}
                selected={selection?.group.page_no ?? null}
                cid={selection?.page.cid ?? null}
              />
              <VideoInfo video={data} summary />
            </aside>
            <div className="watch-details">
              <div className="watch-tabs" role="group" aria-label="视频内容">
                <h2 id="comments-title">
                  <button aria-pressed={tab === '评论'} onClick={() => setTab('评论')}>
                    评论{count !== undefined && <small>{count}</small>}
                  </button>
                </h2>
                {['归档详情', '数据趋势', '变更记录'].map((name) => (
                  <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>
                    {name}
                  </button>
                ))}
              </div>
              <div hidden={tab !== '评论'}>
                <CommentList key={data.bvid} bvid={data.bvid} onCount={setCount} />
              </div>
              {tab === '归档详情' && (
                <Panel aria-label="归档信息">
                  <h2>归档信息</h2>
                  <VideoInfo video={data} details />
                </Panel>
              )}
              {tab === '数据趋势' && <StatChart bvid={data.bvid} />}
              {tab === '变更记录' && <RevisionList revisions={data.revisions} />}
            </div>
          </div>
        </article>
      )}
    </section>
  );
}
