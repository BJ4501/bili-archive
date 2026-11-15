import { Button } from './primitives';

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
  if (pages <= 1) return null;

  return (
    <nav className="pager my-[21px] flex items-center justify-center gap-[14px]" aria-label="分页">
      <Button disabled={page <= 1} onClick={() => onGo(page - 1)}>
        上一页
      </Button>
      <span className="text-muted">
        第 {page} / {pages} 页
      </span>
      <Button disabled={page >= pages} onClick={() => onGo(page + 1)}>
        下一页
      </Button>
    </nav>
  );
}
