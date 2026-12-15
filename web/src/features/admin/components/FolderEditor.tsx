import { useDraftGuard } from '@/shared/ui/DraftGuard';
import { useState } from 'react';
import { type AdminFolder, type FolderPatch } from '@/api/admin';
import { toLocalInput } from '@/shared/lib/format';
import ActionResult from '@/shared/ui/ActionResult';
import Dialog from '@/shared/ui/Dialog';
import { Button, Input, fieldClass } from '@/shared/ui/primitives';
import PolicySelect from './PolicySelect';
import {
  describeScopeChange,
  effectiveSinceForDraft,
  folderName,
  formatGlobalSince,
  initialSinceDraft,
  parseFolderId,
  resolveSince,
  scopeChanged,
  type SinceDraft,
} from '../model/folders';

type Common = {
  globalSince: string | null;
  busy: boolean;
  failure: string | null;
  onClose: () => void;
};
type EditorProps = Common &
  (
    | { kind: 'add'; folders: AdminFolder[]; onAdd: (id: number, monitored: boolean, since?: string) => void }
    | {
        kind: 'edit' | 'enable' | 'disable';
        folder: AdminFolder;
        qualityLabel: string;
        onSave: (patch: FolderPatch) => void;
      }
  );

function ScopeFields({
  draft,
  globalSince,
  change,
  hint,
}: {
  draft: SinceDraft;
  globalSince: string | null;
  change: (scope: SinceDraft) => void;
  hint: string | null;
}) {
  const choices = [
    ['inherit', '跟随全局设置', '当前' + formatGlobalSince(globalSince) + '，随全局设置更新。'],
    ['custom', '指定起始时间', '仅归档此后收藏的视频。'],
    ['unbounded', '全部历史收藏', '始终不限制时间，可能排入大量任务。'],
  ] as const;
  function shortcut(days: number) {
    const date = new Date();
    date.setDate(date.getDate() - days);
    change({ mode: 'custom', custom: toLocalInput(date) });
  }
  return (
    <fieldset className="fm-scope">
      <legend>归档范围</legend>
      {choices.map(([mode, title, description]) => (
        <div key={mode}>
          <label>
            <input
              type="radio"
              name="scope"
              checked={draft.mode === mode}
              onChange={() => change({ ...draft, mode })}
            />
            <span>
              {title}
              <small>{description}</small>
            </span>
          </label>
          {mode === 'custom' && draft.mode === 'custom' && (
            <div className="fm-date">
              <Input
                type="datetime-local"
                aria-label="起始时间"
                value={draft.custom}
                onChange={(e) => change({ ...draft, custom: e.target.value })}
              />
              <div>
                {[7, 30, 90, 365].map((n) => (
                  <button key={n} type="button" onClick={() => shortcut(n)}>
                    {n === 365 ? '近一年' : '近 ' + n + ' 天'}
                  </button>
                ))}
              </div>
              {!draft.custom && <p role="alert">请选择起始时间</p>}
            </div>
          )}
        </div>
      ))}
      {effectiveSinceForDraft(draft, globalSince) && (
        <p className="fm-warning">起点前收藏的视频不会自动建档，失效时可能无法抢救。</p>
      )}
      {hint && <p className="fm-warning">{hint}</p>}
    </fieldset>
  );
}

export default function FolderEditor(props: EditorProps) {
  const { globalSince, busy, onClose, kind } = props;
  const folder = props.kind === 'add' ? null : props.folder;
  const [input, setInput] = useState('');
  const id = parseFolderId(input);
  const duplicate = props.kind === 'add' && props.folders.some((item) => item.media_id === id);
  const [monitor, setMonitor] = useState(kind === 'enable' || (kind === 'edit' && !!folder?.monitored));
  const [quality, setQuality] = useState(folder?.quality_policy ?? '');
  const [comments, setComments] = useState(folder?.full_comment_mode ?? false);
  const [original] = useState(() => initialSinceDraft(folder, globalSince, 'edit'));
  const [scope, setScope] = useState(() =>
    kind === 'enable' || kind === 'add' ? initialSinceDraft(folder, globalSince, 'enable') : original,
  );
  const [initial] = useState({ scope, monitor });
  const guard = useDraftGuard(
    !!input.trim() ||
      monitor !== initial.monitor ||
      quality !== (folder?.quality_policy ?? '') ||
      comments !== (folder?.full_comment_mode ?? false) ||
      ((!!folder || monitor) && scopeChanged(initial.scope, scope)),
  );
  const close = () => guard(onClose);
  const [scopeTouched, setScopeTouched] = useState(false);
  const resolved = resolveSince(scope);
  const patch: FolderPatch = {};
  if (folder) {
    if (monitor !== folder.monitored) patch.monitored = monitor;
    if (quality !== (folder.quality_policy ?? '')) patch.quality_policy = quality || null;
    if (comments !== folder.full_comment_mode) patch.full_comment_mode = comments;
    // 未编辑的时间保留服务端秒精度，避免调整画质时触发补录。
    if (scopeChanged(original, scope) && resolved.ok) patch.since = resolved.value;
  }
  const showScope = kind !== 'add' || monitor;
  const valid = (!showScope || resolved.ok) && (kind === 'add' ? !!id && !duplicate : !!Object.keys(patch).length);
  function toggle(enabled: boolean) {
    setMonitor(enabled);
    if (!scopeTouched && !folder?.monitored)
      setScope(enabled ? initialSinceDraft(folder, globalSince, 'enable') : original);
  }
  const hint =
    folder?.monitored && monitor && resolved.ok && scopeChanged(original, scope)
      ? describeScopeChange(folder.effective_since, effectiveSinceForDraft(scope, globalSince))
      : null;
  function submit() {
    if (!valid || busy) return;
    if (props.kind === 'add') {
      if (id) props.onAdd(id, monitor, monitor && resolved.ok ? (resolved.value ?? undefined) : undefined);
    } else props.onSave(patch);
  }
  return (
    <Dialog open title={kind === 'add' ? '添加收藏夹' : '收藏夹配置'} drawer={!!folder} busy={busy} onClose={close}>
      <form
        aria-label={kind === 'add' ? '添加收藏夹' : '收藏夹配置'}
        className={'fm-editor ' + (folder ? 'fm-drawer' : 'fm-add')}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <fieldset className="fm-body" disabled={busy}>
          {folder ? (
            <div className="fm-target">
              <strong>{folderName(folder)}</strong>
              <span>#{folder.media_id}</span>
            </div>
          ) : (
            <label className={fieldClass}>
              <span>收藏夹 ID 或链接</span>
              <Input
                placeholder="粘贴 B 站收藏夹链接或输入数字 ID"
                autoComplete="off"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                aria-invalid={!!input.trim() && (!id || duplicate)}
                aria-describedby="folder-input-hint"
              />
              <small id="folder-input-hint" role={input.trim() && (!id || duplicate) ? 'alert' : undefined}>
                {duplicate
                  ? '该收藏夹已在列表中'
                  : !input.trim()
                    ? '可从 B 站收藏夹页面的地址栏复制链接。'
                    : !id
                      ? '请输入正整数 ID 或包含收藏夹编号的 B 站链接。'
                      : '已识别收藏夹 #' + id}
              </small>
            </label>
          )}
          <label className="fm-toggle">
            <span>
              {folder ? '开启同步' : '添加后开启同步'}
              <small>
                {monitor && !folder?.monitored
                  ? '保存后将加入全量同步任务。'
                  : !monitor && folder?.monitored
                    ? '关闭后保留已归档内容。'
                    : '自动检查收藏夹更新并归档新视频。'}
              </small>
            </span>
            <input type="checkbox" className="switch" checked={monitor} onChange={(e) => toggle(e.target.checked)} />
          </label>
          {showScope && (
            <ScopeFields
              draft={scope}
              globalSince={globalSince}
              change={(next) => {
                setScopeTouched(true);
                setScope(next);
              }}
              hint={hint}
            />
          )}
          {props.kind !== 'add' && (
            <>
              <label className={fieldClass}>
                <span>清晰度策略</span>
                <PolicySelect
                  aria-label="清晰度策略"
                  value={quality}
                  inheritLabel={props.qualityLabel}
                  onChange={(e) => setQuality(e.target.value)}
                />
              </label>
              <label className="fm-toggle">
                <span>
                  全量评论<small>补抓完整评论，会增加任务量和存储占用。</small>
                </span>
                <input
                  className="switch"
                  type="checkbox"
                  checked={comments}
                  onChange={(e) => setComments(e.target.checked)}
                />
              </label>
            </>
          )}
        </fieldset>
        <div className="fm-foot">
          <ActionResult failure={props.failure} />
          <div className="dialog-actions">
            <Button disabled={busy} onClick={close}>
              取消
            </Button>
            <Button type="submit" variant="primary" disabled={!valid || busy}>
              {busy ? '提交中…' : kind === 'add' ? '添加' : '保存修改'}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
