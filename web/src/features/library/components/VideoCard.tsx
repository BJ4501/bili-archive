import { Link } from 'react-router';
import type { VideoCard as Video } from '@/api/types';
import { formatDate, formatDuration } from '@/shared/lib/format';
import StatusBadges from '@/shared/ui/StatusBadges';

/** 展示归档摘要；封面链接作为装饰，键盘和读屏通过标题链接进入视频。 */
export default function VideoCard({ video }: { video: Video }) {
  const watch = `/watch/${encodeURIComponent(video.bvid)}`;
  const cover = video.cover ? `${video.cover}?w=320` : null;

  return (
    <article
      className="video-card group flex flex-col gap-2 rounded-panel border border-border bg-surface p-2 shadow-panel transition-[box-shadow,transform,border-color] duration-200 hover:-translate-y-[2px] hover:border-border-strong hover:shadow-[0_4px_12px_rgb(0_0_0/6%)]"
      data-bvid={video.bvid}
    >
      <Link
        to={watch}
        className="cover relative block aspect-[16/10] overflow-hidden rounded-image bg-surface-hover"
        tabIndex={-1}
        aria-hidden="true"
      >
        {cover && (
          <img
            src={cover}
            alt=""
            loading="lazy"
            decoding="async"
            width={320}
            height={200}
            className="block h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          />
        )}
        <span className="cover-length absolute right-[6px] bottom-[6px] rounded-[4px] bg-black/55 px-[6px] text-sm leading-[18px] text-white tabular-nums">
          {formatDuration(video.duration)}
        </span>
        {video.pages > 1 && (
          <span className="cover-pages absolute top-[6px] left-[6px] rounded-[4px] bg-pink px-[6px] text-sm leading-[18px] font-medium text-white tabular-nums">
            {video.pages}P
          </span>
        )}
      </Link>
      <div className="card-body flex flex-col gap-[6px] px-1 pb-1">
        <Link
          to={watch}
          className="video-title line-clamp-2 min-h-[3em] font-medium leading-[1.5] wrap-anywhere text-content transition-colors hover:text-accent hover:no-underline"
        >
          {video.title || video.bvid}
        </Link>
        <p className="card-meta flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          {video.owner.mid !== null && (
            <Link
              to={`/?up=${video.owner.mid}`}
              className="owner wrap-anywhere text-muted hover:text-accent hover:no-underline"
            >
              {video.owner.name ?? video.owner.mid}
            </Link>
          )}
          <span className="text-weak">收藏于 {formatDate(video.fav_time)}</span>
          <span className="text-weak">{video.pages} 个分 P</span>
        </p>
        <StatusBadges remote={video.remote_status} archive={video.archive_status} />
      </div>
    </article>
  );
}
