import type { Logger } from 'pino';
import type { SqlRow } from '../../infrastructure/database/database.js';
import { scalar } from '../../infrastructure/database/codec.js';
import type { Storage } from '../../infrastructure/storage/storage.js';
import { isBvid } from '../../integrations/bilibili/identity.js';
import { NotLoggedInError } from '../../integrations/bilibili/errors.js';
import { nextOffset, type RepliesApi } from '../../integrations/bilibili/replies.js';
import { BudgetMeter, DEFAULT_BUDGET, type Budget } from '../../jobs/budget.js';
import { DomainError } from '../../shared/errors.js';
import { array, integer, number, optionalObject, stringifyJson, text, type JsonObject } from '../../shared/json.js';
import { dbTime, fromDbTime, utc, type Clock } from '../../shared/time.js';
import { collectReplies, commentJson, prepareComments, snapshotTotal } from './records.js';
import type { CommentsRepository, CommentSort } from './repository.js';

/** 续跑沿用旧字段名；进入 NESTED 后冻结根列表，避免排序变化造成漏抓或重复。 */
export class FullCursor {
  constructor(
    readonly phase: 'main' | 'nested' = 'main',
    readonly offset = '',
    readonly pages = 0,
    readonly part = 1,
    readonly nested_roots: readonly bigint[] = [],
    readonly nested_index = 0,
  ) {}

  get fresh(): boolean {
    return this.phase === 'main' && !this.offset && !this.pages;
  }

  static fromPayload(payload: JsonObject): FullCursor {
    const phase = text(payload.phase || 'main');
    if (phase !== 'main' && phase !== 'nested') throw new RangeError(`unknown comment phase ${phase}`);

    return new FullCursor(
      phase,
      text(payload.offset),
      number(payload.pages || 0),
      number(payload.part || 1),
      array(payload.nested_roots).map(integer),
      number(payload.nested_index || 0),
    );
  }

  /** part 是本地分批归档编号，pages 才是累计抓取的主楼页数。 */
  payload(): JsonObject {
    return {
      phase: this.phase,
      offset: this.offset,
      pages: this.pages,
      part: this.part,
      nested_roots: [...this.nested_roots],
      nested_index: this.nested_index,
    };
  }
}

/** partial 记录未登录或中途掉线，不表示热门快照是否遍历过全部评论。 */
export interface CommentReport {
  aid: bigint;
  pages: number;
  seen: number;
  new: number;
  partial: boolean;
  total: bigint | null;
}

/** 主楼与子楼的分批进度；next 非空时需要续跑，不能按本轮 pages 判断完成。 */
export interface FullCommentReport {
  aid: bigint;
  part: number;
  pages: number;
  pages_done: number;
  nested_pages: number;
  seen: number;
  new: number;
  total: bigint | null;
  next: FullCursor | null;
  capped: boolean;
  nested_done: number;
  nested_total: number;
  finished: boolean;
}

/** 热门快照与全量 TIME 遍历分开；全量按 cursor 续跑，子回复仅取最高回复量的 50 个根各一页。 */
export class CommentsService {
  constructor(
    private readonly repository: CommentsRepository,
    private readonly remote: RepliesApi,
    private readonly storage: Storage,
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly loggedIn: () => boolean,
    private readonly onLoggedOut?: (signal?: AbortSignal) => Promise<unknown>,
    readonly limit = 200,
  ) {}

  /** 热门抓取按数量限制；未登录或快照模式只取首个响应，未知视频返回 null。 */
  async fetch(
    aid: bigint,
    options: { snapshot?: boolean; priority?: number; signal?: AbortSignal } = {},
  ): Promise<CommentReport | null> {
    const video = this.repository.video(aid);
    if (!video) return null;

    const fetchedAt = this.clock.now(),
      loggedIn = this.loggedIn(),
      pages: JsonObject[] = [];
    let partial = !loggedIn,
      offset = '',
      count = 0;
    // 另设页数上限，防止异常分页游标在评论数量不足时无限推进。
    while (pages.length < 50) {
      let data: JsonObject;
      try {
        data = await this.remote.main(aid, offset, 3, options.priority ?? 3, options.signal);
      } catch (error) {
        if (!(error instanceof NotLoggedInError)) throw error;
        await this.onLoggedOut?.(options.signal);
        if (!pages.length) throw error;
        partial = true;
        break;
      }

      pages.push(data);
      count += array(data.replies).length;
      const following = nextOffset(data);
      if (!loggedIn || options.snapshot || following === null || count >= this.limit || !array(data.replies).length)
        break;
      offset = following;
    }

    const total = snapshotTotal(pages);
    await this.archive(text(video.bvid), fetchedAt, {
      fetched_at: utc(fetchedAt),
      type: 1,
      oid: aid,
      mode: 3,
      limit: this.limit,
      logged_in: loggedIn,
      partial,
      pages,
    });

    const stored = this.repository.store(
      await prepareComments(collectReplies(pages, this.limit), this.clock.now()),
      this.clock.now(),
      aid,
      {
        comment_fetched_at: dbTime(fetchedAt),
        comment_partial: Number(partial),
        comment_total: total,
      },
    );
    return { aid, pages: pages.length, partial, total, ...stored };
  }

  /** 要求登录凭证，按累计主楼页数和每轮预算推进，未结束时返回可持久化游标。 */
  async fetchFull(
    aid: bigint,
    start = new FullCursor(),
    options: { priority?: number; budget?: Budget; signal?: AbortSignal } = {},
  ): Promise<FullCommentReport | null> {
    if (!this.loggedIn()) throw new NotLoggedInError('comment_full', -101, 'full comment mode needs a login');
    const video = this.repository.video(aid);
    if (!video) return null;

    const fetchedAt = this.clock.now(),
      meter = new BudgetMeter(options.budget ?? DEFAULT_BUDGET, this.clock);
    const report: FullCommentReport = {
      aid,
      part: start.part,
      pages: 0,
      pages_done: start.pages,
      nested_pages: 0,
      seen: 0,
      new: 0,
      total: null,
      next: null,
      capped: false,
      nested_done: 0,
      nested_total: 0,
      finished: false,
    };
    let cursor = start,
      pages: JsonObject[] = [],
      capped = !start.fresh && Boolean(video.comment_full_capped);
    const nested: JsonObject[] = [];

    try {
      if (cursor.phase === 'main') {
        let fetched: { pages: JsonObject[]; following: string | null; capped: boolean };
        try {
          fetched = await this.timePages(aid, cursor, meter, options.priority ?? 4, options.signal);
        } catch (error) {
          if (error instanceof NotLoggedInError) await this.onLoggedOut?.(options.signal);
          throw error;
        }

        pages = fetched.pages;
        report.pages = pages.length;
        report.pages_done = cursor.pages + pages.length;
        report.total = snapshotTotal(pages);
        report.capped = fetched.capped;
        capped ||= fetched.capped;
        if (fetched.capped) this.logger.warn({ aid, pages: 2000 }, 'full comments capped');
        if (fetched.following !== null)
          cursor = new FullCursor(
            'main',
            fetched.following,
            report.pages_done,
            cursor.part,
            cursor.nested_roots,
            cursor.nested_index,
          );
        else {
          // 先写入本轮主楼，再按最新回复量冻结子楼根列表，后续续跑不重新排序。
          const stored = this.repository.store(
            await prepareComments(collectReplies(pages, null), this.clock.now()),
            this.clock.now(),
          );
          report.seen += stored.seen;
          report.new += stored.new;
          cursor = new FullCursor('nested', '', report.pages_done, cursor.part, this.repository.nestedRoots(aid));
        }
      }

      if (cursor.phase === 'nested') {
        let index = cursor.nested_index;
        while (index < cursor.nested_roots.length && !meter.spent) {
          meter.spend();
          let data: JsonObject;
          try {
            data = await this.remote.replies(aid, cursor.nested_roots[index]!, options.priority ?? 4, options.signal);
          } catch (error) {
            if (!(error instanceof NotLoggedInError)) throw error;
            await this.onLoggedOut?.(options.signal);
            if (!pages.length && !nested.length) throw error;
            break;
          }
          nested.push({ root: cursor.nested_roots[index]!, page: data });
          index++;
        }
        cursor = new FullCursor('nested', cursor.offset, cursor.pages, cursor.part, cursor.nested_roots, index);
      }
    } finally {
      // 后续请求即使失败，也保全本轮已取得的响应，供离线重建恢复。
      if (pages.length || nested.length)
        await this.archive(text(video.bvid), fetchedAt, {
          fetched_at: utc(fetchedAt),
          type: 1,
          oid: aid,
          mode: 2,
          limit: null,
          logged_in: true,
          partial: false,
          capped,
          part: report.part,
          phase: start.phase,
          offset: start.offset,
          pages,
          nested,
        });
    }

    report.nested_pages = nested.length;
    report.nested_done = cursor.nested_index;
    report.nested_total = cursor.nested_roots.length;
    report.finished = cursor.phase === 'nested' && cursor.nested_index >= cursor.nested_roots.length;
    report.next = report.finished
      ? null
      : new FullCursor(
          cursor.phase,
          cursor.offset,
          cursor.pages,
          cursor.part + 1,
          cursor.nested_roots,
          cursor.nested_index,
        );

    const items = collectReplies(
      nested.map((entry) => optionalObject(entry.page)),
      null,
    );
    // 刚转入 NESTED 时主楼已入库，不再次计入本轮 seen/new。
    if (!(start.phase === 'main' && cursor.phase === 'nested')) items.unshift(...collectReplies(pages, null));

    const patch: SqlRow = {
      comment_fetched_at: dbTime(fetchedAt),
      comment_full_capped: Number(capped),
      comment_partial: 0,
    };
    if (report.total !== null) patch.comment_total = report.total;
    if (report.finished) patch.comment_full_fetched_at = dbTime(fetchedAt);
    const stored = this.repository.store(await prepareComments(items, this.clock.now()), this.clock.now(), aid, patch);
    report.seen += stored.seen;
    report.new += stored.new;
    return report;
  }

  private async timePages(aid: bigint, cursor: FullCursor, meter: BudgetMeter, priority: number, signal?: AbortSignal) {
    const pages: JsonObject[] = [];
    let offset = cursor.offset;
    while (true) {
      // MAIN 首次请求前不拦截预算，先尝试推进 cursor，再按剩余预算决定是否续页。
      meter.counter.requests++;
      const data = await this.remote.main(aid, offset, 2, priority, signal);
      pages.push(data);
      const following = nextOffset(data);
      // 游标不再推进也结束遍历，避免反复获取同一页。
      if (following === null || following === offset || !array(data.replies).length)
        return { pages, following: null, capped: false };
      // 2000 是跨续跑累计的主楼页数上限，触顶后仍进入有限的子楼补抓。
      if (cursor.pages + pages.length >= 2000) return { pages, following: null, capped: true };
      if (meter.spent) return { pages, following, capped: false };
      offset = following;
    }
  }

  private async archive(bvid: string, at: string, document: JsonObject): Promise<void> {
    await this.storage.appendZstd(this.storage.commentsPath(bvid, at), Buffer.from(stringifyJson(document)));
  }

  /** cursor 是本地主楼列表的偏移量，不是远端游标；排序切换后调用方须从头读取。 */
  async list(bvid: string, sort: CommentSort = 'hot', rawCursor?: string): Promise<JsonObject> {
    if (!isBvid(bvid)) throw new DomainError('invalid', 'invalid bvid');
    if (rawCursor && !/^\d+$/.test(rawCursor)) throw new DomainError('invalid', `bad cursor '${rawCursor}'`);
    const video = this.repository.videoByBvid(bvid);
    if (!video) throw new DomainError('not_found', 'unknown video');

    const offset = integer(rawCursor || 0),
      limit = 20,
      { rows, stored } = this.repository.topLevel(integer(video.aid), sort, offset, limit);

    return {
      aid: String(video.aid),
      bvid,
      sort,
      total: scalar(video.comment_total),
      stored,
      partial: video.comment_partial === null ? null : Boolean(video.comment_partial),
      fetched_at: video.comment_fetched_at ? fromDbTime(text(video.comment_fetched_at)) : null,
      full_fetched_at: video.comment_full_fetched_at ? fromDbTime(text(video.comment_full_fetched_at)) : null,
      full_capped: Boolean(video.comment_full_capped),
      items: await Promise.all(rows.slice(0, limit).map(commentJson)),
      next_cursor: rows.length > limit ? String(offset + BigInt(limit)) : null,
    };
  }
}
