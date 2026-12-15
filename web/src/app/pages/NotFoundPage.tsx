import { Link, useNavigate } from 'react-router';
import EmptyState from '@/shared/ui/EmptyState';
import { Button } from '@/shared/ui/primitives';

export default function NotFoundPage() {
  const navigate = useNavigate();
  return (
    <section className="pt-[12vh]">
      <EmptyState icon="search">
        <h1>页面不存在</h1>
        <p>404 · 链接可能已失效，请检查地址或返回视频库。</p>
        <div className="mt-3 flex items-center gap-4">
          {window.history.state?.idx > 0 && <Button onClick={() => void navigate(-1)}>返回上一页</Button>}
          <Link className="text-accent-ink font-medium" to="/">
            返回视频库
          </Link>
        </div>
      </EmptyState>
    </section>
  );
}
