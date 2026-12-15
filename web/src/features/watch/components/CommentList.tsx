import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { listComments } from '@/api/player';
import type { CommentItem, CommentPage, CommentSort } from '@/api/types';
import { describeError } from '@/shared/lib/errors';
import { formatCount, formatDateTime, formatUnixTime } from '@/shared/lib/format';
import StatusMessage from '@/shared/ui/StatusMessage';
import { Badge, Button, Panel } from '@/shared/ui/primitives';
import { avatarInitial, commentCoverage, commentSegments } from '../model/comments';

const SORTS: { value: CommentSort; label: string }[] = [
  { value: 'hot', label: '热门' },
  { value: 'time', label: '最新' },
];

/**
 * 按游标追加归档评论，切换视频或排序后从首页替换列表。
 * 头像、表情和图片用本地文字展示，不自动请求归档中的外站图片地址。
 */
export default function CommentList({ bvid, onCount }: { bvid: string; onCount: (n: number) => void }) {
  const { hash } = useLocation();
  const [sort, setSort] = useState<CommentSort>('hot');
  const [items, setItems] = useState<CommentItem[]>([]);
  const [meta, setMeta] = useState<CommentPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const controller = useRef<AbortController | null>(null);
  // 游标更新不应重建 load，否则下方 effect 会重新加载第一页。
  const cursor = useRef<string | null>(null);

  const load = useCallback(
    async (reset: boolean): Promise<void> => {
      controller.current?.abort();
      const current = new AbortController();
      controller.current = current;
      setLoading(true);
      setError(null);

      try {
        const page = await listComments(bvid, sort, reset ? null : cursor.current, current.signal);
        if (current.signal.aborted || controller.current !== current) return;

        setItems((previous) => (reset ? page.items : [...previous, ...page.items]));
        setMeta(page);
        onCount(page.stored);
        cursor.current = page.next_cursor;
      } catch (error) {
        if (!current.signal.aborted) setError(describeError(error));
      } finally {
        if (controller.current === current && !current.signal.aborted) setLoading(false);
      }
    },
    [bvid, sort, onCount],
  );

  useEffect(() => {
    setMeta(null);
    setItems([]);
    cursor.current = null;
    void load(true);

    return () => controller.current?.abort();
  }, [load]);

  return (
    <Panel className="comments" aria-label="评论">
      <header className="comments-head flex flex-wrap items-baseline gap-x-4 gap-y-2">
        {meta && (
          <details className="coverage">
            <summary>{meta.partial || meta.full_capped ? '部分归档' : '归档情况'} ⓘ</summary>
            <span>
              已归档 {meta.stored} / 共 {formatCount(meta.total)}
              {commentCoverage(meta).map((note) => (
                <Fragment key={note}>（{note}）</Fragment>
              ))}{' '}
              · 抓取于 {formatDateTime(meta.fetched_at)}
            </span>
          </details>
        )}
        <div className="sort-buttons ml-auto flex gap-1" role="group" aria-label="评论排序">
          {SORTS.map((option) => (
            <Button
              key={option.value}
              variant="choice"
              aria-pressed={sort === option.value}
              onClick={() => setSort(option.value)}
            >
              {option.label}
            </Button>
          ))}
        </div>
      </header>
      <ol className="comment-list mt-2 list-none">
        {items.map((comment) => (
          <li
            key={comment.rpid}
            id={'comment-' + comment.rpid}
            aria-current={hash === '#comment-' + comment.rpid ? 'location' : undefined}
            className="comment aria-[current=location]:bg-accent-soft flex gap-4 border-b border-border py-4 last:border-0"
          >
            <span
              className="avatar grid size-9 shrink-0 place-items-center rounded-full bg-accent-soft font-medium text-accent"
              aria-hidden="true"
            >
              {avatarInitial(comment.uname)}
            </span>
            <div className="comment-body flex min-w-0 flex-col gap-1">
              <div className="comment-meta flex flex-wrap items-center gap-2">
                <span className="uname text-[13px] font-medium wrap-anywhere text-muted">
                  {comment.uname || '匿名用户'}
                </span>
                {comment.top && <Badge tone="warn">置顶</Badge>}
                {comment.up_like && <Badge tone="ok">UP 赞过</Badge>}
                {comment.up_reply && <Badge tone="ok">UP 回复过</Badge>}
              </div>
              <p className="comment-content leading-[1.6] whitespace-pre-wrap wrap-anywhere">
                {commentSegments(comment.content, comment.emotes).map((segment, index) =>
                  segment.emote ? (
                    <span key={index} className="emote text-accent">
                      {segment.text}
                    </span>
                  ) : (
                    <Fragment key={index}>{segment.text}</Fragment>
                  ),
                )}
              </p>
              {!!comment.pictures.length && (
                <p className="comment-pictures flex gap-2 text-muted">
                  {comment.pictures.map((_, index) => (
                    <span key={index}>[图片] 未归档原图</span>
                  ))}
                </p>
              )}
              <div className="comment-foot text-sm text-weak tabular-nums">
                {formatUnixTime(comment.ctime)} · 赞 {formatCount(comment.like)}
                {comment.reply_count ? ` · ${comment.reply_count} 条回复（仅记录数量）` : ''}
              </div>
            </div>
          </li>
        ))}
      </ol>
      <StatusMessage loading={loading} error={error} onRetry={() => load(!meta)} />
      {meta && !loading && !items.length && <p className="text-muted">暂无已归档评论</p>}
      {meta?.next_cursor && !loading && !error && (
        <Button className="load-more mx-auto mt-3 block" onClick={() => load(false)}>
          加载更多
        </Button>
      )}
    </Panel>
  );
}
