import { Fragment, useEffect, useId, useState, type FormEvent } from 'react';
import { Button, Input } from './primitives';
import Icon from './Icon';

/** 受控分页导航；不重写当前页，只有一页时隐藏控件。 */
export default function Pager({
  page,
  pageSize,
  total,
  onGo,
}: {
  page: number;
  pageSize: number;
  total: number;
  onGo: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(pages, Math.max(1, page));
  const [draft, setDraft] = useState(String(current));
  const [error, setError] = useState('');
  const errorId = useId();
  useEffect(() => {
    setDraft(String(current));
    setError('');
  }, [current, pages]);
  if (pages <= 1) return null;

  const numbers =
    pages <= 7
      ? Array.from({ length: pages }, (_, index) => index + 1)
      : [...new Set([1, current - 1, current, current + 1, pages])].filter((value) => value >= 1 && value <= pages);

  function jump(event: FormEvent): void {
    event.preventDefault();
    const value = Number(draft.trim());
    if (!/^\d+$/.test(draft.trim()) || !Number.isSafeInteger(value) || value < 1 || value > pages) {
      setError(`请输入 1–${pages} 之间的整数页码`);
      return;
    }
    setError('');
    onGo(value);
  }

  return (
    <nav className="pager" aria-label="分页">
      <Button className="page-direction" aria-label="上一页" disabled={current <= 1} onClick={() => onGo(current - 1)}>
        <Icon name="left" />
        <span>上一页</span>
      </Button>
      {numbers.map((value, index) => (
        <Fragment key={value}>
          {index > 0 && value > numbers[index - 1]! + 1 && (
            <span className="text-muted" aria-hidden="true">
              …
            </span>
          )}
          <Button
            className="page-number"
            aria-label={`第 ${value} 页`}
            aria-current={current === value ? 'page' : undefined}
            onClick={() => onGo(value)}
          >
            {value}
          </Button>
        </Fragment>
      ))}
      <Button
        className="page-direction"
        aria-label="下一页"
        disabled={current >= pages}
        onClick={() => onGo(current + 1)}
      >
        <span>下一页</span>
        <Icon name="right" />
      </Button>
      <form className="pager-jump" onSubmit={jump} noValidate>
        <span>共 {pages} 页</span>
        <label htmlFor={`${errorId}-input`}>前往</label>
        <Input
          id={`${errorId}-input`}
          type="text"
          inputMode="numeric"
          aria-label="跳转页码"
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          value={draft}
          onChange={(event) => {
            setDraft(event.currentTarget.value);
            setError('');
          }}
        />
        <span>页</span>
        <Button type="submit">跳转</Button>
      </form>
      {error && (
        <p id={errorId} className="pager-error" role="alert">
          {error}
        </p>
      )}
    </nav>
  );
}
