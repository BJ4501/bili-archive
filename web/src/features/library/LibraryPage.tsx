import { useListScroll, usePageLimit } from '@/shared/hooks/useListScroll';
import { useState, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router';
import { listLocalFolders, listLocalSubscriptions, listVideos } from '@/api/videos';
import { useResource } from '@/shared/hooks/useResource';
import { readQuery } from '@/shared/lib/query';
import Pager from '@/shared/ui/Pager';
import StatusMessage from '@/shared/ui/StatusMessage';
import { Button } from '@/shared/ui/primitives';
import Icon from '@/shared/ui/Icon';
import FolderBar from './components/FolderBar';
import VideoMenu from './components/VideoMenu';
import type { VideoCard as Video } from '@/api/types';
import Dialog from '@/shared/ui/Dialog';
import { conditions } from './model/conditions';
import { useLibraryView } from './model/preferences';
import { INVALID_STATUSES } from '@/shared/model/video';
import LibraryFilters from './components/LibraryFilters';
import VideoCard from './components/VideoCard';
import {
  DEFAULT_FILTER,
  PAGE_SIZE,
  isFiltered,
  parseLibraryQuery,
  toApiQuery,
  toLibraryQuery,
  withFilter,
  type LibraryFilter,
  type SortField,
} from './model/query';
import './library.css';

const SORTS = [
  { value: 'fav_time', label: '收藏时间' },
  { value: 'pubdate', label: '发布时间' },
  { value: 'view', label: '播放量' },
  { value: 'duration', label: '时长' },
];
const STATUS_TABS = [
  { label: '全部视频', remote_status: [], archive_status: [] },
  { label: '已归档', remote_status: [], archive_status: ['complete'] },
  { label: '待归档', remote_status: [], archive_status: ['pending', 'partial'] },
  { label: '源站异常', remote_status: [...INVALID_STATUSES], archive_status: [] },
];

/** 以 URL 为已提交筛选状态，输入框草稿独立保存，前进或后退时重新同步。 */
export default function LibraryPage() {
  const [params, setParams] = useSearchParams();
  const filter = parseLibraryQuery(readQuery(params));
  const invalid = !!filter.fav_to && filter.fav_from > filter.fav_to;
  const queryKey = JSON.stringify(toLibraryQuery(filter));
  const {
    data: response,
    error,
    loading,
    reload,
  } = useResource(
    async (signal) => (invalid ? null : { key: queryKey, list: await listVideos(toApiQuery(filter), signal) }),
    queryKey,
  );
  const folders = useResource(listLocalFolders);
  const subscriptions = useResource(listLocalSubscriptions);

  const container = useRef<HTMLElement>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [view, setView] = useLibraryView();
  const data = response?.key === queryKey ? response.list : null;
  useListScroll(!!data);

  usePageLimit(filter.page, data?.total, PAGE_SIZE);
  const [menu, setMenu] = useState<Video | null>(null);
  const [mobile, setMobile] = useState(() => window.matchMedia('(max-width: 760px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 760px)');
    const sync = () => setMobile(media.matches);
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (filtersOpen && !mobile) container.current?.querySelector('.lib-form')?.scrollIntoView({ block: 'nearest' });
  }, [filtersOpen, mobile]);

  const upName = data?.items.find((video) => video.owner.mid === filter.up)?.owner.name ?? String(filter.up);
  const subscriptionName =
    subscriptions.data?.subscriptions.find((item) => item.id === filter.subscription)?.title ??
    String(filter.subscription);
  const apply = (next: LibraryFilter) => {
    void setParams(toLibraryQuery(next), { flushSync: true });
  };
  const change = (patch: Partial<LibraryFilter>) => apply(withFilter(filter, patch));
  const reset = () => apply({ ...DEFAULT_FILTER, sort: filter.sort, order: filter.order });

  function goPage(page: number): void {
    apply({ ...filter, page });
    window.scrollTo({ top: 0 });
  }

  const folderName = folders.data?.folders.find((f) => f.media_id === filter.folder)?.title || String(filter.folder);
  const chips = conditions(filter, upName, subscriptionName, folderName);
  const direction = filter.order === 'desc' ? '降序' : '升序';
  const panel = (
    <LibraryFilters
      filter={filter}
      folders={folders.data?.folders ?? []}
      subscriptions={subscriptions.data?.subscriptions ?? []}
      onChange={change}
      onReset={reset}
    />
  );
  return (
    <section ref={container} className="library">
      <header className="lib-header">
        <h1>视频库</h1>
        <span aria-busy={loading}>{data && '共 ' + data.total + ' 个视频'}</span>
        {folders.data && <span>{folders.data.folders.length} 个收藏夹</span>}
      </header>
      <FolderBar
        folders={folders.data?.folders ?? []}
        current={filter.folder}
        select={(folder) => change({ folder })}
      />
      <StatusMessage
        error={folders.error || subscriptions.error}
        onRetry={() => {
          if (folders.error) void folders.reload();
          if (subscriptions.error) void subscriptions.reload();
        }}
      />
      <div className="lib-tools">
        <div className="lib-tabs" role="group" aria-label="归档筛选">
          {STATUS_TABS.map(({ label, ...patch }) => (
            <button
              key={label}
              aria-pressed={
                filter.remote_status.join(',') === patch.remote_status.join(',') &&
                filter.archive_status.join(',') === patch.archive_status.join(',')
              }
              onClick={() => change(patch)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="lib-controls">
          <div className="lib-sort">
            <label>
              <select
                aria-label="排序"
                value={filter.sort}
                onChange={(e) => change({ sort: e.currentTarget.value as SortField })}
              >
                {SORTS.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </select>
              <Icon name="down" />
            </label>
            <button
              aria-label={'当前' + direction + '，切换为' + (filter.order === 'desc' ? '升序' : '降序')}
              title={'当前' + direction + '，点击切换'}
              onClick={() => change({ order: filter.order === 'desc' ? 'asc' : 'desc' })}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path
                  d={
                    filter.order === 'desc'
                      ? 'M5 4v16m-3-4 3 4 3-4M11 5h10m-10 6h7m-7 6h4'
                      : 'M5 20V4M2 8l3-4 3 4m3 9h10m-10-6h7m-7-6h4'
                  }
                />
              </svg>
            </button>
          </div>
          <div className="lib-switch" role="group" aria-label="展示方式">
            {(['grid', 'list'] as const).map((mode) => (
              <button
                key={mode}
                aria-label={mode === 'grid' ? '卡片视图' : '列表视图'}
                aria-pressed={view === mode}
                onClick={() => setView(mode)}
              >
                <Icon name={mode} />
              </button>
            ))}
          </div>
          <button
            className="lib-filter"
            aria-label="筛选"
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen(!filtersOpen)}
          >
            <Icon name="filter" />
            筛选{chips.length > 0 && <b>{chips.length}</b>}
          </button>
        </div>
      </div>
      {filtersOpen &&
        (mobile ? (
          <div className="lib-sheet">
            <Dialog open title="筛选视频" onClose={() => setFiltersOpen(false)}>
              {panel}
              <Button variant="primary" disabled={invalid || loading} onClick={() => setFiltersOpen(false)}>
                {data ? '查看 ' + data.total + ' 个视频' : '完成'}
              </Button>
            </Dialog>
          </div>
        ) : (
          panel
        ))}
      {chips.length > 0 && (
        <div className="lib-chips">
          {chips.map((item) => (
            <button
              key={item.name}
              aria-label={item.name === 'UP 主' ? '取消 UP 主筛选' : '取消' + item.name + '筛选'}
              title={item.value}
              onClick={() => change(item.clear)}
            >
              <span>
                {item.name}：{item.value}
              </span>
              <Icon name="close" />
            </button>
          ))}
          <button onClick={reset}>清空全部</button>
        </div>
      )}
      {invalid && !filtersOpen && (
        <p role="alert" className="text-danger">
          收藏起始日期不能晚于结束日期
        </p>
      )}
      <StatusMessage
        loading={loading && !data && !invalid}
        error={error}
        onRetry={reload}
        stale={!!data}
        skeleton="cards"
        boxed
      />
      {data && (
        <>
          {!data.items.length && (
            <div className="lib-empty">
              <Icon name="library" />
              <h2>{isFiltered(filter) ? '没有符合条件的视频' : '库中还没有视频'}</h2>
              {isFiltered(filter) ? (
                <Button onClick={reset}>清空条件，查看全部视频</Button>
              ) : (
                <a href="/admin/folders">管理收藏夹</a>
              )}
            </div>
          )}
          <div className="video-grid" data-view={view}>
            {data.items.map((video) => (
              <VideoCard key={video.bvid} video={video} filter={filter} onMore={() => setMenu(video)} />
            ))}
          </div>
          <Pager page={filter.page} pageSize={PAGE_SIZE} total={data.total} onGo={goPage} />
        </>
      )}
      {menu && <VideoMenu video={menu} onClose={() => setMenu(null)} />}
    </section>
  );
}
