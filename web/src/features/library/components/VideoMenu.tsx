import { useState } from 'react';
import { Link } from 'react-router';
import type { VideoCard } from '@/api/types';
import { downloadVideo, rescueVideo } from '@/api/videos';
import { useAction } from '@/shared/hooks/useAction';
import { formatDateTime } from '@/shared/lib/format';
import StatusBadges from '@/shared/ui/StatusBadges';
import Icon from '@/shared/ui/Icon';
import Dialog from '@/shared/ui/Dialog';
import ActionResult from '@/shared/ui/ActionResult';
import { Button } from '@/shared/ui/primitives';

export default function VideoMenu({ video, onClose }: { video: VideoCard; onClose: () => void }) {
  const [confirm, setConfirm] = useState('');
  const action = useAction();
  const bv = video.bvid;
  function submit() {
    void action.run(async () => {
      const job = await (confirm === '抢救' ? rescueVideo : downloadVideo)(bv);
      setConfirm('');
      return (job.created ? '已加入任务队列' : '任务已在队列中') + '（#' + job.id + '）';
    });
  }
  return (
    <Dialog open title={confirm ? '确认' + confirm : '视频详情'} busy={action.busy} onClose={onClose}>
      <div className="lib-info">
        <strong>{video.title || bv}</strong>
        <span>
          {bv} · {video.pages} 个分 P
        </span>
        <StatusBadges remote={video.remote_status} archive={video.archive_status} />
        {confirm ? (
          <>
            <p>将为这个视频提交{confirm}任务，可能产生网络流量和磁盘占用。</p>
            <div className="dialog-actions">
              <Button
                disabled={action.busy}
                onClick={() => {
                  action.setFailure(null);
                  setConfirm('');
                }}
              >
                返回
              </Button>
              <Button disabled={action.busy} variant="primary" onClick={submit}>
                确认{confirm}
              </Button>
            </div>
          </>
        ) : (
          <>
            <span>收藏于 {formatDateTime(video.fav_time)}</span>
            <span>发布于 {formatDateTime(video.pubdate)}</span>
            <div className="lib-actions">
              <Link to={'/watch/' + encodeURIComponent(bv)}>
                <Icon name="play" />
                打开视频
              </Link>
              <a
                href={'https://www.bilibili.com/video/' + encodeURIComponent(bv)}
                target="_blank"
                rel="noopener noreferrer"
              >
                <Icon name="right" />B 站原视频
              </a>
              <button
                disabled={action.busy}
                onClick={() =>
                  action.run(async () => {
                    await navigator.clipboard.writeText(bv);
                    return '已复制 BV 号';
                  })
                }
              >
                <Icon name="list" />
                复制 BV 号
              </button>
              <button
                disabled={action.busy}
                onClick={() => setConfirm(video.archive_status === 'pending' ? '下载' : '重新下载')}
              >
                <Icon name="download" />
                {video.archive_status === 'pending' ? '下载' : '重新下载'}
              </button>
              {video.archive_status !== 'complete' && (
                <button disabled={action.busy} onClick={() => setConfirm('抢救')}>
                  <Icon name="alert" />
                  抢救
                </button>
              )}
            </div>
          </>
        )}
        <ActionResult failure={action.failure} message={confirm ? null : action.message} />
      </div>
    </Dialog>
  );
}
