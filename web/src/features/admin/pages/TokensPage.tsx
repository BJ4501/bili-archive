import { useState } from 'react';
import { createToken, listTokens, revokeToken, type ApiToken, type CreatedToken } from '@/api/admin';
import { useAction } from '@/shared/hooks/useAction';
import { useResource } from '@/shared/hooks/useResource';
import { formatDateTime } from '@/shared/lib/format';
import ActionResult from '@/shared/ui/ActionResult';
import StatusMessage from '@/shared/ui/StatusMessage';
import { ConfirmDialog } from '@/shared/ui/Dialog';
import Icon from '@/shared/ui/Icon';
import { Button, DataTable, Input, fieldClass, checkClass, panelClass } from '@/shared/ui/primitives';
import { AdminHeader, AdminPage, formClass, cellTitleClass, nowrapClass } from '../components/structure';

const TOKEN_SCOPES = [
  { value: 'us:read', label: '只读（油猴脚本读取归档）' },
  { value: 'us:enqueue', label: '加入下载队列' },
] as const;

/** 创建和撤销脚本 Token；明文仅留在本页状态中，不写入浏览器存储。 */
export default function TokensPage() {
  const { data, error, loading, reload } = useResource(listTokens);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(['us:read']);
  const [created, setCreated] = useState<CreatedToken | null>(null);
  const [revoking, setRevoking] = useState<ApiToken | null>(null);
  const createAction = useAction();
  const listAction = useAction();

  const create = () =>
    createAction.run(async () => {
      setCreated(null);
      if (!name.trim()) throw new Error('请填写名称');
      if (!scopes.length) throw new Error('至少选择一个权限');

      setCreated(await createToken(name.trim(), scopes));
      setName('');
      await reload();
    });

  function revoke(token: ApiToken): void {
    void listAction.run(async () => {
      await revokeToken(token.id);
      setCreated((current) => (current?.id === token.id ? null : current));
      await reload();
      setRevoking(null);
      return `已撤销「${token.name}」`;
    });
  }

  return (
    <AdminPage>
      <AdminHeader>
        <h1>
          <Icon name="key" />
          脚本 Token
        </h1>
      </AdminHeader>
      <form
        className={`token-form ${panelClass} ${formClass}`}
        aria-label="创建 Token"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <h2>创建 Token</h2>
        <label className={fieldClass}>
          <span>名称</span>
          <Input
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
            name="name"
            maxLength={128}
            placeholder="如：台式机油猴"
          />
        </label>
        <fieldset className="plain-fieldset flex flex-col gap-1 border-0 p-0">
          <legend className="mb-1 text-sm text-muted">权限</legend>
          {TOKEN_SCOPES.map((scope) => (
            <label key={scope.value} className={checkClass}>
              <input
                type="checkbox"
                value={scope.value}
                checked={scopes.includes(scope.value)}
                onChange={(event) =>
                  setScopes(
                    event.currentTarget.checked
                      ? [...scopes, scope.value]
                      : scopes.filter((value) => value !== scope.value),
                  )
                }
              />
              {scope.value} — {scope.label}
            </label>
          ))}
        </fieldset>
        <div>
          <Button type="submit" variant="primary" disabled={createAction.busy}>
            创建
          </Button>
        </div>
        <ActionResult failure={createAction.failure} />
        {created && (
          <div
            className="token-once rounded-button border border-transparent border-l-[3px] border-l-ok bg-ok-soft px-4 py-3"
            role="status"
          >
            <p className="mb-2">Token「{created.name}」已创建，明文只显示这一次，请立即复制：</p>
            <Input
              value={created.token}
              readOnly
              aria-label="新 Token"
              onFocus={(event) => event.currentTarget.select()}
              className="w-full font-mono"
            />
          </div>
        )}
      </form>
      <StatusMessage loading={loading && !data} error={error} />
      <ActionResult {...listAction} />
      {data &&
        (data.items.length ? (
          <DataTable aria-label="Token 列表">
            <thead>
              <tr>
                <th>名称</th>
                <th>权限</th>
                <th>创建时间</th>
                <th>状态</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.items.map((token) => (
                <tr key={token.id} data-token-id={token.id}>
                  <th scope="row" className={cellTitleClass}>
                    {token.name}
                  </th>
                  <td>{token.scopes.join(', ')}</td>
                  <td className={nowrapClass}>{formatDateTime(token.created_at)}</td>
                  <td className={nowrapClass}>
                    {token.active ? '有效' : `已撤销（${formatDateTime(token.revoked_at)}）`}
                  </td>
                  <td>
                    {token.active && (
                      <Button
                        variant="danger"
                        disabled={listAction.busy}
                        onClick={() => {
                          listAction.setFailure(null);
                          setRevoking(token);
                        }}
                      >
                        撤销
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        ) : (
          <p className="text-muted">还没有 Token。</p>
        ))}
      <ConfirmDialog
        open={revoking !== null}
        title="撤销 Token"
        confirmLabel="确认撤销"
        danger
        busy={listAction.busy}
        error={listAction.failure}
        onClose={() => setRevoking(null)}
        onConfirm={() => {
          if (revoking) revoke(revoking);
        }}
      >
        撤销「{revoking?.name}」后，使用它的脚本和签名链接将立即失效。
      </ConfirmDialog>
    </AdminPage>
  );
}
