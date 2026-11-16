import { useState } from 'react';
import { listSyncExclusions, removeSyncExclusion, type SyncExclusion } from '@/api/admin';
import { useAction } from '@/shared/hooks/useAction';
import { useResource } from '@/shared/hooks/useResource';
import { formatDateTime } from '@/shared/lib/format';
import ActionResult from '@/shared/ui/ActionResult';
import Pager from '@/shared/ui/Pager';
import StatusMessage from '@/shared/ui/StatusMessage';
import { ConfirmDialog } from '@/shared/ui/Dialog';
import Icon from '@/shared/ui/Icon';
import { Button, DataTable, Input } from '@/shared/ui/primitives';
import { unexcludedMessage } from '../model/exclusions';
import { AdminHeader, AdminPage, inlineFormClass, cellTitleClass, nowrapClass } from '../components/structure';

const PAGE_SIZE = 30;

/** 管理手动删除留下的同步排除记录；移出列表可能立即触发抢救，须先确认。 */
export default function ExclusionsPage() {
  const [draft, setDraft] = useState('');
  const [q, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [removing, setRemoving] = useState<SyncExclusion | null>(null);
  const action = useAction();
  const query = { q: q || undefined, page, page_size: PAGE_SIZE };
  const { data, error, loading, reload } = useResource(
    (signal) => listSyncExclusions(query, signal),
    JSON.stringify(query),
  );

  function remove(item: SyncExclusion): void {
    const label = item.title || item.bvid;
    void action.run(async () => {
      const result = await removeSyncExclusion(item.aid);
      await reload();
      setRemoving(null);
      return unexcludedMessage(label, result);
    });
  }

  return (
    <AdminPage>
      <AdminHeader>
        <h1>
          <Icon name="exclude" />
          不再同步
        </h1>
      </AdminHeader>
      <p className="text-muted">
        手动删除的视频会记录在这里，收藏夹同步、自动下载与刷新、重建索引都会跳过它们。远端已失效的视频不会出现在此列表。
      </p>
      <form
        className={inlineFormClass}
        role="search"
        aria-label="搜索不再同步列表"
        onSubmit={(event) => {
          event.preventDefault();
          if (q !== draft.trim()) setPage(1);
          setQuery(draft.trim());
        }}
      >
        <Input
          value={draft}
          onChange={(event) => setDraft(event.currentTarget.value)}
          type="search"
          name="q"
          placeholder="标题或 BV 号"
          aria-label="标题或 BV 号"
        />
        <Button type="submit">搜索</Button>
      </form>
      <StatusMessage loading={loading && !data} error={error} />
      <ActionResult {...action} />
      {data &&
        (data.items.length ? (
          <DataTable aria-label="不再同步列表">
            <thead>
              <tr>
                <th>标题</th>
                <th>BV 号</th>
                <th>删除时间</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.items.map((item) => (
                <tr key={item.aid} data-aid={item.aid}>
                  <th scope="row" className={cellTitleClass}>
                    {item.title || '（无标题快照）'}
                  </th>
                  <td className={nowrapClass}>{item.bvid}</td>
                  <td className={nowrapClass}>{formatDateTime(item.created_at)}</td>
                  <td>
                    <Button
                      disabled={action.busy}
                      onClick={() => {
                        action.setFailure(null);
                        setRemoving(item);
                      }}
                    >
                      移出
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        ) : (
          <p className="text-muted">{q ? '没有匹配的条目。' : '列表为空。'}</p>
        ))}
      {data && <Pager page={data.page} pageSize={data.page_size} total={data.total} onGo={setPage} />}
      <ConfirmDialog
        open={removing !== null}
        title="恢复同步"
        confirmLabel="确认移出"
        busy={action.busy}
        error={action.failure}
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) remove(removing);
        }}
      >
        将「{removing?.title || removing?.bvid}」移出不再同步列表？仍在监控收藏夹中时会立即重新抢救。
      </ConfirmDialog>
    </AdminPage>
  );
}
