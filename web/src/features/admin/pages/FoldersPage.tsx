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
  type QueuedJob,
} from '@/api/admin';
import { useResource } from '@/shared/hooks/useResource';
import { useAction } from '@/shared/hooks/useAction';
import { formatDateTime } from '@/shared/lib/format';
import StatusMessage from '@/shared/ui/StatusMessage';
import ActionResult from '@/shared/ui/ActionResult';
import ArrowSelect from '@/shared/ui/ArrowSelect';
import { Badge, Button, Input, emptyClass } from '@/shared/ui/primitives';
import { ConfirmDialog } from '@/shared/ui/Dialog';
import Icon from '@/shared/ui/Icon';
import FolderEditor from '../components/FolderEditor';
import { AdminHeader, AdminPage } from '../components/structure';
import { folderName, formatFolderScope } from '../model/folders';
import { qualityPolicyLabel } from '../model/settings';
import './folders.css';

type EditKind = 'enable' | 'disable' | 'edit';
type Target = { kind: EditKind | 'full'; folder: AdminFolder } | { kind: 'add' };
const filters = ['全部', '已开启', '未开启'] as const;
const sorts = ['最近同步', '名称顺序', '收藏数最多'] as const;

function FolderRow({
  folder,
  disabled,
  globalQuality,
  open,
  sync,
}: {
  folder: AdminFolder;
  disabled: boolean;
  globalQuality: string;
  open: (kind: EditKind | 'full') => void;
  sync: () => void;
}) {
  const name = folderName(folder);
  const path = '/?folder=' + folder.media_id;
  const quality = folder.quality_policy ? qualityPolicyLabel(folder.quality_policy) : globalQuality;
  return (
    <article role="listitem" className="fm-row" data-media-id={folder.media_id}>
      <div className="fm-name">
        <span className="fm-symbol">
          <Icon name="folder" />
        </span>
        <div>
          <h2>
            <Link to={path} title={'查看「' + name + '」的视频'}>
              {name}
            </Link>
          </h2>
          <span>#{folder.media_id}</span>
          {folder.listed === false && <Badge tone="warn">已不在 B 站列表</Badge>}
        </div>
      </div>
      <dl className="fm-counts">
        <div>
          <dt title="B 站列表最近报告的收藏数">B 站收藏</dt>
          <dd>{folder.media_count ?? '—'}</dd>
        </div>
        <div>
          <dt title="本地记录的当前收藏条目">本地条目</dt>
          <dd>{folder.items}</dd>
        </div>
        <div>
          <dt title="已建立归档记录，下载可能尚未完成">纳入归档</dt>
          <dd>{folder.archived_items}</dd>
        </div>
      </dl>
      <label className="fm-switch">
        <span>{folder.monitored ? '已开启同步' : '开启同步'}</span>
        <input
          className="switch"
          type="checkbox"
          aria-label={'同步 ' + name}
          checked={folder.monitored}
          disabled={disabled}
          onChange={() => open(folder.monitored ? 'disable' : 'enable')}
        />
      </label>
      <div className="fm-meta">
        <span>
          <Icon name="clock" />
          {folder.last_synced_at ? '上次同步 ' + formatDateTime(folder.last_synced_at) : '尚未同步'}
        </span>
        <span>范围 · {formatFolderScope(folder)}</span>
        <span>画质 · {quality}</span>
        {folder.full_comment_mode && <span>全量评论</span>}
      </div>
      <div className="fm-actions">
        {folder.monitored ? (
          <Button variant="primary" disabled={disabled} onClick={sync}>
            <Icon name="refresh" />
            立即同步
          </Button>
        ) : (
          <Link to={path}>
            查看视频
            <Icon name="right" />
          </Link>
        )}
        <Button disabled={disabled} onClick={() => open('edit')}>
          <Icon name="settings" />
          配置
        </Button>
        {folder.monitored && (
          <details
            className="fm-more"
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.currentTarget.open = false;
                e.currentTarget.querySelector('summary')?.focus();
              }
            }}
          >
            <summary aria-label={'更多操作 ' + name} title="更多操作">
              •••
            </summary>
            <div>
              <Link to={path}>查看视频</Link>
              <button
                disabled={disabled}
                onClick={(e) => {
                  const menu = e.currentTarget.closest('details');
                  if (menu) menu.open = false;
                  open('full');
                }}
              >
                全量同步
              </button>
            </div>
          </details>
        )}
      </div>
    </article>
  );
}

export default function FoldersPage() {
  const { data, setData, error, loading, reload } = useResource((signal) => listFolders(false, signal));
  const settings = useResource(getSettings);
  const effective = settings.data?.effective;
  const globalSince = typeof effective?.favorite_since === 'string' ? effective.favorite_since || null : null;
  const globalQuality =
    typeof effective?.quality_policy === 'string'
      ? '跟随全局（' + qualityPolicyLabel(effective.quality_policy) + '）'
      : '跟随全局设置';
  const action = useAction();
  const [target, setTarget] = useState<Target | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [job, setJob] = useState<QueuedJob | null>(null);
  const [keyword, setKeyword] = useState('');
  const [filter, setFilter] = useState<string>('全部');
  const [sort, setSort] = useState<string>(sorts[0]);
  const folders = data?.folders ?? [];
  const enabled = folders.filter((f) => f.monitored).length;
  const query = keyword.trim().toLowerCase();
  const visible = folders.filter(
    (f) =>
      (filter === '全部' || f.monitored === (filter === '已开启')) &&
      (folderName(f).toLowerCase().includes(query) || ('#' + f.media_id).includes(query)),
  );
  visible.sort((a, b) => {
    if (sort === '名称顺序') return folderName(a).localeCompare(folderName(b), 'zh-CN', { numeric: true });
    if (sort === '收藏数最多') return (b.media_count ?? -1) - (a.media_count ?? -1);
    return (
      (b.last_synced_at ? Date.parse(b.last_synced_at) : 0) - (a.last_synced_at ? Date.parse(a.last_synced_at) : 0)
    );
  });
  function resetFilters() {
    setKeyword('');
    setFilter('全部');
  }
  function show(next: Target | null) {
    action.setFailure(null);
    setTarget(next);
  }
  function done(message: string, task?: QueuedJob) {
    setJob(task ?? null);
    setTarget(null);
    return message;
  }
  function refresh() {
    void action.run(async () => {
      setRefreshing(true);
      try {
        const next = await listFolders(true);
        setData(next);
        return done(next.notices.length ? '已更新列表，请查看提示' : '已从 B 站刷新收藏夹列表');
      } finally {
        setRefreshing(false);
      }
    });
  }
  function save(folder: AdminFolder, patch: FolderPatch) {
    void action.run(async () => {
      const { job: task, full_comment_jobs: comments, ...updated } = await patchFolder(folder.media_id, patch);
      setData((prev) =>
        prev
          ? { ...prev, folders: prev.folders.map((item) => (item.media_id === updated.media_id ? updated : item)) }
          : prev,
      );
      return done(
        '已更新「' +
          folderName(updated) +
          '」' +
          (comments === undefined ? '' : '，新排入 ' + comments + ' 个全量评论任务（P4）') +
          (task ? '，已加入同步任务' : ''),
        task,
      );
    });
  }
  function add(id: number, monitor: boolean, since?: string) {
    void action.run(async () => {
      const result = await addFolder(id, monitor, since);
      await reload();
      resetFilters();
      return done('已添加「' + folderName(result) + '」' + (result.job ? '，已加入同步任务' : ''), result.job);
    });
  }
  function sync(folder: AdminFolder, full: boolean) {
    void action.run(async () => {
      const task = await syncFolder(folder.media_id, full);
      return done('「' + folderName(folder) + '」已加入' + (full ? '全量' : '') + '同步任务', task);
    });
  }
  const editor = { globalSince, busy: action.busy, failure: action.failure, onClose: () => show(null) };
  const busy = action.busy || loading;
  return (
    <AdminPage className="fm-page">
      <AdminHeader>
        <h1>
          <Icon name="folder" />
          收藏夹
        </h1>
        <Button disabled={busy} onClick={refresh}>
          <Icon name="refresh" />
          {refreshing ? '正在刷新…' : '从 B 站刷新列表'}
        </Button>
        <Button variant="primary" disabled={busy || !data || !effective} onClick={() => show({ kind: 'add' })}>
          <Icon name="plus" />
          添加收藏夹
        </Button>
      </AdminHeader>
      <StatusMessage loading={loading && !data} error={error} />
      {settings.error && (
        <div role="alert">
          全局设置读取失败，暂时无法编辑收藏夹。<Button onClick={() => void settings.reload()}>重试</Button>
        </div>
      )}
      {!!data?.notices.length && (
        <ul className="text-warn" aria-label="提示">
          {data.notices.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      {!target && <ActionResult failure={action.failure} />}
      {action.message && (
        <p className="fm-receipt" role="status">
          {action.message}
          {job && (
            <>
              {' '}
              <Link to={'/admin/jobs?q=%23' + job.id}>#{job.id}</Link>
            </>
          )}
        </p>
      )}
      {data && (
        <>
          <div className="fm-tools">
            <div className="fm-tabs" role="group" aria-label="同步状态">
              {filters.map((item, i) => (
                <button key={item} aria-pressed={filter === item} onClick={() => setFilter(item)}>
                  {item}
                  <span>{[folders.length, enabled, folders.length - enabled][i]}</span>
                </button>
              ))}
            </div>
            <label className="fm-search">
              <Icon name="search" />
              <Input
                aria-label="搜索收藏夹"
                type="search"
                placeholder="搜索名称或 ID"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
              />
            </label>
            <ArrowSelect value={sort} aria-label="收藏夹排序" onChange={(e) => setSort(e.target.value)}>
              {sorts.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </ArrowSelect>
          </div>
          {visible.length ? (
            <div role="list" aria-label="收藏夹列表" className="fm-list">
              {visible.map((folder) => (
                <FolderRow
                  key={folder.media_id}
                  folder={folder}
                  globalQuality={globalQuality}
                  disabled={busy || !effective}
                  open={(kind) => show({ kind, folder })}
                  sync={() => sync(folder, false)}
                />
              ))}
            </div>
          ) : (
            <div className={emptyClass}>
              {folders.length ? (
                <>
                  <p>没有匹配的收藏夹</p>
                  <Button variant="link" onClick={resetFilters}>
                    清除筛选
                  </Button>
                </>
              ) : (
                '还没有收藏夹，请从 B 站刷新列表或手动添加。'
              )}
            </div>
          )}
        </>
      )}
      {target?.kind === 'full' ? (
        <ConfirmDialog
          open
          title="全量同步"
          confirmLabel="开始同步"
          busy={busy}
          error={action.failure}
          onClose={() => show(null)}
          onConfirm={() => sync(target.folder, true)}
        >
          将重新检查「{folderName(target.folder)}」的全部收藏，可能产生较多请求和归档任务。
        </ConfirmDialog>
      ) : target?.kind === 'add' ? (
        <FolderEditor {...editor} kind="add" folders={folders} onAdd={add} />
      ) : (
        target && (
          <FolderEditor
            {...editor}
            kind={target.kind}
            folder={target.folder}
            qualityLabel={globalQuality}
            onSave={(patch) => save(target.folder, patch)}
          />
        )
      )}
    </AdminPage>
  );
}
