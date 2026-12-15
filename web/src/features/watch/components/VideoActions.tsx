import CopyButton from '@/shared/ui/CopyButton';
import Dialog, { ConfirmDialog } from '@/shared/ui/Dialog';
import { useState } from 'react';
import type { JobAck, VideoDetail } from '@/api/types';
import { backfillHistory, deleteVideo, downloadVideo, fetchFullComments, rescueVideo } from '@/api/videos';
import { useAction } from '@/shared/hooks/useAction';
import { Button, checkClass } from '@/shared/ui/primitives';

const queued = (label: string, job: JobAck) => ({
  job: job.id,
  message: job.created ? `已加入${label}队列（任务 #${job.id}）` : `${label}任务已在队列中（任务 #${job.id}）`,
});

/** 抓取操作只确认入队；删除须二次确认，成功后才通知父页面离开当前视频。 */
export default function VideoActions({
  video,
  onDeleted,
  missing,
}: {
  missing: boolean;
  video: VideoDetail;
  onDeleted: () => void;
}) {
  const [open, setOpen] = useState(false);
  const action = useAction(true);

  const [withFiles, setWithFiles] = useState(false);
  const [confirming, setConfirming] = useState(false);

  function openDelete(): void {
    // 每次都重新选择是否删除文件，避免沿用上一次的危险选项。
    setOpen(false);
    setWithFiles(false);
    action.setFailure(null);
    setConfirming(true);
  }

  async function confirmDelete(): Promise<void> {
    const ok = await action.run(async () => {
      await deleteVideo(video.bvid, withFiles);
      return withFiles ? '已删除归档和本地文件' : '已删除归档，保留本地文件';
    });

    if (ok) {
      setConfirming(false);
      onDeleted();
    }
  }

  const rescue = missing && video.remote_status !== 'normal';
  const download = () => action.run(async () => queued('下载', await downloadVideo(video.bvid)));
  const recover = () => action.run(async () => queued('抢救', await rescueVideo(video.bvid)));
  const result = <>{action.failure && !confirming && <p role="alert">{action.failure}</p>}</>;
  return (
    <div className="watch-actions">
      {(missing || video.archive_status === 'partial') && (
        <Button variant="primary" disabled={action.busy} onClick={rescue ? recover : download}>
          {rescue ? '尝试抢救' : video.archive_status === 'partial' ? '补全归档' : '立即下载'}
        </Button>
      )}
      <Button aria-label="更多操作" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        •••
      </Button>
      {!open && result}
      <Dialog title="视频操作" open={open} onClose={() => setOpen(false)} busy={action.busy}>
        <div className="watch-menu">
          <CopyButton disabled={action.busy} text={video.bvid} label="复制 BV 号" className="button" />{' '}
          <a href={video.url} rel="noopener noreferrer" target="_blank">
            打开 B 站原视频 ↗
          </a>
          <Button disabled={action.busy} onClick={download}>
            {video.archive_status === 'pending' ? '立即下载' : '重新下载'}
          </Button>
          <Button disabled={action.busy} onClick={recover}>
            尝试抢救
          </Button>
          <Button
            disabled={action.busy}
            onClick={() => action.run(async () => queued('历史弹幕回填', await backfillHistory(video.bvid)))}
          >
            回填历史弹幕
          </Button>
          <Button
            disabled={action.busy}
            onClick={() => action.run(async () => queued('全量评论', await fetchFullComments(video.bvid)))}
          >
            抓取全量评论
          </Button>
          <Button variant="danger" disabled={action.busy} onClick={openDelete}>
            删除归档
          </Button>
        </div>
        {result}
      </Dialog>
      <ConfirmDialog
        open={confirming}
        title="删除归档"
        confirmLabel="删除归档"
        danger
        busy={action.busy}
        error={action.failure}
        onClose={() => {
          action.setFailure(null);
          setConfirming(false);
        }}
        onConfirm={() => void confirmDelete()}
      >
        <p className="title-line font-medium wrap-anywhere">{video.title || video.bvid}</p>
        <ul className="mb-4 list-disc pl-5 leading-7 text-muted">
          <li>删除元数据、弹幕、评论记录，取消待执行任务。</li>
          <li>视频会进入「不再同步」列表，移出后可恢复同步。</li>
          <li>默认保留本地文件。</li>
        </ul>
        <label className={checkClass}>
          <input
            type="checkbox"
            name="files"
            disabled={action.busy}
            checked={withFiles}
            onChange={(event) => setWithFiles(event.currentTarget.checked)}
          />
          同时删除已下载的文件
        </label>
      </ConfirmDialog>
    </div>
  );
}
