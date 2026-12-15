import { useDraftGuard } from '@/shared/ui/DraftGuard';
import { useState } from 'react';
import type { AdminSubscription, NewSubscription, SubscriptionPatch } from '@/api/admin';
import { localToIso, toLocalInput } from '@/shared/lib/format';
import Dialog from '@/shared/ui/Dialog';
import ActionResult from '@/shared/ui/ActionResult';
import { Button, Input, fieldClass } from '@/shared/ui/primitives';
import PolicySelect from './PolicySelect';
import { KIND_LABELS, subscriptionSource } from '../model/subscriptions';

type Props = {
  busy: boolean;
  failure: string | null;
  clearFailure: () => void;
  onClose: () => void;
} & (
  | { kind: 'add'; items: AdminSubscription[]; onAdd: (body: NewSubscription) => void }
  | { kind: 'edit'; item: AdminSubscription; onSave: (patch: SubscriptionPatch) => void; onDelete: () => void }
);

export default function SubscriptionEditor(props: Props) {
  const item = props.kind === 'edit' ? props.item : null;
  const [input, setInput] = useState('');
  const [monitor, setMonitor] = useState(item?.monitored ?? true);
  const [quality, setQuality] = useState(item?.quality_policy ?? '');
  const [comments, setComments] = useState(item?.full_comment_mode ?? false);
  const [since, setSince] = useState(() => toLocalInput(item?.since ?? new Date()));
  const iso = localToIso(since);
  const source = subscriptionSource(input);
  const duplicate =
    source &&
    props.kind === 'add' &&
    props.items.some(
      (s) => s.kind === source.kind && String(s.mid) === source.mid && String(s.remote_id) === source.remote,
    );
  const invalid = !!input.trim() && (!source || !!duplicate);
  const patch: SubscriptionPatch = {};
  if (item) {
    if (monitor !== item.monitored) patch.monitored = monitor;
    if (quality !== (item.quality_policy ?? '')) patch.quality_policy = quality || null;
    if (comments !== item.full_comment_mode) patch.full_comment_mode = comments;
    if (since !== toLocalInput(item.since) && iso) patch.since = iso;
  }
  const [initialSince] = useState(since);
  const guard = useDraftGuard(
    !!input.trim() || since !== initialSince || monitor !== (item?.monitored ?? true) || Object.keys(patch).length > 0,
  );
  const close = () => guard(props.onClose);
  const valid = !!iso && (item ? Object.keys(patch).length > 0 : !!source && !duplicate);
  const title = item ? '订阅配置' : '添加订阅';
  function shortcut(days: number) {
    const date = new Date();
    date.setDate(date.getDate() - days);
    setSince(toLocalInput(date));
    props.clearFailure();
  }
  return (
    <Dialog open title={title} drawer busy={props.busy} onClose={close}>
      <form
        className="fm-editor fm-drawer"
        aria-label={title}
        onChange={props.clearFailure}
        onSubmit={(e) => {
          e.preventDefault();
          if (!iso || !valid || props.busy) return;
          if (props.kind === 'add') props.onAdd({ input: input.trim(), since: iso, monitored: monitor });
          else props.onSave(patch);
        }}
      >
        <fieldset className="fm-body" disabled={props.busy}>
          {item ? (
            <div className="fm-target">
              <strong>{item.title}</strong>
              <span>UID {item.mid}</span>
            </div>
          ) : (
            <label className={fieldClass}>
              <span>UID 或链接</span>
              <Input
                aria-label="UID 或链接"
                autoComplete="off"
                placeholder="输入 UID 或粘贴 B 站空间链接"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                aria-invalid={invalid}
                aria-describedby="source-hint"
              />
              <small id="source-hint" role={invalid ? 'alert' : undefined}>
                {duplicate
                  ? '该订阅已存在'
                  : source
                    ? KIND_LABELS[source.kind] + ' · UID ' + source.mid
                    : invalid
                      ? '请填写数字 UID 或完整的 UP 主空间、合集、系列链接。'
                      : '支持 UP 主空间、合集和系列链接。'}
              </small>
            </label>
          )}
          <label className="fm-toggle">
            <span>
              开启监控<small>{monitor ? '定期检查更新，自动归档新视频。' : '暂停自动同步，保留已归档的视频。'}</small>
            </span>
            <input
              type="checkbox"
              className="switch"
              checked={monitor}
              onChange={(e) => setMonitor(e.target.checked)}
            />
          </label>
          <fieldset className="fm-scope">
            <legend>归档起始时间</legend>
            <div className="fm-date">
              <Input
                type="datetime-local"
                aria-label="归档起始时间"
                required
                value={since}
                onChange={(e) => setSince(e.target.value)}
              />
              <div>
                {[0, 30, 90].map((n) => (
                  <button key={n} type="button" onClick={() => shortcut(n)}>
                    {n ? '近 ' + n + ' 天' : '从现在开始'}
                  </button>
                ))}
              </div>
            </div>
            {!iso ? (
              <small role="alert">请选择起始时间</small>
            ) : (
              <small>仅归档从此时起发布的视频，可直接修改日期和时间。</small>
            )}
            {item && patch.since && (
              <p className="fm-warning">
                {Date.parse(patch.since) < Date.parse(item.since)
                  ? '下次同步将补充归档更早的视频。'
                  : '推后起始时间不会删除已归档的视频。'}
              </p>
            )}
          </fieldset>
          {props.kind === 'edit' && (
            <>
              <label className={fieldClass}>
                <span>清晰度策略</span>
                <PolicySelect
                  aria-label="清晰度策略"
                  value={quality}
                  inheritLabel="跟随全局设置"
                  onChange={(e) => setQuality(e.target.value)}
                />
              </label>
              <label className="fm-toggle">
                <span>
                  全量评论<small>补抓完整评论，会增加任务量和存储占用。</small>
                </span>
                <input
                  type="checkbox"
                  className="switch"
                  checked={comments}
                  onChange={(e) => setComments(e.target.checked)}
                />
              </label>
              <div className="sub-delete">
                <Button variant="danger" onClick={props.onDelete}>
                  删除订阅
                </Button>
                <small>已归档的视频会保留。</small>
              </div>
            </>
          )}
        </fieldset>
        <div className="fm-foot">
          <ActionResult failure={props.failure} />
          <div className="dialog-actions">
            <Button disabled={props.busy} onClick={close}>
              取消
            </Button>
            <Button type="submit" variant="primary" disabled={props.busy || !valid}>
              {props.busy ? '提交中…' : item ? '保存修改' : '添加订阅'}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
