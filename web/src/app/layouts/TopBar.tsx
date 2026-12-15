import { useLayoutEffect, useState, type Ref } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import ArrowSelect from '@/shared/ui/ArrowSelect';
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

  function search(type = scope, term = keyword.trim()): void {
    const current =
      location.pathname === '/' ? parseLibraryQuery(readQuery(new URLSearchParams(location.search))) : DEFAULT_FILTER;
    const params =
      type === 'video' ? toLibraryQuery(withFilter(current, { q: term })) : toSearchQuery({ q: term, type, page: 1 });
    const pathname = type === 'video' ? '/' : '/search';
    const query = new URLSearchParams(params).toString();
    if (pathname === location.pathname && query === location.search.slice(1) && !location.hash) {
      setKeyword(term);
      setScope(type);
      window.scrollTo({ top: 0 });
      return;
    }
    void navigate({ pathname, search: query }, { flushSync: true });
    if (pathname === '/search') window.scrollTo({ top: 0 });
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
        id="global-search"
        className="global-search"
        role="search"
        aria-label="全局搜索"
        onSubmit={(event) => {
          event.preventDefault();
          const submitter = (event.nativeEvent as SubmitEvent).submitter;
          const type = submitter?.getAttribute('value');
          search(type === 'danmaku' || type === 'comment' ? type : scope);
        }}
      >
        <ArrowSelect
          aria-label="搜索范围"
          value={scope}
          onChange={(event) => {
            const next = event.currentTarget.value as typeof scope;
            setScope(next);
            if (location.pathname === '/search' && next !== 'video') search(next);
          }}
        >
          <option value="video">视频</option>
          <option value="danmaku">弹幕</option>
          <option value="comment">评论</option>
        </ArrowSelect>
        <input
          id="global-keyword"
          aria-label="全局搜索关键词"
          type="search"
          placeholder={scope === 'video' ? '搜索标题、UP 主或标签' : `搜索${scope === 'danmaku' ? '弹幕' : '评论'}内容`}
          value={keyword}
          onChange={(event) => {
            const value = event.currentTarget.value;
            setKeyword(value);
            if (!value && location.pathname === '/search' && scope !== 'video') search(scope, '');
          }}
        />
        <button className="icon-button" type="submit" aria-label="全局搜索">
          <Icon name="search" />
        </button>
      </form>
      <div className="header-tools">
        <Link className="header-task" to="/admin/jobs" aria-label="查看任务" title="任务队列">
          <Icon name="download" />
          <span>任务队列</span>
        </Link>
      </div>
    </header>
  );
}
