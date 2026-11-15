import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { listLocalFolders, listVideos } from '@/api/videos';
import { useResource } from '@/shared/hooks/useResource';
import { readQuery } from '@/shared/lib/query';
import Pager from '@/shared/ui/Pager';
import StatusMessage from '@/shared/ui/StatusMessage';
import { Button, Input, emptyClass } from '@/shared/ui/primitives';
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
} from './model/query';

/** 以 URL 为已提交筛选状态，输入框草稿独立保存，前进或后退时重新同步。 */
export default function LibraryPage() {
  const [params, setParams] = useSearchParams();
  const filter = parseLibraryQuery(readQuery(params));
  const { data, error, loading } = useResource(
    (signal) => listVideos(toApiQuery(filter), signal),
    JSON.stringify(toLibraryQuery(filter)),
  );
  const folders = useResource(listLocalFolders);

  const [search, setSearch] = useState(filter.q);
  useEffect(() => setSearch(filter.q), [filter.q]);

  const upName = data?.items.find((video) => video.owner.mid === filter.up)?.owner.name ?? String(filter.up);
  const apply = (next: LibraryFilter) => {
    void setParams(toLibraryQuery(next));
  };
  const change = (patch: Partial<LibraryFilter>) => apply(withFilter(filter, patch));
  const reset = () => apply({ ...DEFAULT_FILTER, sort: filter.sort, order: filter.order });

  function goPage(page: number): void {
    apply({ ...filter, page });
    window.scrollTo({ top: 0 });
  }

  return (
    <section className="library">
      <form
        className="search mb-4 flex max-w-[720px] gap-2"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          change({ q: search.trim() });
        }}
      >
        <Input
          value={search}
          onChange={(event) => setSearch(event.currentTarget.value)}
          type="search"
          name="q"
          placeholder="搜索标题、简介、标签、UP 主"
          aria-label="搜索"
          className="min-w-0 flex-1 px-[14px]! py-[9px]!"
        />
        <Button type="submit" variant="primary" className="px-6! py-[9px]!">
          搜索
        </Button>
      </form>
      <LibraryFilters filter={filter} folders={folders.data?.folders ?? []} onChange={change} onReset={reset} />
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
      <StatusMessage loading={loading && !data} error={error} boxed />
      {data && (
        <>
          <p className="result-count mb-3 text-sm text-weak" aria-busy={loading}>
            共 {data.total} 个视频
          </p>
          {!data.items.length && (
            <p className={emptyClass}>{isFiltered(filter) ? '没有符合条件的视频' : '库中还没有视频'}</p>
          )}
          <div className="video-grid grid grid-cols-[repeat(auto-fill,minmax(232px,1fr))] gap-4">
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
