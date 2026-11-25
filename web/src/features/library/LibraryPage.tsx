import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { listLocalFolders, listLocalSubscriptions, listVideos } from '@/api/videos';
import { useResource } from '@/shared/hooks/useResource';
import { readQuery } from '@/shared/lib/query';
import Pager from '@/shared/ui/Pager';
import StatusMessage from '@/shared/ui/StatusMessage';
import { Button, emptyClass } from '@/shared/ui/primitives';
import Icon from '@/shared/ui/Icon';
import ArchiveArt from '@/shared/ui/ArchiveArt';
import FilterSelect from '@/shared/ui/FilterSelect';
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
  type SortOrder,
} from './model/query';

const SORTS = [
  { value: 'fav_time', label: '收藏时间' },
  { value: 'pubdate', label: '发布时间' },
  { value: 'view', label: '播放量' },
  { value: 'duration', label: '时长' },
];
const STATUS_TABS = [
  { label: '全部视频', remote_status: [], archive_status: [] },
  { label: '已归档', remote_status: [], archive_status: ['complete'] },
  { label: '待完善', remote_status: [], archive_status: ['pending', 'partial'] },
  { label: 'B 站失效', remote_status: [...INVALID_STATUSES], archive_status: [] },
];

/** 以 URL 为已提交筛选状态，输入框草稿独立保存，前进或后退时重新同步。 */
export default function LibraryPage() {
  const [params, setParams] = useSearchParams();
  const filter = parseLibraryQuery(readQuery(params));
  const { data, error, loading } = useResource(
    (signal) => listVideos(toApiQuery(filter), signal),
    JSON.stringify(toLibraryQuery(filter)),
  );
  const folders = useResource(listLocalFolders);
  const subscriptions = useResource(listLocalSubscriptions);

  const [filtersOpen, setFiltersOpen] = useState(false);
  const [view, setView] = useState<'grid' | 'list'>('grid');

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

  return (
    <section className="library">
      <header className="library-hero">
        <div>
          <h1>
            我的<span>收藏</span>
          </h1>
          <div className="library-summary">
            {data && (
              <span>
                <strong>{data.total}</strong> 个{isFiltered(filter) ? '匹配' : ''}视频
              </span>
            )}
            {folders.data && (
              <span>
                <strong>{folders.data.folders.length}</strong> 个收藏夹
              </span>
            )}
          </div>
        </div>
        <ArchiveArt />
      </header>
      <div className="folder-tabs">
        <span className="text-sm text-muted">收藏夹</span>
        <div className="folder-tabs-list" role="group" aria-label="收藏夹切换">
          <Button variant="choice" aria-pressed={filter.folder === null} onClick={() => change({ folder: null })}>
            <Icon name="grid" />
            全部
          </Button>
          {folders.data?.folders.map((folder) => (
            <Button
              key={folder.media_id}
              variant="choice"
              aria-pressed={filter.folder === folder.media_id}
              onClick={() => change({ folder: folder.media_id })}
            >
              <Icon name="folder" />
              <span>{folder.title || folder.media_id}</span>
            </Button>
          ))}
        </div>
        <Link to="/admin/folders" className="inline-flex items-center gap-1 whitespace-nowrap text-sm">
          管理
          <Icon name="right" />
        </Link>
      </div>
      <StatusMessage error={folders.error} />
      <div className="section-heading">
        <h2>我的视频库</h2>
        <div className="flex flex-wrap items-center gap-3">
          <FilterSelect
            label="排序"
            value={filter.sort}
            options={SORTS}
            onChange={(value) => change({ sort: value as SortField })}
          />
          <FilterSelect
            label="顺序"
            value={filter.order}
            options={[
              { value: 'desc', label: '降序' },
              { value: 'asc', label: '升序' },
            ]}
            onChange={(value) => change({ order: value as SortOrder })}
          />
          <div className="view-switch" role="group" aria-label="展示方式">
            <button
              className="icon-button"
              type="button"
              aria-label="卡片视图"
              aria-pressed={view === 'grid'}
              onClick={() => setView('grid')}
            >
              <Icon name="grid" />
            </button>
            <button
              className="icon-button"
              type="button"
              aria-label="列表视图"
              aria-pressed={view === 'list'}
              onClick={() => setView('list')}
            >
              <Icon name="list" />
            </button>
          </div>
        </div>
      </div>
      <div className="library-toolbar">
        <div className="status-tabs" role="group" aria-label="归档筛选">
          {STATUS_TABS.map(({ label, ...patch }) => (
            <Button
              key={label}
              variant="choice"
              aria-pressed={
                filter.remote_status.join(',') === patch.remote_status.join(',') &&
                filter.archive_status.join(',') === patch.archive_status.join(',')
              }
              onClick={() => change(patch)}
            >
              {label}
            </Button>
          ))}
        </div>
        <Button
          variant="link"
          aria-label="筛选"
          aria-expanded={filtersOpen}
          aria-controls="library-filters"
          onClick={() => setFiltersOpen(!filtersOpen)}
        >
          <Icon name="filter" />
          筛选{isFiltered(filter) && <span className="h-1.5 w-1.5 rounded-full bg-accent" />}
        </Button>
      </div>
      <div id="library-filters" hidden={!filtersOpen}>
        <LibraryFilters
          filter={filter}
          folders={folders.data?.folders ?? []}
          subscriptions={subscriptions.data?.subscriptions ?? []}
          onChange={change}
          onReset={reset}
        />
      </div>
      {filter.q && <p className="mb-3 text-muted">关键词：{filter.q}</p>}
      {filter.up !== null && (
        <p className="chips mb-3">
          <span className="chip inline-flex items-center gap-1 rounded-full border border-transparent bg-accent-soft py-[2px] pr-1 pl-3 text-sm wrap-anywhere text-accent">
            UP 主：{upName}
            <Button
              variant="link"
              className="rounded-full! border-0! px-[6px]! py-0! text-inherit! enabled:hover:text-accent-active!"
              aria-label="取消 UP 主筛选"
              onClick={() => change({ up: null })}
            >
              ✕
            </Button>
          </span>
        </p>
      )}
      {filter.subscription !== null && (
        <p className="chips mb-3">
          <span className="chip inline-flex items-center gap-1 rounded-full border border-transparent bg-accent-soft py-[2px] pr-1 pl-3 text-sm wrap-anywhere text-accent">
            订阅：{subscriptionName}
            <Button
              variant="link"
              className="rounded-full! border-0! px-[6px]! py-0! text-inherit! enabled:hover:text-accent-active!"
              aria-label="取消订阅筛选"
              onClick={() => change({ subscription: null })}
            >
              ✕
            </Button>
          </span>
        </p>
      )}
      <StatusMessage loading={loading && !data} error={error} boxed />
      {data && (
        <>
          <p className="result-count mb-3 text-sm text-weak" aria-busy={loading}>
            共 {data.total} 个视频
          </p>
          {!data.items.length && (
            <p className={emptyClass}>{isFiltered(filter) ? '没有符合条件的视频' : '库中还没有视频'}</p>
          )}
          <div className="video-grid" data-view={view}>
            {data.items.map((video) => (
              <VideoCard key={video.bvid} video={video} />
            ))}
          </div>
          <Pager page={filter.page} pageSize={PAGE_SIZE} total={data.total} onGo={goPage} />
        </>
      )}
    </section>
  );
}
