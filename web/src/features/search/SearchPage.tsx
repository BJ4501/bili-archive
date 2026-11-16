import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { searchContent } from '@/api/search';
import type { SearchResult, SearchType } from '@/api/types';
import { useResource } from '@/shared/hooks/useResource';
import { formatCount, formatDuration, formatUnixTime } from '@/shared/lib/format';
import { readQuery } from '@/shared/lib/query';
import Pager from '@/shared/ui/Pager';
import StatusMessage from '@/shared/ui/StatusMessage';
import { Button, Input, emptyClass } from '@/shared/ui/primitives';
import Icon from '@/shared/ui/Icon';
import HighlightText from './components/HighlightText';
import {
  SEARCH_PAGE_SIZE,
  commentLink,
  danmakuLink,
  danmakuSeconds,
  parseSearchQuery,
  toSearchQuery,
  type SearchState,
} from './model/search';

const TYPES: { value: SearchType; label: string }[] = [
  { value: 'danmaku', label: '弹幕' },
  { value: 'comment', label: '评论' },
];
const resultsClass = 'search-results m-0 list-none';
const hitClass = 'search-hit flex min-w-0 flex-col gap-1';
const contentClass =
  'hit-content whitespace-pre-wrap wrap-anywhere text-content hover:text-accent hover:no-underline [&_mark]:rounded-[3px] [&_mark]:bg-accent-soft [&_mark]:px-[2px] [&_mark]:font-medium [&_mark]:text-accent';

/** 按 URL 恢复内容搜索；空关键词不发送请求，命中结果按类型生成播放时间或评论锚点。 */
export default function SearchPage() {
  const [params, setParams] = useSearchParams();
  const state = parseSearchQuery(readQuery(params));
  const { data, error, loading } = useResource<SearchResult | null>(
    (signal) => (state.q ? searchContent({ ...state, page_size: SEARCH_PAGE_SIZE }, signal) : Promise.resolve(null)),
    JSON.stringify(toSearchQuery(state)),
  );

  const [keyword, setKeyword] = useState(state.q);
  useEffect(() => setKeyword(state.q), [state.q]);

  const go = (next: SearchState) => {
    void setParams(toSearchQuery(next));
  };

  function goPage(page: number): void {
    go({ ...state, page });
    window.scrollTo({ top: 0 });
  }

  return (
    <section className="search-page">
      <header className="search-intro">
        <Icon name="search" />
        <h1>内容搜索</h1>
      </header>
      <form
        className="search mb-4 flex max-w-[720px] gap-2"
        role="search"
        aria-label="内容搜索"
        onSubmit={(event) => {
          event.preventDefault();
          go({ ...state, q: keyword.trim(), page: 1 });
        }}
      >
        <Input
          value={keyword}
          onChange={(event) => setKeyword(event.currentTarget.value)}
          type="search"
          name="q"
          placeholder="搜索弹幕、评论内容"
          aria-label="关键词"
          className="min-w-0 flex-1 px-[14px]! py-[9px]!"
        />
        <Button type="submit" variant="primary" className="px-6! py-[9px]!">
          搜索
        </Button>
      </form>
      <div className="sort-buttons search-types status-tabs mb-4" role="group" aria-label="搜索类型">
        {TYPES.map((type) => (
          <Button
            key={type.value}
            variant="choice"
            aria-pressed={state.type === type.value}
            onClick={() => go({ ...state, type: type.value, page: 1 })}
          >
            {type.label}
          </Button>
        ))}
      </div>
      {!state.q && <p className={emptyClass}>输入关键词搜索已归档的弹幕或评论</p>}
      <StatusMessage loading={Boolean(state.q) && loading && !data} error={error} boxed />
      {state.q && data && (
        <>
          <p className="result-count mb-3 text-sm text-weak" aria-busy={loading}>
            共 {data.total}
            {data.total_capped ? '+' : ''} 条{data.type === 'danmaku' ? '弹幕' : '评论'}
          </p>
          {!data.items.length && <p className={emptyClass}>没有匹配的内容</p>}
          {data.type === 'danmaku' ? (
            <ol className={resultsClass} aria-label="搜索结果">
              {data.items.map((hit) => (
                <li key={hit.dmid} className={hitClass}>
                  <Link to={danmakuLink(hit)} className={contentClass}>
                    <HighlightText content={hit.content} highlights={hit.highlights} />
                  </Link>
                  <span className="hit-meta text-sm wrap-anywhere text-weak">
                    {hit.title || hit.bvid} · P{hit.page_no} · {formatDuration(danmakuSeconds(hit))} · 发送于{' '}
                    {formatUnixTime(hit.ctime)}
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <ol className={resultsClass} aria-label="搜索结果">
              {data.items.map((hit) => (
                <li key={hit.rpid} className={hitClass}>
                  <Link to={commentLink(hit)} className={contentClass}>
                    <HighlightText content={hit.content} highlights={hit.highlights} />
                  </Link>
                  <span className="hit-meta text-sm wrap-anywhere text-weak">
                    <span className="uname text-[13px] font-medium wrap-anywhere text-muted">
                      {hit.uname || hit.mid || '—'}
                    </span>{' '}
                    · {hit.title || hit.bvid} · 赞 {formatCount(hit.like)} · {formatUnixTime(hit.ctime)}
                  </span>
                </li>
              ))}
            </ol>
          )}
          <Pager page={state.page} pageSize={SEARCH_PAGE_SIZE} total={data.total} onGo={goPage} />
        </>
      )}
    </section>
  );
}
