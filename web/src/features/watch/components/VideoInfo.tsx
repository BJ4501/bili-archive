import { useState, Fragment } from 'react';
import { Link } from 'react-router';
import type { VideoDetail } from '@/api/types';
import { formatCount, formatDateTime, formatDuration } from '@/shared/lib/format';
import { archiveLabel, remoteLabel } from '@/shared/model/video';
import { Badge } from '@/shared/ui/primitives';
import { tagNames } from '../model/tags';

const STAT_FIELDS = [
  ['view', '播放'],
  ['like', '点赞'],
  ['coin', '投币'],
  ['fav', '收藏'],
  ['danmaku', '弹幕'],
  ['reply', '评论'],
] as const;

/** 展示本地元数据及采样统计；收藏夹只列仍有效的关联，不混入已取消收藏的历史记录。 */
export default function VideoInfo({
  video,
  details = false,
  summary = false,
}: {
  summary?: boolean;
  video: VideoDetail;
  details?: boolean;
}) {
  const folders = video.folders.filter((folder) => folder.unfavorited_at === null);

  const [expanded, setExpanded] = useState(false);
  if (!details && !summary)
    return (
      <header className="video-info flex flex-col gap-2 py-1">
        {video.remote_status !== 'normal' && (
          <p
            className="notice error invalid-banner rounded-button border border-transparent border-l-[3px] border-l-danger bg-danger-soft px-3 py-2 text-danger"
            role="status"
          >
            B 站上已失效（{remoteLabel(video.remote_status)}），以下为本地归档内容
          </p>
        )}
        <h1 className="video-heading m-0 wrap-anywhere">{video.title || video.bvid}</h1>
        <p className="info-line flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted">
          {video.owner.mid !== null && (
            <Link
              to={`/?up=${video.owner.mid}`}
              aria-label={String(video.owner.name ?? video.owner.mid)}
              className="owner font-medium wrap-anywhere text-content hover:text-accent"
            >
              <b aria-hidden="true">{Array.from(video.owner.name || 'UP')[0]}</b>
              {video.owner.name ?? video.owner.mid}
            </Link>
          )}
          {video.stat && <span>{formatCount(video.stat.view)} 播放</span>}
          <span>发布于 {formatDateTime(video.pubdate)}</span>
          <span>时长 {formatDuration(video.duration)}</span>
          <a
            aria-label={video.bvid + ' 原链接'}
            href={video.url}
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
          >
            {video.bvid} ↗
          </a>
          <Badge tone={video.archive_status === 'complete' ? 'ok' : 'warn'}>{archiveLabel(video.archive_status)}</Badge>
        </p>
        {video.incomplete_reason && <p className="notice text-muted">未完整归档：{video.incomplete_reason}</p>}
      </header>
    );

  const tags = tagNames(video.tags);

  if (summary)
    return (
      <section className="watch-summary panel">
        <h2>视频简介</h2>
        {video.desc ? (
          <p className="desc whitespace-pre-wrap wrap-anywhere" data-open={expanded}>
            {video.desc}
          </p>
        ) : (
          <span>暂无简介</span>
        )}
        {video.desc && (video.desc.length > 42 || video.desc.split('\n').length > 2) && (
          <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? '收起' : '展开简介'}
          </button>
        )}
        {tags.length > 0 && (
          <ul className="tags flex list-none flex-wrap gap-2" aria-label="标签">
            {tags.map((tag, index) => (
              <li
                key={`${index}:${tag}`}
                className="tag rounded-full bg-surface-hover px-3 py-[2px] text-sm leading-[18px] text-muted"
              >
                {tag}
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  return (
    <div className="video-archive flex flex-col gap-4">
      {video.stat && (
        <dl
          className="stats flex flex-wrap gap-x-6 gap-y-2 text-base [&_dt]:text-muted [&_dd]:font-medium [&_dd]:tabular-nums"
          title={`快照于 ${formatDateTime(video.stat.captured_at)}`}
        >
          {STAT_FIELDS.map(([key, label]) => (
            <div key={key} className="flex gap-1">
              <dt>{label}</dt>
              <dd>{formatCount(video.stat![key])}</dd>
            </div>
          ))}
          <div className="flex gap-1">
            <dt>统计时间</dt>
            <dd>{formatDateTime(video.stat.captured_at)}</dd>
          </div>
        </dl>
      )}
      {folders.length > 0 && (
        <p className="text-muted">
          收藏夹：
          {folders.map((folder, index) => (
            <Fragment key={folder.media_id}>
              {index > 0 && '、'}
              <Link to={`/?folder=${folder.media_id}`}>{folder.title || folder.media_id}</Link>
            </Fragment>
          ))}
        </p>
      )}
      {!!video.subscriptions?.length && (
        <p className="text-muted">
          订阅来源：
          {video.subscriptions.map((subscription, index) => (
            <Fragment key={subscription.id}>
              {index > 0 && '、'}
              <Link to={`/?subscription=${subscription.id}`}>{subscription.title}</Link>
            </Fragment>
          ))}
        </p>
      )}
    </div>
  );
}
