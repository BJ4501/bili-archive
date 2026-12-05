import { useState } from 'react';
import { Link } from 'react-router';
import {
  addFolder,
  getSettings,
  listFolders,
  patchFolder,
  syncFolder,
  type AdminFolder,
  type FolderPatch,
} from '@/api/admin';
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
import {
  describeScopeChange,
  effectiveSinceForDraft,
  formatFolderScope,
  formatGlobalSince,
  initialSinceDraft,
  resolveSince,
  type SinceDraft,
  type SinceMode,
} from '../model/folders';

const folderName = (folder: AdminFolder): string => folder.title || String(folder.media_id);

interface ScopeFieldsProps {
  draft: SinceDraft;
  globalSince: string | null;
  onChange: (next: SinceDraft) => void;
  changeHint?: string | null;
}

function ScopeFields({ draft, globalSince, onChange, changeHint }: ScopeFieldsProps) {
  const setMode = (mode: SinceMode) => onChange({ ...draft, mode });
  const nextEffective = effectiveSinceForDraft(draft, globalSince);

  return (
    <fieldset className="flex flex-col gap-2 border-0 p-0">
      <legend className="mb-1 text-sm font-medium">归档起始时间</legend>
      <label className={checkClass}>
        <input
          type="radio"
          name="folder-since-mode"
          checked={draft.mode === 'inherit'}
          onChange={() => setMode('inherit')}
        />
        <span>跟随全局默认（{formatGlobalSince(globalSince)}）</span>
      </label>
      <label className={checkClass}>
        <input
          type="radio"
          name="folder-since-mode"
          checked={draft.mode === 'custom'}
          onChange={() => setMode('custom')}
        />
        <span>自定义起始时间</span>
      </label>
      {draft.mode === 'custom' && (
        <label className={fieldClass}>
          <span className="sr-only">起始时间</span>
          <Input
            type="datetime-local"
            name="since"
            value={draft.custom}
            onChange={(event) => onChange({ ...draft, custom: event.currentTarget.value })}
          />
        </label>
      )}
      <label className={checkClass}>
        <input
          type="radio"
          name="folder-since-mode"
          checked={draft.mode === 'unbounded'}
          onChange={() => setMode('unbounded')}
        />
        <span>不限制（大收藏夹会排入大量任务）</span>
      </label>
      {nextEffective !== null && (
        <p className="notice text-warn">起始时间之前收藏的视频不会建档，若在 B 站失效将无法自动抢救。</p>
      )}
      {changeHint && <p className="text-sm text-muted">{changeHint}</p>}
    </fieldset>
  );
}

/** 默认展示本地收藏夹，远端刷新需显式触发；配置更新可能附带后台任务。 */
export default function FoldersPage() {
  const { data, setData, error, loading, reload } = useResource((signal) => listFolders(false, signal));
  const settings = useResource(getSettings);
  const globalSince =
    typeof settings.data?.effective.favorite_since === 'string' ? settings.data.effective.favorite_since || null : null;

  const action = useAction();
  const addAction = useAction();
  const scopeAction = useAction();
  const [mediaId, setMediaId] = useState('');
  const [monitorNew, setMonitorNew] = useState(false);
  const [addScope, setAddScope] = useState<SinceDraft>(() => initialSinceDraft(null, null, 'enable'));
  const [adding, setAdding] = useState(false);
  const [scopeTarget, setScopeTarget] = useState<{ folder: AdminFolder; purpose: 'enable' | 'edit' } | null>(null);
  const [scopeDraft, setScopeDraft] = useState<SinceDraft>(() => initialSinceDraft(null, null, 'enable'));
  const [fullSync, setFullSync] = useState<AdminFolder | null>(null);

  const refreshRemote = () =>
    action.run(async () => {
      setData(await listFolders(true));
      return '已从 B 站刷新收藏夹列表';
    });

  const applyPatch = async (folder: AdminFolder, patch: FolderPatch) => {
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
  };

  const update = (folder: AdminFolder, patch: FolderPatch) => action.run(() => applyPatch(folder, patch));

  const sync = (folder: AdminFolder, full: boolean) =>
    action.run(async () => {
      const job = await syncFolder(folder.media_id, full);
      return `「${folderName(folder)}」已加入${full ? '全量' : ''}同步任务 #${job.id}`;
    });

  const openScope = (folder: AdminFolder, purpose: 'enable' | 'edit') => {
    scopeAction.setFailure(null);
    setScopeDraft(initialSinceDraft(folder, globalSince, purpose));
    setScopeTarget({ folder, purpose });
  };

  const submitScope = async () => {
    if (!scopeTarget) return;
    const resolved = resolveSince(scopeDraft);
    const ok = await scopeAction.run(async () => {
      if (!resolved.ok) throw new Error(resolved.error);
      const patch: FolderPatch =
        scopeTarget.purpose === 'enable' ? { monitored: true, since: resolved.value } : { since: resolved.value };
      return applyPatch(scopeTarget.folder, patch);
    });
    if (ok) setScopeTarget(null);
  };

  const add = () =>
    addAction.run(async () => {
      const id = mediaId.trim();
      if (!/^[1-9]\d*$/.test(id)) throw new Error('media_id 应为正整数');

      let since: string | undefined;
      if (monitorNew) {
        const resolved = resolveSince(addScope);
        if (!resolved.ok) throw new Error(resolved.error);
        since = resolved.value ?? undefined;
      }

      const result = await addFolder(Number(id), monitorNew, since);
      setMediaId('');
      await reload();
      setAdding(false);
      return `已添加「${folderName(result)}」${result.job ? `，已加入同步任务 #${result.job.id}` : ''}`;
    });

  const scopeChangeHint =
    scopeTarget && scopeTarget.purpose === 'edit' && scopeTarget.folder.monitored
      ? describeScopeChange(scopeTarget.folder.effective_since, effectiveSinceForDraft(scopeDraft, globalSince))
      : null;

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
            setAddScope(initialSinceDraft(null, globalSince, 'enable'));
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
      <ActionResult message={scopeAction.message} />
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
              onChange={(event) => {
                const checked = event.currentTarget.checked;
                setMonitorNew(checked);
                if (checked) setAddScope(initialSinceDraft(null, globalSince, 'enable'));
              }}
            />
            开启同步
          </label>
          {monitorNew && <ScopeFields draft={addScope} globalSince={globalSince} onChange={setAddScope} />}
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
      <Dialog
        open={scopeTarget !== null}
        title={scopeTarget?.purpose === 'enable' ? '开启同步 — 选择归档范围' : '调整归档范围'}
        busy={scopeAction.busy}
        onClose={() => setScopeTarget(null)}
      >
        <form
          className={formClass}
          aria-label={scopeTarget?.purpose === 'enable' ? '开启同步' : '调整归档范围'}
          onSubmit={(event) => {
            event.preventDefault();
            void submitScope();
          }}
        >
          {scopeTarget && <p className="text-sm text-muted">收藏夹：「{folderName(scopeTarget.folder)}」</p>}
          <ScopeFields
            draft={scopeDraft}
            globalSince={globalSince}
            onChange={setScopeDraft}
            changeHint={scopeChangeHint}
          />
          <div className="dialog-actions">
            <Button disabled={scopeAction.busy} onClick={() => setScopeTarget(null)}>
              取消
            </Button>
            <Button type="submit" variant="primary" disabled={scopeAction.busy}>
              {scopeTarget?.purpose === 'enable' ? '开启同步' : '保存'}
            </Button>
          </div>
          <ActionResult failure={scopeAction.failure} />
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
                  <dt>已纳入归档</dt>
                  <dd>{folder.archived_items}</dd>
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
              <p className="folder-sync">
                <span>归档范围：{formatFolderScope(folder)}</span>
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
                    onChange={(event) => {
                      if (event.currentTarget.checked) openScope(folder, 'enable');
                      else void update(folder, { monitored: false });
                    }}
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
                <Button disabled={action.busy} onClick={() => openScope(folder, 'edit')}>
                  调整范围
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
