import { useState } from 'react';
import { Link } from 'react-router';
import {
  addSubscription,
  deleteSubscription,
  listSubscriptions,
  patchSubscription,
  syncSubscription,
  type AdminSubscription,
  type SubscriptionPatch,
} from '@/api/admin';
import { useResource } from '@/shared/hooks/useResource';
import { useAction } from '@/shared/hooks/useAction';
import { formatDateTime, localToIso } from '@/shared/lib/format';
import ActionResult from '@/shared/ui/ActionResult';
import StatusMessage from '@/shared/ui/StatusMessage';
import { Badge, Button, Input, fieldClass, checkClass } from '@/shared/ui/primitives';
import Dialog, { ConfirmDialog } from '@/shared/ui/Dialog';
import Icon from '@/shared/ui/Icon';
import QualitySelect from '../components/QualitySelect';
import { AdminHeader, AdminPage, formClass } from '../components/structure';
import { KIND_LABELS, toLocalInput } from '../model/subscriptions';

const requireTime = (value: string): string => {
  const iso = localToIso(value);
  if (!iso) throw new Error('请填写起始时间');
  return iso;
};

/** 订阅 UP 主、合集或系列；只归档发布时间不早于起始时间的视频。 */
export default function SubscriptionsPage() {
  const { data, setData, error, loading, reload } = useResource((signal) => listSubscriptions(signal));
  const action = useAction();
  const dialogAction = useAction();
  const [adding, setAdding] = useState(false);
  const [input, setInput] = useState('');
  const [since, setSince] = useState('');
  const [monitorNew, setMonitorNew] = useState(true);
  const [moving, setMoving] = useState<AdminSubscription | null>(null);
  const [removing, setRemoving] = useState<AdminSubscription | null>(null);

  const replace = (updated: AdminSubscription) =>
    setData((current) =>
      current
        ? {
            ...current,
            subscriptions: current.subscriptions.map((item) => (item.id === updated.id ? updated : item)),
          }
        : current,
    );

  const apply = async (subscription: AdminSubscription, patch: SubscriptionPatch) => {
    const { job, full_comment_jobs: fullJobs, ...updated } = await patchSubscription(subscription.id, patch);
    replace(updated);

    const suffix = job ? `，已加入同步任务 #${job.id}` : '';
    const full = fullJobs === undefined ? '' : `，新排入 ${fullJobs} 个全量评论任务（P4）`;
    return `已更新「${updated.title}」${suffix}${full}`;
  };

  const update = (subscription: AdminSubscription, patch: SubscriptionPatch) =>
    action.run(() => apply(subscription, patch));

  const sync = (subscription: AdminSubscription) =>
    action.run(async () => {
      const job = await syncSubscription(subscription.id);
      return `「${subscription.title}」已加入同步任务 #${job.id}`;
    });

  const add = () =>
    dialogAction.run(async () => {
      if (!input.trim()) throw new Error('请填写 UID 或链接');

      const result = await addSubscription({
        input: input.trim(),
        since: requireTime(since),
        monitored: monitorNew,
      });
      setInput('');
      await reload();
      setAdding(false);
      return `已订阅「${result.title}」${result.job ? `，已加入同步任务 #${result.job.id}` : ''}`;
    });

  const move = async () => {
    const target = moving;
    if (!target) return;
    const ok = await dialogAction.run(() => apply(target, { since: requireTime(since) }));
    if (ok) setMoving(null);
  };

  const remove = async () => {
    const target = removing;
    if (!target) return;
    const ok = await action.run(async () => {
      await deleteSubscription(target.id);
      await reload();
      return `已删除订阅「${target.title}」`;
    });
    if (ok) setRemoving(null);
  };

  return (
    <AdminPage>
      <AdminHeader>
        <h1>
          <Icon name="bell" />
          订阅
        </h1>
        <Button
          variant="primary"
          onClick={() => {
            dialogAction.setFailure(null);
            setSince(toLocalInput(new Date()));
            setMonitorNew(true);
            setAdding(true);
          }}
        >
          <Icon name="plus" />
          添加订阅
        </Button>
      </AdminHeader>
      <StatusMessage loading={loading && !data} error={error} />
      {data && !data.logged_in && (
        <p className="notice text-warn">尚未登录 B 站账号：投稿列表接口容易触发风控，建议先在「账号」页登录。</p>
      )}
      <ActionResult {...action} />
      <ActionResult message={dialogAction.message} />
      <Dialog open={adding} title="添加订阅" busy={dialogAction.busy} onClose={() => setAdding(false)}>
        <form
          className={formClass}
          aria-label="添加订阅"
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <label className={fieldClass}>
            <span>UID 或链接</span>
            <Input
              autoFocus
              value={input}
              onChange={(event) => setInput(event.currentTarget.value)}
              name="input"
              placeholder="UP 主空间、合集或系列链接"
            />
          </label>
          <label className={fieldClass}>
            <span>起始时间（只保存此后发布的视频）</span>
            <Input type="datetime-local" value={since} onChange={(event) => setSince(event.currentTarget.value)} />
          </label>
          <label className={checkClass}>
            <input
              type="checkbox"
              checked={monitorNew}
              onChange={(event) => setMonitorNew(event.currentTarget.checked)}
            />
            开启监控
          </label>
          <div className="dialog-actions">
            <Button disabled={dialogAction.busy} onClick={() => setAdding(false)}>
              取消
            </Button>
            <Button type="submit" variant="primary" disabled={dialogAction.busy}>
              添加
            </Button>
          </div>
          <ActionResult failure={dialogAction.failure} />
        </form>
      </Dialog>
      <Dialog open={moving !== null} title="修改起始时间" busy={dialogAction.busy} onClose={() => setMoving(null)}>
        <form
          className={formClass}
          aria-label="修改起始时间"
          onSubmit={(event) => {
            event.preventDefault();
            void move();
          }}
        >
          <label className={fieldClass}>
            <span>起始时间</span>
            <Input type="datetime-local" value={since} onChange={(event) => setSince(event.currentTarget.value)} />
          </label>
          <p className="text-muted">提前时间会补充归档更早的视频；推后时间不会删除已归档的视频。</p>
          <div className="dialog-actions">
            <Button disabled={dialogAction.busy} onClick={() => setMoving(null)}>
              取消
            </Button>
            <Button type="submit" variant="primary" disabled={dialogAction.busy}>
              保存
            </Button>
          </div>
          <ActionResult failure={dialogAction.failure} />
        </form>
      </Dialog>
      {data && !data.subscriptions.length && <p className="text-muted">还没有订阅。</p>}
      {!!data?.subscriptions.length && (
        <div className="folder-grid" role="list" aria-label="订阅列表">
          {data.subscriptions.map((subscription) => (
            <article className="folder-card" role="listitem" key={subscription.id}>
              <header className="folder-heading">
                <div className="folder-symbol">
                  <Icon name="bell" />
                </div>
                <div className="min-w-0 flex-1">
                  <h2>
                    <Link to={`/?subscription=${subscription.id}`}>{subscription.title}</Link>
                  </h2>
                  <span className="text-sm text-muted">
                    {KIND_LABELS[subscription.kind]} · UID {subscription.mid}
                  </span>
                </div>
                <Badge tone={subscription.monitored ? 'ok' : 'default'}>
                  {subscription.monitored ? '监控中' : '已暂停'}
                </Badge>
              </header>
              <dl className="folder-counts">
                <div>
                  <dt>已收录</dt>
                  <dd>{subscription.items}</dd>
                </div>
                <div>
                  <dt>远端总数</dt>
                  <dd>{subscription.item_count ?? '—'}</dd>
                </div>
              </dl>
              <p className="folder-sync">
                <Icon name="clock" />
                <span>
                  起始时间：{formatDateTime(subscription.since)}
                  <br />
                  上次同步：{formatDateTime(subscription.last_synced_at)}
                </span>
              </p>
              <div className="folder-options">
                <label className="folder-toggle">
                  <span>开启监控</span>
                  <input
                    className="switch"
                    type="checkbox"
                    checked={subscription.monitored}
                    aria-label={`监控 ${subscription.title}`}
                    disabled={action.busy}
                    onChange={(event) => update(subscription, { monitored: event.currentTarget.checked })}
                  />
                </label>
                <label className={fieldClass}>
                  <span>清晰度策略</span>
                  <QualitySelect
                    value={subscription.quality_policy ?? ''}
                    label={`清晰度策略 ${subscription.title}`}
                    inheritLabel="跟随全局设置"
                    disabled={action.busy}
                    onChange={(value) => {
                      void update(subscription, { quality_policy: value || null });
                    }}
                  />
                </label>
                <label className="folder-toggle">
                  <span>全量评论</span>
                  <input
                    className="switch"
                    type="checkbox"
                    checked={subscription.full_comment_mode}
                    aria-label={`全量评论 ${subscription.title}`}
                    disabled={action.busy}
                    onChange={(event) => update(subscription, { full_comment_mode: event.currentTarget.checked })}
                  />
                </label>
              </div>
              <footer className="folder-actions">
                <Button
                  variant="primary"
                  disabled={action.busy || !subscription.monitored}
                  title={subscription.monitored ? undefined : '请先开启监控'}
                  onClick={() => sync(subscription)}
                >
                  <Icon name="refresh" />
                  立即同步
                </Button>
                <Button
                  disabled={action.busy}
                  onClick={() => {
                    dialogAction.setFailure(null);
                    setSince(toLocalInput(subscription.since));
                    setMoving(subscription);
                  }}
                >
                  起始时间
                </Button>
                <Button
                  variant="danger"
                  disabled={action.busy}
                  onClick={() => {
                    action.setFailure(null);
                    setRemoving(subscription);
                  }}
                >
                  删除…
                </Button>
              </footer>
            </article>
          ))}
        </div>
      )}
      <ConfirmDialog
        open={removing !== null}
        title="删除订阅"
        confirmLabel="确认删除"
        danger
        busy={action.busy}
        error={action.failure}
        onClose={() => setRemoving(null)}
        onConfirm={() => void remove()}
      >
        将停止监控「{removing?.title}」。已归档的视频会保留。
      </ConfirmDialog>
    </AdminPage>
  );
}
