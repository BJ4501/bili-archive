import { lazy, Suspense, useCallback, useLayoutEffect, useEffect, useRef } from 'react';
import { useLocation, useMatch, useNavigate, useNavigation } from 'react-router';
import Icon from '@/shared/ui/Icon';
import StatusMessage from '@/shared/ui/StatusMessage';
import { Button } from '@/shared/ui/primitives';
import { usePlayback } from './PlaybackProvider';
import type { VideoPlayerHandle } from './VideoPlayer';

const VideoPlayer = lazy(() => import('./VideoPlayer'));

export default function PersistentPlayer() {
  const { session, setSession, continuous } = usePlayback();
  const match = useMatch('/watch/:bvid');
  const location = useLocation();
  const navigate = useNavigate();
  const navigation = useNavigation();
  const player = useRef<VideoPlayerHandle>(null);
  const container = useRef<HTMLDivElement>(null);
  const pin = useRef(false);

  const wasMini = useRef(false);
  const mini = session !== null && match?.params.bvid !== session.bvid;

  const seekFromQuery = useCallback(() => {
    if (!session?.seek || !player.current?.seekTo(session.seek.time)) return;
    setSession((current) => (current?.seek === session.seek ? { ...current, seek: null } : current));
    if (location.key === session.seek.key && navigation.state === 'idle') {
      const query = new URLSearchParams(location.search);
      query.delete('t');
      void navigate({ pathname: location.pathname, search: query.toString(), hash: location.hash }, { replace: true });
    }
  }, [session, setSession, location, navigation.state, navigate]);

  useEffect(seekFromQuery, [seekFromQuery]);
  // 暂停离页只隐藏节点，返回时保留 DASH 缓冲、清晰度和进度。已打开的小窗暂停后仍可继续操作。
  useLayoutEffect(() => {
    const box = container.current;
    if (!box) return;
    box.hidden = mini && !pin.current && box.querySelector('video')?.paused !== false;
    pin.current = false;
  }, [mini, session?.bvid]);
  useEffect(() => {
    if (!mini && wasMini.current && !location.hash) {
      container.current?.scrollIntoView({ block: 'start' });
      container.current?.focus({ preventScroll: true });
    }
    wasMini.current = mini;
  }, [mini, location.hash]);

  if (!session) return null;
  const pathname = `/watch/${encodeURIComponent(session.bvid)}`;

  return (
    <div
      ref={container}
      id="watch-player"
      className={`playback-slot${mini ? ' mini-player' : ''}`}
      role={mini ? 'region' : undefined}
      aria-label={mini ? '小窗播放器' : undefined}
      tabIndex={-1}
    >
      {mini && (
        <div className="mini-player-header">
          <div className="mini-player-title">
            <strong title={session.title}>{session.title}</strong>
            <span title={session.page.part_title}>
              P{session.group.page_no} · {session.page.part_title}
            </span>
          </div>
          <Button
            variant="link"
            aria-label="返回播放页"
            title="返回播放页"
            onClick={() => {
              const search = new URLSearchParams({ p: String(session.group.page_no), cid: session.page.cid });
              void navigate({ pathname, search: search.toString() });
            }}
          >
            <Icon name="restore" />
          </Button>
          <Button variant="link" aria-label="关闭小窗" title="关闭小窗" onClick={() => setSession(null)}>
            <Icon name="close" />
          </Button>
        </div>
      )}
      <Suspense fallback={<StatusMessage loading />}>
        <VideoPlayer
          ref={player}
          key={`${session.bvid}:${session.page.cid}`}
          page={session.page}
          title={session.title}
          group={session.group}
          mini={mini}
          onMini={() => {
            pin.current = true;
            void navigate('/');
          }}
          autoStart={session.autoStart}
          onNext={
            !mini && session.next
              ? () => {
                  void navigate({ pathname, search: '?p=' + session.next }, { state: { continuous: true } });
                }
              : undefined
          }
          continuous={continuous}

          onLoaded={seekFromQuery}
          onVersion={(cid) => {
            const search = new URLSearchParams({ p: String(session.group.page_no) });
            if (session.group.current?.cid !== cid) search.set('cid', cid);
            void navigate({ pathname, search: search.toString() }, { replace: true });
          }}
        />
      </Suspense>
    </div>
  );
}
