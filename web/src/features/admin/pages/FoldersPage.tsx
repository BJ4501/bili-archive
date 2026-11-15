import { useState } from 'react';
import { addFolder, listFolders, patchFolder, syncFolder, type AdminFolder, type FolderPatch } from '@/api/admin';
import { useResource } from '@/shared/hooks/useResource';
import { useAction } from '@/shared/hooks/useAction';
import { formatDateTime } from '@/shared/lib/format';
import ActionResult from '@/shared/ui/ActionResult';
import StatusMessage from '@/shared/ui/StatusMessage';
import { Badge, Button, DataTable, Input, fieldClass, checkClass } from '@/shared/ui/primitives';
import QualitySelect from '../components/QualitySelect';
import { AdminHeader, AdminPage, inlineFormClass, cellTitleClass, nowrapClass } from '../components/structure';

const folderName = (folder: AdminFolder): string => folder.title || String(folder.media_id);

/** 默认展示本地收藏夹，远端刷新需显式触发；配置更新可能附带后台任务。 */
export default function FoldersPage() {
  const { data, setData, error, loading, reload } = useResource((signal) => listFolders(false, signal));
  const action = useAction();
  const addAction = useAction();
  const [mediaId, setMediaId] = useState('');
  const [monitorNew, setMonitorNew] = useState(true);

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
      return `已添加「${folderName(result)}」${result.job ? `，已加入同步任务 #${result.job.id}` : ''}`;
    });

  return (
    <AdminPage>
      <AdminHeader>
        <h1>收藏夹</h1>
        <Button disabled={action.busy} onClick={refreshRemote}>
          从 B 站刷新列表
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
      <form
        className={inlineFormClass}
        aria-label="添加收藏夹"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <label className={fieldClass}>
          <span>media_id</span>
          <Input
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
          立即监控
        </label>
        <Button type="submit" variant="primary" disabled={addAction.busy}>
          添加
        </Button>
      </form>
      <ActionResult {...addAction} />
      {data && !data.folders.length && <p className="text-muted">还没有收藏夹。</p>}
      {!!data?.folders.length && (
        <DataTable aria-label="收藏夹列表">
          <thead>
            <tr>
              <th>收藏夹</th>
              <th>视频</th>
              <th>上次同步</th>
              <th>监控</th>
              <th>清晰度策略</th>
              <th>全量评论</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.folders.map((folder) => (
              <tr key={folder.media_id} data-media-id={folder.media_id}>
                <th scope="row">
                  <span className={cellTitleClass}>{folderName(folder)}</span>
                  <span className="text-sm text-muted"> #{folder.media_id}</span>
                  {folder.listed === false && (
                    <Badge tone="warn" className="ml-1">
                      已不在 B 站列表
                    </Badge>
                  )}
                </th>
                <td>
                  {folder.items} / {folder.media_count ?? '—'}
                </td>
                <td className={nowrapClass}>{formatDateTime(folder.last_synced_at)}</td>
                <td>
                  <input
                    type="checkbox"
                    checked={folder.monitored}
                    aria-label={`监控 ${folderName(folder)}`}
                    disabled={action.busy}
                    onChange={(event) => update(folder, { monitored: event.currentTarget.checked })}
                  />
                </td>
                <td>
                  <QualitySelect
                    value={folder.quality_policy ?? ''}
                    label={`清晰度策略 ${folderName(folder)}`}
                    inheritLabel="跟随全局设置"
                    disabled={action.busy}
                    onChange={(value) => {
                      void update(folder, { quality_policy: value || null });
                    }}
                  />
                </td>
                <td>
                  <input
                    type="checkbox"
                    checked={folder.full_comment_mode}
                    aria-label={`全量评论 ${folderName(folder)}`}
                    disabled={action.busy}
                    onChange={(event) => update(folder, { full_comment_mode: event.currentTarget.checked })}
                  />
                </td>
                <td className={nowrapClass}>
                  <Button disabled={action.busy} onClick={() => sync(folder, false)}>
                    立即同步
                  </Button>
                  <Button disabled={action.busy} onClick={() => sync(folder, true)}>
                    全量同步
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      )}
    </AdminPage>
  );
}
