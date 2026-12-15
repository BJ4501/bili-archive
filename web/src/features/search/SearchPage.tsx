import { useListScroll } from '@/shared/hooks/useListScroll';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { searchContent } from '@/api/search';
import type { CommentHit, DanmakuHit, SearchResult } from '@/api/types';
import { useResource } from '@/shared/hooks/useResource';
import { formatCount, formatDuration, formatUnixTime } from '@/shared/lib/format';
import { readQuery } from '@/shared/lib/query';
import Pager from '@/shared/ui/Pager';
import { Button } from '@/shared/ui/primitives';
import Icon from '@/shared/ui/Icon';
import HighlightText from './components/HighlightText';
import {
  SEARCH_PAGE_SIZE,
  commentLink,
  danmakuLink,
  danmakuSeconds,
  parseSearchQuery,
  toSearchQuery,
  searchExcerpt,
} from './model/search';
import './search.css';

function SearchHit({ hit }: { hit: DanmakuHit | CommentHit }) {
  const [expanded, setExpanded] = useState(false);
  const dm = 'dmid' in hit;
  const excerpt = searchExcerpt(hit);
  const text = expanded ? hit : (excerpt ?? hit);
  return (
    <li className="search-hit">
      <Link className="hit-link" to={dm ? danmakuLink(hit) : commentLink(hit)}>
        <span className="hit-content">
          <HighlightText content={text.content} highlights={text.highlights} />
        </span>
        <span className="hit-source">
          <Icon name="library" />
          {hit.title || hit.bvid}
        </span>
        <span className="hit-jump">
          {dm ? (
            <>
              <Icon name="play" />P{hit.page_no} · {formatDuration(danmakuSeconds(hit))}
            </>
          ) : (
            <>
              查看评论
              <Icon name="right" />
            </>
          )}
        </span>
      </Link>
      <div className="hit-meta">
        {!dm && (
          <>
            <span className="uname">{hit.uname || hit.mid || '匿名用户'}</span>
            <span>赞 {formatCount(hit.like)}</span>
          </>
        )}
        <span>
          {dm ? '发送于 ' : '发布于 '}
          {formatUnixTime(hit.ctime)}
        </span>
        {excerpt && (
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? '收起' : '展开全文'}
          </button>
        )}
      </div>
    </li>
  );
}

export default function SearchPage() {
  const [params, setParams] = useSearchParams();
  const state = parseSearchQuery(readQuery(params));
  const { data, error, loading, reload } = useResource<SearchResult | null>(
    (signal) => (state.q ? searchContent({ ...state, page_size: SEARCH_PAGE_SIZE }, signal) : Promise.resolve(null)),
    JSON.stringify(toSearchQuery(state)),
  );
  const result =
    state.q && !loading && !error && data?.type === state.type && data.page === state.page && data.q === state.q
      ? data
      : null;
  useListScroll(!!result);
  function goPage(page: number) {
    void setParams(toSearchQuery({ ...state, page }));
    window.scrollTo({ top: 0 });
  }
  return (
    <section className="search-page">
      <header className="search-intro">
        <h1>
          <Icon name="search" />
          内容搜索
        </h1>
        {state.q && (
          <span className="search-term" title={state.q}>
            <span>{state.q}</span>
            <button type="button" aria-label="清除搜索" onClick={() => void setParams({ type: state.type })}>
              <Icon name="close" />
            </button>
          </span>
        )}
      </header>
      <div className="search-panel">
        <div className="search-tools">
          <div role="group" aria-label="搜索类型">
            <Button
              form="global-search"
              type="submit"
              value="danmaku"
              variant="choice"
              aria-pressed={state.type === 'danmaku'}
            >
              弹幕
            </Button>
            <Button
              form="global-search"
              type="submit"
              value="comment"
              variant="choice"
              aria-pressed={state.type === 'comment'}
            >
              评论
            </Button>
          </div>
          <span className="result-count" role="status">
            {result
              ? '共 ' +
                result.total +
                (result.total_capped ? '+' : '') +
                ' 条' +
                (result.type === 'danmaku' ? '弹幕' : '评论')
              : state.q && loading
                ? '搜索中…'
                : ''}
          </span>
        </div>
        {!state.q ? (
          <div className="search-blank">
            <Icon name="search" />
            <strong>输入关键词搜索已归档的弹幕或评论</strong>
            <p>使用顶部搜索框，点击弹幕可跳转到对应播放时间。</p>
            <label htmlFor="global-keyword">输入关键词</label>
          </div>
        ) : error ? (
          <div className="search-blank">
            <p role="alert">{error}</p>
            <Button onClick={() => void reload()}>重新搜索</Button>
          </div>
        ) : (
          result &&
          (result.items.length ? (
            <ol className="search-results" aria-label="搜索结果">
              {result.items.map((hit) => (
                <SearchHit key={'dmid' in hit ? 'd' + hit.dmid : 'c' + hit.rpid} hit={hit} />
              ))}
            </ol>
          ) : (
            <div className="search-blank">
              <Icon name="search" />
              <strong>{state.page > 1 ? '本页没有结果' : '没有匹配的内容'}</strong>
              {state.page > 1 ? (
                <Button onClick={() => goPage(1)}>返回第一页</Button>
              ) : (
                <>
                  <p>试试更短的关键词，或切换搜索类型。</p>
                  <Button form="global-search" type="submit" value={state.type === 'danmaku' ? 'comment' : 'danmaku'}>
                    搜索{state.type === 'danmaku' ? '评论' : '弹幕'}
                  </Button>
                </>
              )}
            </div>
          ))
        )}
      </div>
      {result && <Pager page={state.page} pageSize={SEARCH_PAGE_SIZE} total={result.total} onGo={goPage} />}
    </section>
  );
}
