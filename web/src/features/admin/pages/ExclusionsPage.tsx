import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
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
import { AdminHeader, AdminPage } from '../components/structure';
import './folders.css';
import './sources.css';

const PAGE_SIZE = 30;

function Bvid({ value }: { value: string }) {
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    if (!feedback) return;
    const id = setTimeout(() => setFeedback(''), 2000);
    return () => clearTimeout(id);
  }, [feedback]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback('已复制');
    } catch {
      setFeedback('请手动复制');
    }
  }
  return (
    <button className="ex-copy" title="复制 BV 号" onClick={() => void copy()}>
      {value} <span aria-live="polite">{feedback || '复制'}</span>
    </button>
  );
}

export default function ExclusionsPage() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q')?.trim() ?? '';
  const n = Number(params.get('page'));
  const page = Number.isSafeInteger(n) && n > 0 ? n : 1;
  const [draft, setDraft] = useState(q);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    setDraft(q);
    return () => clearTimeout(timer.current);
  }, [q, page]);
  function go(term: string, next: number, replace = false) {
    clearTimeout(timer.current);
    const query = new URLSearchParams();
    if (term) query.set('q', term);
    if (next > 1) query.set('page', String(next));
    setParams(query, { replace });
  }
  function search(value: string) {
    setDraft(value);
    clearTimeout(timer.current);
    if (!value.trim()) go('', 1, true);
    else if (value.trim() !== q) timer.current = setTimeout(() => go(value.trim(), 1, true), 300);
  }
  const [restoring, setRestoring] = useState<SyncExclusion | null>(null);
  const action = useAction();
  const query = { q: q || undefined, page, page_size: PAGE_SIZE };
  const { data, error, loading, reload } = useResource(
    (signal) => listSyncExclusions(query, signal),
    JSON.stringify(query),
  );
  function restore(item: SyncExclusion) {
    void action.run(async () => {
      const result = await removeSyncExclusion(item.aid);
      if (page > 1 && data?.items.length === 1) go(q, page - 1, true);
      else await reload();
      setRestoring(null);
      return unexcludedMessage(item.title || item.bvid, result);
    });
  }
  return (
    <AdminPage className="fm-page ex-page">
      <AdminHeader>
        <h1>
          <Icon name="exclude" />
          不再同步 {data && <span className="ex-count">{data.total}</span>}
        </h1>
      </AdminHeader>
      <div className="fm-tools">
        <details>
          <summary>
            手动删除的视频将跳过后续同步和自动下载。<span>了解详情</span>
          </summary>
          <p>刷新和重建索引也会跳过这些视频。仅在 B 站失效的视频不会列在这里。恢复同步不会直接还原已删除的文件。</p>
        </details>
        <form
          role="search"
          aria-label="搜索不再同步列表"
          onSubmit={(e) => {
            e.preventDefault();
            go(draft.trim(), 1, true);
          }}
        >
          <label className="fm-search">
            <Icon name="search" />
            <Input
              type="search"
              aria-label="标题或 BV 号"
              placeholder="搜索标题或 BV 号"
              value={draft}
              onChange={(e) => search(e.target.value)}
            />
          </label>
        </form>
      </div>
      <StatusMessage loading={loading} error={error} />
      <ActionResult message={action.message} />
      {data &&
        !loading &&
        !error &&
        (data.items.length ? (
          <DataTable aria-label="不再同步列表">
            <thead>
              <tr>
                <th>视频信息</th>
                <th>删除时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item) => (
                <tr key={item.aid} data-aid={item.aid}>
                  <th scope="row">
                    <strong>{item.title || '未记录标题'}</strong>
                    <Bvid value={item.bvid} />
                  </th>
                  <td>
                    <time dateTime={item.created_at}>{formatDateTime(item.created_at)}</time>
                  </td>
                  <td>
                    <Button
                      disabled={action.busy}
                      onClick={() => {
                        action.setFailure(null);
                        setRestoring(item);
                      }}
                    >
                      <Icon name="refresh" />
                      恢复同步
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        ) : (
          <div className="source-blank">
            <span className="fm-symbol">
              <Icon name={q ? 'search' : 'exclude'} />
            </span>
            {page > 1 ? (
              <>
                <strong>本页没有记录</strong>
                <Button onClick={() => go(q, 1, true)}>返回第一页</Button>
              </>
            ) : q ? (
              <>
                <strong>没有匹配的视频</strong>
                <p>换个标题或 BV 号试试。</p>
                <Button onClick={() => search('')}>清除搜索</Button>
              </>
            ) : (
              <>
                <strong>暂无不再同步的视频</strong>
                <p>手动删除的视频会显示在这里，你可以随时恢复同步。</p>
              </>
            )}
          </div>
        ))}
      {data && <Pager page={data.page} pageSize={data.page_size} total={data.total} onGo={(next) => go(q, next)} />}
      <ConfirmDialog
        open={!!restoring}
        title="恢复同步"
        confirmLabel="恢复同步"
        busy={action.busy}
        error={action.failure}
        onClose={() => setRestoring(null)}
        onConfirm={() => {
          if (restoring) restore(restoring);
        }}
      >
        <strong className="wrap-anywhere">{restoring?.title || restoring?.bvid}</strong>
        {restoring?.title && <p className="text-sm text-muted">{restoring.bvid}</p>}
        <p className="mt-3">该视频将重新允许同步。如果仍在监控的收藏夹中，将立即尝试重新归档。</p>
      </ConfirmDialog>
    </AdminPage>
  );
}
