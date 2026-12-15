import { useState } from 'react';
import { Link } from 'react-router';
import {
  addSubscription,
  deleteSubscription,
  listSubscriptions,
  patchSubscription,
  syncSubscription,
  type AdminSubscription,
  type QueuedJob,
  type SubscriptionPatch,
  type NewSubscription,
} from '@/api/admin';
import { useResource } from '@/shared/hooks/useResource';
import { useAction } from '@/shared/hooks/useAction';
import { formatDateTime } from '@/shared/lib/format';
import ActionResult from '@/shared/ui/ActionResult';
import StatusMessage from '@/shared/ui/StatusMessage';
import { Badge, Button, Input } from '@/shared/ui/primitives';
import { ConfirmDialog } from '@/shared/ui/Dialog';
import Icon from '@/shared/ui/Icon';
import ArrowSelect from '@/shared/ui/ArrowSelect';
import SubscriptionEditor from '../components/SubscriptionEditor';
import { AdminHeader, AdminPage } from '../components/structure';
import { KIND_LABELS } from '../model/subscriptions';
import { qualityPolicyLabel } from '../model/settings';
import './folders.css';
import './sources.css';

const statuses = ['全部', '监控中', '已暂停'];

export default function SubscriptionsPage() {
  const { data, setData, error, loading, reload } = useResource((signal) => listSubscriptions(signal));
  const action = useAction();
  const [target, setTarget] = useState<'add' | AdminSubscription | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [job, setJob] = useState<QueuedJob | null>(null);
  const [keyword, setKeyword] = useState('');
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('全部');
  const items = data?.subscriptions ?? [];
  const monitored = items.filter((s) => s.monitored).length;
  const query = keyword.trim().toLowerCase();
  const visible = items.filter(
    (s) =>
      (!kind || s.kind === kind) &&
      (status === '全部' || s.monitored === (status === '监控中')) &&
      (s.title.toLowerCase().includes(query) || String(s.mid).includes(query)),
  );
  function reset() {
    setKeyword('');
    setKind('');
    setStatus('全部');
  }
  function show(next: typeof target) {
    action.setFailure(null);
    setTarget(next);
    setDeleting(false);
  }
  function done(message: string, task?: QueuedJob) {
    show(null);
    setJob(task ?? null);
    return message + (task ? '，已加入同步任务' : '');
  }
  function add(body: NewSubscription) {
    void action.run(async () => {
      const result = await addSubscription(body);
      await reload();
      reset();
      return done('已订阅「' + result.title + '」', result.job);
    });
  }
  function save(item: AdminSubscription, patch: SubscriptionPatch) {
    void action.run(async () => {
      const { job: task, full_comment_jobs: count, ...updated } = await patchSubscription(item.id, patch);
      setData((prev) =>
        prev ? { ...prev, subscriptions: prev.subscriptions.map((s) => (s.id === updated.id ? updated : s)) } : prev,
      );
      return done(
        '已更新「' + updated.title + '」' + (count === undefined ? '' : '，新增 ' + count + ' 个全量评论任务'),
        task,
      );
    });
  }
  function remove(item: AdminSubscription) {
    void action.run(async () => {
      await deleteSubscription(item.id);
      await reload();
      if (items.length === 1) reset();
      return done('已删除订阅「' + item.title + '」');
    });
  }
  function sync(item: AdminSubscription) {
    void action.run(async () => done('「' + item.title + '」', await syncSubscription(item.id)));
  }
  const busy = action.busy || loading;
  const editor = {
    busy: action.busy,
    failure: deleting ? null : action.failure,
    clearFailure: () => action.setFailure(null),
    onClose: () => show(null),
  };
  return (
    <AdminPage className="fm-page sub-page">
      <AdminHeader>
        <h1>
          <Icon name="bell" />
          订阅
        </h1>
        <Button variant="primary" disabled={busy || !data} onClick={() => show('add')}>
          <Icon name="plus" />
          添加订阅
        </Button>
      </AdminHeader>
      <StatusMessage loading={loading && !data} error={error} />
      {data && !data.logged_in && (
        <div className="fm-warning sub-login">
          <Icon name="alert" />
          <span>尚未登录 B 站账号，部分订阅可能同步失败。</span>
          <Link to="/admin/account">
            去登录
            <Icon name="right" />
          </Link>
        </div>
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
      {!!items.length && (
        <div className="fm-tools">
          <div className="fm-tabs" role="group" aria-label="监控状态">
            {statuses.map((label, i) => (
              <button key={label} aria-pressed={status === label} onClick={() => setStatus(label)}>
                {label}
                <span>{[items.length, monitored, items.length - monitored][i]}</span>
              </button>
            ))}
          </div>
          <label className="fm-search">
            <Icon name="search" />
            <Input
              type="search"
              aria-label="搜索订阅"
              placeholder="搜索名称或 UID"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
            />
          </label>
          <ArrowSelect aria-label="订阅类型" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">全部类型</option>
            {Object.entries(KIND_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </ArrowSelect>
        </div>
      )}
      {data && !visible.length && (
        <div className="source-blank">
          <span className="fm-symbol">
            <Icon name={items.length ? 'search' : 'bell'} />
          </span>
          {items.length ? (
            <>
              <strong>没有匹配的订阅</strong>
              <Button onClick={reset}>清除筛选</Button>
            </>
          ) : (
            <>
              <strong>暂无订阅</strong>
              <p>添加 UP 主、合集或系列，自动归档新发布的视频。</p>
            </>
          )}
        </div>
      )}
      {!!visible.length && (
        <div role="list" aria-label="订阅列表" className="fm-list">
          {visible.map((item) => (
            <article key={item.id} role="listitem" className="fm-row">
              <div className="fm-name">
                <span className="fm-symbol">
                  <Icon name="bell" />
                </span>
                <div>
                  <h2>
                    <Link to={'/?subscription=' + item.id} title="查看订阅视频">
                      {item.title}
                    </Link>
                  </h2>
                  <span>
                    {KIND_LABELS[item.kind]} · UID {item.mid}
                  </span>
                </div>
              </div>
              <dl className="fm-counts">
                <div>
                  <dt>已收录</dt>
                  <dd>{item.items}</dd>
                </div>
                <div>
                  <dt>远端总数</dt>
                  <dd>{item.item_count ?? '—'}</dd>
                </div>
              </dl>
              <Badge className="sub-status" tone={item.monitored ? 'ok' : 'default'}>
                {item.monitored ? '监控中' : '已暂停'}
              </Badge>
              <div className="fm-meta">
                <span>
                  <Icon name="clock" />
                  {item.last_synced_at ? '上次同步 ' + formatDateTime(item.last_synced_at) : '尚未同步'}
                </span>
                <span>起始时间 · {formatDateTime(item.since)}</span>
                <span>画质 · {item.quality_policy ? qualityPolicyLabel(item.quality_policy) : '跟随全局'}</span>
                {item.full_comment_mode && <span>全量评论</span>}
              </div>
              <div className="fm-actions">
                {item.monitored ? (
                  <Button variant="primary" disabled={busy} onClick={() => sync(item)}>
                    <Icon name="refresh" />
                    立即同步
                  </Button>
                ) : (
                  <Link to={'/?subscription=' + item.id}>
                    查看视频
                    <Icon name="right" />
                  </Link>
                )}
                <Button disabled={busy} onClick={() => show(item)}>
                  <Icon name="settings" />
                  配置
                </Button>
              </div>
            </article>
          ))}
        </div>
      )}
      {target === 'add' ? (
        <SubscriptionEditor {...editor} kind="add" items={items} onAdd={add} />
      ) : (
        target && (
          <>
            <SubscriptionEditor
              {...editor}
              kind="edit"
              item={target}
              onSave={(patch) => save(target, patch)}
              onDelete={() => {
                action.setFailure(null);
                setDeleting(true);
              }}
            />
            <ConfirmDialog
              open={deleting}
              title="删除订阅"
              confirmLabel="确认删除"
              danger
              busy={action.busy}
              error={action.failure}
              onClose={() => {
                action.setFailure(null);
                setDeleting(false);
              }}
              onConfirm={() => remove(target)}
            >
              将停止监控并删除订阅「{target.title}」。已归档的视频会保留。
            </ConfirmDialog>
          </>
        )
      )}
    </AdminPage>
  );
}
