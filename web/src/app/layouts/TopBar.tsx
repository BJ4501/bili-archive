import { useLayoutEffect, useState, type Ref } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { logout } from '@/api/auth';
import { LOGIN_PATH } from '@/features/auth/model/navigation';
import { Button } from '@/shared/ui/primitives';
import Brand from '@/shared/ui/Brand';
import Icon from '@/shared/ui/Icon';
import { DEFAULT_FILTER, parseLibraryQuery, toLibraryQuery, withFilter } from '@/features/library/model/query';
import { parseSearchQuery, toSearchQuery } from '@/features/search/model/search';
import { readQuery } from '@/shared/lib/query';

export default function TopBar({
  expanded,
  onToggle,
  toggleRef,
}: {
  expanded: boolean;
  onToggle: () => void;
  toggleRef: Ref<HTMLButtonElement>;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const [showSearch, setShowSearch] = useState(false);
  const [busy, setBusy] = useState(false);
  const [scope, setScope] = useState<'video' | 'danmaku' | 'comment'>('video');
  const [keyword, setKeyword] = useState('');

  useLayoutEffect(() => {
    const query = readQuery(new URLSearchParams(location.search));
    const content = parseSearchQuery(query);
    setScope(location.pathname === '/search' ? content.type : 'video');
    setKeyword(
      location.pathname === '/search' ? content.q : location.pathname === '/' ? parseLibraryQuery(query).q : '',
    );
  }, [location.pathname, location.search]);

  function search(): void {
    const current =
      location.pathname === '/' ? parseLibraryQuery(readQuery(new URLSearchParams(location.search))) : DEFAULT_FILTER;
    const params =
      scope === 'video'
        ? toLibraryQuery(withFilter(current, { q: keyword.trim() }))
        : toSearchQuery({ q: keyword.trim(), type: scope, page: 1 });
    void navigate(
      { pathname: scope === 'video' ? '/' : '/search', search: new URLSearchParams(params).toString() },
      { flushSync: true },
    );
  }

  async function onLogout(): Promise<void> {
    setBusy(true);
    try {
      await logout();
    } catch {
      // 请求失败仍返回登录页，但不能据此认定服务端会话已清除。
    } finally {
      setBusy(false);
      await navigate(LOGIN_PATH);
    }
  }

  return (
    <header className="topbar">
      <button
        ref={toggleRef}
        className="icon-button"
        type="button"
        aria-label={expanded ? '收起侧栏' : '展开侧栏'}
        title={expanded ? '收起侧栏' : '展开侧栏'}
        aria-controls="app-sidebar"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <Icon name="menu" />
      </button>
      <Link to="/" className="brand" aria-label="Bili-Archive 首页">
        <Brand />
      </Link>
      {location.pathname.startsWith('/watch/') && (
        <button
          className="watch-search icon-button"
          type="button"
          aria-expanded={showSearch}
          aria-label="切换搜索栏"
          onClick={() => setShowSearch(!showSearch)}
        >
          <Icon name="search" />
        </button>
      )}
      <form
        className="global-search"
        role="search"
        aria-label="全局搜索"
        onSubmit={(event) => {
          event.preventDefault();
          search();
        }}
      >
        <select
          aria-label="搜索范围"
          value={scope}
          onChange={(event) => setScope(event.currentTarget.value as typeof scope)}
        >
          <option value="video">视频</option>
          <option value="danmaku">弹幕</option>
          <option value="comment">评论</option>
        </select>
        <input
          aria-label="全局搜索关键词"
          type="search"
          placeholder={scope === 'video' ? '搜索标题、UP 主或标签' : `搜索${scope === 'danmaku' ? '弹幕' : '评论'}内容`}
          value={keyword}
          onChange={(event) => setKeyword(event.currentTarget.value)}
        />
        <button className="icon-button" type="submit" aria-label="全局搜索">
          <Icon name="search" />
        </button>
      </form>
      <div className="header-tools">
        <Link className="header-task" to="/admin/jobs" aria-label="查看任务">
          <Icon name="download" />
          <span>任务队列</span>
        </Link>
        <Button variant="link" className="px-2! enabled:hover:bg-surface-hover" disabled={busy} onClick={onLogout}>
          <Icon name="logout" />
          <span className="narrow:sr-only">退出</span>
        </Button>
      </div>
    </header>
  );
}
