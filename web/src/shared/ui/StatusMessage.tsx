import { Button, emptyClass } from './primitives';

export default function StatusMessage({
  loading,
  error,
  boxed = false,
  onRetry,
  stale,
  skeleton,
}: {
  loading?: boolean;
  error?: string | null;
  boxed?: boolean;
  onRetry?: () => void;
  stale?: boolean;
  skeleton?: 'cards' | 'list' | 'metrics';
}) {
  if (!error && !loading) return null;
  if (error && onRetry)
    return (
      <div className="ui-load-error">
        <span role="alert">
          {stale ? '刷新失败，仍显示上次加载的数据。' : ''}
          {error}
        </span>
        <Button onClick={onRetry}>重试</Button>
      </div>
    );
  if (!error && skeleton)
    return (
      <div className="ui-skeleton" data-view={skeleton} role="status" aria-busy="true" aria-label="加载中">
        {Array.from({ length: skeleton === 'metrics' ? 3 : 6 }, (_, i) => (
          <span key={i} aria-hidden="true" />
        ))}
      </div>
    );
  const style = boxed
    ? `${emptyClass} ${error ? 'border-solid! border-danger! bg-danger-soft! text-danger!' : ''}`
    : `notice my-[7px] ${error ? 'error text-danger' : 'text-muted'}`;
  return (
    <p className={style} role={error ? 'alert' : 'status'} aria-busy={Boolean(loading && !error)}>
      {error || '加载中…'}
    </p>
  );
}
