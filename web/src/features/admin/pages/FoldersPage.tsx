import { useState } from 'react';
import { Link } from 'react-router';
import { addFolder, listFolders, patchFolder, syncFolder, type AdminFolder, type FolderPatch } from '@/api/admin';
import { useResource } from '@/shared/hooks/useResource';
import { useAction } from '@/shared/hooks/useAction';
import { formatDateTime } from '@/shared/lib/format';
import ActionResult from '@/shared/ui/ActionResult';
import StatusMessage from '@/shared/ui/StatusMessage';
import { Badge, Button, Input, fieldClass, checkClass } from '@/shared/ui/primitives';
import Dialog, { ConfirmDialog } from '@/shared/ui/Dialog';
import Icon from '@/shared/ui/Icon';
import QualitySelect from '../components/QualitySelect';
import { AdminHeader, AdminPage, formClass } from '../components/structure';

const folderName = (folder: AdminFolder): string => folder.title || String(folder.media_id);

/** 默认展示本地收藏夹，远端刷新需显式触发；配置更新可能附带后台任务。 */
export default function FoldersPage() {
  const { data, setData, error, loading, reload } = useResource((signal) => listFolders(false, signal));
  const action = useAction();
  const addAction = useAction();
  const [mediaId, setMediaId] = useState('');
  const [monitorNew, setMonitorNew] = useState(false);
  const [adding, setAdding] = useState(false);
  const [fullSync, setFullSync] = useState<AdminFolder | null>(null);

  const refreshRemote = () =>
    action.run(async () => {
      setData(await listFolders(true));
      return '已从 B 站刷新收藏夹列表';
    });

  const update = (folder: AdminFolder, patch: FolderPatch) =>
    action.run(async () => {
      const { job, full_comment_jobs: fullJobs, ...updated } = await patchFolder(folder.media_id, patch);
      setData((current) =>
        current
          ? {
              ...current,
              folders: current.folders.map((item) => (item.media_id === updated.media_id ? updated : item)),
            }
          : current,
      );

      const suffix = job ? `，已加入同步任务 #${job.id}` : '';
      const full = fullJobs === undefined ? '' : `，新排入 ${fullJobs} 个全量评论任务（P4）`;
      return `已更新「${folderName(updated)}」${suffix}${full}`;
    });

  const sync = (folder: AdminFolder, full: boolean) =>
    action.run(async () => {
      const job = await syncFolder(folder.media_id, full);
      return `「${folderName(folder)}」已加入${full ? '全量' : ''}同步任务 #${job.id}`;
    });

  const add = () =>
    addAction.run(async () => {
      const id = mediaId.trim();
      if (!/^[1-9]\d*$/.test(id)) throw new Error('media_id 应为正整数');

      const result = await addFolder(Number(id), monitorNew);
      setMediaId('');
      await reload();
      setAdding(false);
      return `已添加「${folderName(result)}」${result.job ? `，已加入同步任务 #${result.job.id}` : ''}`;
    });

  return (
    <AdminPage>
      <AdminHeader>
        <h1>
          <Icon name="folder" />
          收藏夹
        </h1>
        <Button disabled={action.busy} onClick={refreshRemote}>
          <Icon name="refresh" />从 B 站刷新列表
        </Button>
        <Button
          variant="primary"
          onClick={() => {
            addAction.setFailure(null);
            setMonitorNew(false);
            setAdding(true);
          }}
        >
          <Icon name="plus" />
          添加收藏夹
        </Button>
      </AdminHeader>
      <StatusMessage loading={loading && !data} error={error} />
      {!!data?.notices.length && (
        <ul className="plain-list list-none" aria-label="提示">
          {data.notices.map((notice) => (
            <li key={notice} className="notice text-warn">
              {notice}
            </li>
          ))}
        </ul>
      )}
      <ActionResult {...action} />
      <ActionResult message={addAction.message} />
      <Dialog open={adding} title="添加收藏夹" busy={addAction.busy} onClose={() => setAdding(false)}>
        <form
          className={formClass}
          aria-label="添加收藏夹"
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <label className={fieldClass}>
            <span>media_id</span>
            <Input
              autoFocus
              value={mediaId}
              onChange={(event) => setMediaId(event.currentTarget.value)}
              name="media_id"
              inputMode="numeric"
              placeholder="收藏夹 ID"
            />
          </label>
          <label className={checkClass}>
            <input
              type="checkbox"
              checked={monitorNew}
              onChange={(event) => setMonitorNew(event.currentTarget.checked)}
            />
            开启同步
          </label>
          <div className="dialog-actions">
            <Button disabled={addAction.busy} onClick={() => setAdding(false)}>
              取消
            </Button>
            <Button type="submit" variant="primary" disabled={addAction.busy}>
              添加
            </Button>
          </div>
          <ActionResult failure={addAction.failure} />
        </form>
      </Dialog>
      {data && !data.folders.length && <p className="text-muted">还没有收藏夹。</p>}
      {!!data?.folders.length && (
        <div className="folder-grid" role="list" aria-label="收藏夹列表">
          {data.folders.map((folder) => (
            <article className="folder-card" role="listitem" key={folder.media_id} data-media-id={folder.media_id}>
              <header className="folder-heading">
                <div className="folder-symbol">
                  <Icon name="folder" />
                </div>
                <div className="min-w-0 flex-1">
                  <h2>
                    <Link to={`/?folder=${folder.media_id}`}>{folderName(folder)}</Link>
                  </h2>
                  <span className="text-sm text-muted">#{folder.media_id}</span>
                </div>
                <Badge tone={folder.monitored ? 'ok' : 'default'}>
                  {folder.monitored ? '已开启同步' : '未开启同步'}
                </Badge>
              </header>
              {folder.listed === false && <Badge tone="warn">已不在 B 站列表</Badge>}
              <dl className="folder-counts">
                <div>
                  <dt>本地条目</dt>
                  <dd>{folder.items}</dd>
                </div>
                <div>
                  <dt>B 站收藏</dt>
                  <dd>{folder.media_count ?? '—'}</dd>
                </div>
              </dl>
              <p className="folder-sync">
                <Icon name="clock" />
                <span>上次同步：{formatDateTime(folder.last_synced_at)}</span>
              </p>
              <div className="folder-options">
                <label className="folder-toggle">
                  <span>开启同步</span>
                  <input
                    className="switch"
                    type="checkbox"
                    checked={folder.monitored}
                    aria-label={`同步 ${folderName(folder)}`}
                    disabled={action.busy}
                    onChange={(event) => update(folder, { monitored: event.currentTarget.checked })}
                  />
                </label>
                <label className={fieldClass}>
                  <span>清晰度策略</span>
                  <QualitySelect
                    value={folder.quality_policy ?? ''}
                    label={`清晰度策略 ${folderName(folder)}`}
                    inheritLabel="跟随全局设置"
                    disabled={action.busy}
                    onChange={(value) => {
                      void update(folder, { quality_policy: value || null });
                    }}
                  />
                </label>
                <label className="folder-toggle">
                  <span>全量评论</span>
                  <input
                    className="switch"
                    type="checkbox"
                    checked={folder.full_comment_mode}
                    aria-label={`全量评论 ${folderName(folder)}`}
                    disabled={action.busy}
                    onChange={(event) => update(folder, { full_comment_mode: event.currentTarget.checked })}
                  />
                </label>
              </div>
              <footer className="folder-actions">
                <Button
                  variant="primary"
                  disabled={action.busy || !folder.monitored}
                  title={folder.monitored ? undefined : '请先开启同步'}
                  onClick={() => sync(folder, false)}
                >
                  <Icon name="refresh" />
                  立即同步
                </Button>
                <Button
                  disabled={action.busy || !folder.monitored}
                  title={folder.monitored ? undefined : '请先开启同步'}
                  onClick={() => {
                    action.setFailure(null);
                    setFullSync(folder);
                  }}
                >
                  全量同步
                </Button>
              </footer>
            </article>
          ))}
        </div>
      )}
      <ConfirmDialog
        open={fullSync !== null}
        title="全量同步"
        confirmLabel="开始同步"
        busy={action.busy}
        error={action.failure}
        onClose={() => setFullSync(null)}
        onConfirm={() => {
          if (fullSync)
            void sync(fullSync, true).then((ok) => {
              if (ok) setFullSync(null);
            });
        }}
      >
        将为「{fullSync && folderName(fullSync)}」加入全量同步任务。
      </ConfirmDialog>
    </AdminPage>
  );
}
