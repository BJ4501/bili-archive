import { useRef, useState, type FormEvent } from 'react';
import type { JobAck, VideoDetail } from '@/api/types';
import { backfillHistory, deleteVideo, downloadVideo, fetchFullComments, rescueVideo } from '@/api/videos';
import { useAction } from '@/shared/hooks/useAction';
import { Button, checkClass } from '@/shared/ui/primitives';

const queued = (label: string, job: JobAck): string =>
  job.created ? `已加入${label}队列（任务 #${job.id}）` : `${label}任务已在队列中（任务 #${job.id}）`;

/** 抓取操作只确认入队；删除须二次确认，成功后才通知父页面离开当前视频。 */
export default function VideoActions({ video, onDeleted }: { video: VideoDetail; onDeleted: () => void }) {
  const action = useAction();
  const dialog = useRef<HTMLDialogElement>(null);
  const [withFiles, setWithFiles] = useState(false);
  const [confirming, setConfirming] = useState(false);

  function openDelete(): void {
    // 每次都重新选择是否删除文件，避免沿用上一次的危险选项。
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

  return (
    <div className="actions flex flex-wrap items-center gap-2 border-b border-border pb-4">
      <Button
        disabled={action.busy}
        onClick={() => action.run(async () => queued('下载', await downloadVideo(video.bvid)))}
      >
        重新下载
      </Button>
      <Button
        disabled={action.busy}
        onClick={() => action.run(async () => queued('抢救', await rescueVideo(video.bvid)))}
      >
        抢救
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
        全量评论
      </Button>
      <Button variant="danger" disabled={action.busy} onClick={openDelete}>
        删除…
      </Button>
      {action.message && (
        <p className="notice text-muted" role="status">
          {action.message}
        </p>
      )}
      {action.failure && !confirming && (
        <p className="notice error text-danger" role="alert">
          {action.failure}
        </p>
      )}
      <dialog
        ref={dialog}
        className="confirm m-auto max-w-[440px] rounded-dialog border border-border bg-surface p-6 text-content shadow-popup backdrop:bg-black/32 [&_p]:mb-3"
        aria-labelledby="delete-title"
        onClose={() => setConfirming(false)}
      >
        <form method="dialog" onSubmit={confirmDelete}>
          <h2 id="delete-title">删除归档</h2>
          <p className="title-line font-medium wrap-anywhere">{video.title || video.bvid}</p>
          <p className="text-muted">将删除该视频的元数据、弹幕、评论记录并取消其待执行任务，本地文件默认保留。</p>
          <p className="notice text-muted">
            视频会进入「不再同步」列表：收藏夹同步、自动下载与刷新都会跳过它，即使仍在收藏夹中也不会重新入库；可在管理页「不再同步」中移出。这与「远端已失效」不同，后者不会停止同步。
          </p>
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
