import Dialog from '@/shared/ui/Dialog';
import { useRef, useState, type FormEvent } from 'react';
import type { JobAck, VideoDetail } from '@/api/types';
import { backfillHistory, deleteVideo, downloadVideo, fetchFullComments, rescueVideo } from '@/api/videos';
import { useAction } from '@/shared/hooks/useAction';
import { Button, checkClass } from '@/shared/ui/primitives';

const queued = (label: string, job: JobAck): string =>
  job.created ? `已加入${label}队列（任务 #${job.id}）` : `${label}任务已在队列中（任务 #${job.id}）`;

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
  const action = useAction();
  const dialog = useRef<HTMLDialogElement>(null);
  const [withFiles, setWithFiles] = useState(false);
  const [confirming, setConfirming] = useState(false);

  function openDelete(): void {
    // 每次都重新选择是否删除文件，避免沿用上一次的危险选项。
    setOpen(false);
    setWithFiles(false);
    action.setFailure(null);
    setConfirming(true);
    dialog.current?.showModal();
  }

  async function confirmDelete(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();

    const ok = await action.run(async () => {
      await deleteVideo(video.bvid, withFiles);
    });

    if (ok) {
      dialog.current?.close();
      onDeleted();
    }
  }

  const rescue = missing && video.remote_status !== 'normal';
  const download = () => action.run(async () => queued('下载', await downloadVideo(video.bvid)));
  const recover = () => action.run(async () => queued('抢救', await rescueVideo(video.bvid)));
  const result = (
    <>
      {action.message && <p role="status">{action.message}</p>}
      {action.failure && !confirming && <p role="alert">{action.failure}</p>}
    </>
  );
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
          <Button
            disabled={action.busy}
            onClick={() =>
              action.run(async () => {
                await navigator.clipboard.writeText(video.bvid);
                return '已复制 BV 号';
              })
            }
          >
            复制 BV 号
          </Button>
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
      <dialog
        ref={dialog}
        className="confirm ui-dialog [&_p]:mb-3"
        aria-labelledby="delete-title"
        onClose={() => setConfirming(false)}
      >
        <form method="dialog" onSubmit={confirmDelete}>
          <h2 id="delete-title">删除归档</h2>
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
              checked={withFiles}
              onChange={(event) => setWithFiles(event.currentTarget.checked)}
            />
            同时删除已下载的文件
          </label>
          {action.failure && (
            <p className="notice error text-danger" role="alert">
              {action.failure}
            </p>
          )}
          <div className="dialog-buttons mt-6 flex justify-end gap-2">
            <Button disabled={action.busy} onClick={() => dialog.current?.close()}>
              取消
            </Button>
            <Button type="submit" variant="danger" disabled={action.busy}>
              确认删除
            </Button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
