import { useState } from 'react';
import { Link } from 'react-router';
import type { VideoCard as Video } from '@/api/types';
import { formatCount, formatDate, formatDuration } from '@/shared/lib/format';
import { archiveLabel, remoteLabel } from '@/shared/model/video';
import Icon from '@/shared/ui/Icon';
import { toLibraryQuery, withFilter, type LibraryFilter } from '../model/query';

export default function VideoCard({
  video,
  filter,
  onMore,
}: {
  video: Video;
  filter: LibraryFilter;
  onMore: () => void;
}) {
  const cover = video.cover ? video.cover + '?w=320' : null;
  const [failedCover, setFailedCover] = useState<string | null>(null);
  const title = video.title || video.bvid;
  const owner = video.owner.name || String(video.owner.mid ?? '未知 UP 主');
  const views = video.view;
  const published = filter.sort === 'pubdate';
  return (
    <article className="video-card" data-bvid={video.bvid}>
      <Link to={'/watch/' + encodeURIComponent(video.bvid)} className="lib-watch" aria-label={title} title={title}>
        <span className="lib-cover">
          {cover && failedCover !== cover ? (
            <img
              src={cover}
              alt=""
              loading="lazy"
              decoding="async"
              width={320}
              height={180}
              onError={() => setFailedCover(cover)}
            />
          ) : (
            <span className="lib-placeholder">
              <Icon name="play" />
            </span>
          )}
          <span className="lib-play">
            <Icon name="play" />
          </span>
          <span className="lib-overlay">
            {views !== null && (
              <span>
                <Icon name="play" />
                {views < 10000 ? views.toLocaleString('zh-CN') : formatCount(views)}
              </span>
            )}
            <span>
              {video.pages > 1 && <b>{video.pages}P</b>}
              {formatDuration(video.duration)}
            </span>
          </span>
        </span>
        <span className="video-title">{title}</span>
      </Link>
      <div className="lib-badges">
        {video.remote_status !== 'normal' && (
          <span data-remote={video.remote_status} title="B 站状态">
            {remoteLabel(video.remote_status)}
          </span>
        )}
        <span data-archive={video.archive_status} title="本地归档状态">
          {video.archive_status === 'complete' && <Icon name="check" />}
          {archiveLabel(video.archive_status)}
        </span>
      </div>
      {video.owner.mid !== null ? (
        <Link
          className="lib-owner"
          title={owner}
          to={{
            pathname: '/',
            search: new URLSearchParams(toLibraryQuery(withFilter(filter, { up: video.owner.mid }))).toString(),
          }}
        >
          {owner}
        </Link>
      ) : (
        <span className="lib-owner">{owner}</span>
      )}
      <span className="lib-date">
        {published ? '发布于' : '收藏于'} {formatDate(published ? video.pubdate : video.fav_time)}
      </span>
      <button
        className="lib-more"
        type="button"
        aria-label="更多操作"
        title="更多操作"
        aria-haspopup="dialog"
        onClick={onMore}
      >
        <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          {[4, 10, 16].map((x) => (
            <circle key={x} cx={x} cy="10" r="1.6" />
          ))}
        </svg>
      </button>
    </article>
  );
}
