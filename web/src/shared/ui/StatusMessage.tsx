import { emptyClass } from './primitives';

export default function StatusMessage({
  loading,
  error,
  boxed = false,
}: {
  loading?: boolean;
  error?: string | null;
  boxed?: boolean;
}) {
  if (!error && !loading) return null;

  const style = boxed
    ? `${emptyClass} ${error ? 'border-solid! border-danger! bg-danger-soft! text-danger!' : ''}`
    : `notice my-[7px] ${error ? 'error text-danger' : 'text-muted'}`;

  return (
    <p className={style} role={error ? 'alert' : 'status'} aria-busy={Boolean(loading && !error)}>
      {error || '加载中…'}
    </p>
  );
}
