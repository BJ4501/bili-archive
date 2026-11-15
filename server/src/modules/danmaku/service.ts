import type { Logger } from 'pino';
import type { SqlRow } from '../../infrastructure/database/database.js';
import type { Storage } from '../../infrastructure/storage/storage.js';
import { DanmakuApi, DecodeError, segmentCount } from '../../integrations/bilibili/danmaku.js';
import { BiliApiError, TransportError } from '../../integrations/bilibili/errors.js';
import { BudgetMeter, BudgetSpent, DEFAULT_BUDGET, type Budget } from '../../jobs/budget.js';
import { DomainError } from '../../shared/errors.js';
import { integer, text, type JsonObject } from '../../shared/json.js';
import { addSeconds, optionalTime, utc, type Clock } from '../../shared/time.js';
import { roundEven } from '../../shared/numbers.js';
import { archiveHistoryDay } from './history-archive.js';
import { fromSegment, fromXml, type DanmakuRecord, type DanmakuSource } from './records.js';
import { danmakuJson, type DanmakuRepository, type PageTarget } from './repository.js';

/** 单个分 P 本次抓取的来源和新增统计，seen 按本次 dmid 去重。 */
export interface PageReport {
  cid: bigint;
  source: DanmakuSource;
  segments: number;
  seen: number;
  new: number;
}

export interface DanmakuReport {
  aid: bigint;
  pages: PageReport[];
  new: number;
}

/** 历史回填进度；预算耗尽时 finished 为 false，不当作抓取错误消耗重试次数。 */
export interface HistoryReport {
  aid: bigint;
  requests: number;
  days: number;
  new: number;
  finished: boolean;
}

const fallbackError = (error: unknown) =>
  error instanceof BiliApiError || error instanceof TransportError || error instanceof DecodeError;

function checkedDay(day: string): string {
  utc(`${day}T00:00:00Z`);
  return day;
}

function nextDay(day: string): string {
  return addSeconds(`${day}T00:00:00Z`, 86400).slice(0, 10);
}

function nextMonth(month: string): string {
  const day = new Date(`${month}-01T00:00:00Z`);
  day.setUTCMonth(day.getUTCMonth() + 1);
  return day.toISOString().slice(0, 7);
}

/** 原始段先归档再入库；回填按日提交 cursor，预算耗尽可从已提交日期继续。 */
export class DanmakuService {
  private readonly dayFormatter: Intl.DateTimeFormat;

  constructor(
    private readonly repository: DanmakuRepository,
    private readonly remote: DanmakuApi,
    private readonly storage: Storage,
    private readonly clock: Clock,
    private readonly logger: Logger,
    timezone: string,
  ) {
    this.dayFormatter = new Intl.DateTimeFormat('en', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  }

  async fetch(
    aid: bigint,
    options: { cids?: readonly bigint[]; priority?: number; signal?: AbortSignal } = {},
  ): Promise<DanmakuReport> {
    const report: DanmakuReport = { aid, pages: [], new: 0 };
    for (const target of this.repository.pageTargets(aid, options.cids)) {
      const page = await this.fetchPage(target, options.priority ?? 3, options.signal);
      report.pages.push(page);
      report.new += page.new;
    }
    return report;
  }

  /** 分段抓取的可预期失败整页回退 XML，已落盘的原始分段仍保留供重建。 */
  async fetchPage(target: PageTarget, priority: number, signal?: AbortSignal): Promise<PageReport> {
    const now = this.clock.now();
    let report: PageReport, records: DanmakuRecord[];

    try {
      ({ report, records } = await this.segments(target, now, priority, signal));
    } catch (error) {
      if (!fallbackError(error)) throw error;
      this.logger.info({ cid: target.cid, err: error }, 'seg.so failed, using XML');
      let content: Buffer;
      try {
        content = await this.remote.xml(target.cid, priority, signal);
        records = fromXml(content);
      } catch (fallback) {
        // XML 也不可用时保留最初的分段错误，取消等其他异常则直接上抛。
        if (fallbackError(fallback) || fallback instanceof SyntaxError) throw error;
        throw fallback;
      }
      await this.storage.appendZstd(this.storage.danmakuXmlPath(target.bvid, target.cid, now), content);
      report = { cid: target.cid, source: 'xml', segments: 1, seen: 0, new: 0 };
    }

    report.new = this.repository.merge(target.cid, records, report.source, this.clock.now());
    report.seen = new Set(records.map((record) => record.dmid)).size;
    return report;
  }

  private async segments(target: PageTarget, now: string, priority: number, signal?: AbortSignal) {
    const report: PageReport = { cid: target.cid, source: 'seg', segments: 0, seen: 0, new: 0 },
      records: DanmakuRecord[] = [];
    for (let index = 1; index <= segmentCount(target.duration); index++) {
      const segment = await this.remote.segment(target.aid, target.cid, index, priority, signal);
      if (segment.ended) break;
      await this.storage.appendZstd(this.storage.danmakuSegPath(target.bvid, target.cid, now, index), segment.content);
      records.push(...fromSegment(segment.content));
      report.segments = index;
    }
    return { report, records };
  }

  private localDay(value: string): string {
    const parts = Object.fromEntries(
      this.dayFormatter.formatToParts(new Date(value)).map((part) => [part.type, part.value]),
    );
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  /** 按配置时区确定起始日，结束日包含在范围内；预算耗尽后从已提交的日期续跑。 */
  async backfill(
    aid: bigint,
    until: string,
    options: { cids?: readonly bigint[]; priority?: number; budget?: Budget; signal?: AbortSignal } = {},
  ): Promise<HistoryReport> {
    checkedDay(until);
    const report: HistoryReport = { aid, requests: 0, days: 0, new: 0, finished: true };
    const meter = new BudgetMeter(options.budget ?? DEFAULT_BUDGET, this.clock, report);

    try {
      for (const target of this.repository.targets(aid, options.cids, true)) {
        const cid = integer(target.cid),
          start = this.localDay(optionalTime(target.pubdate || target.video_first_seen_at)!);
        let done = target.history_backfill_to ? checkedDay(text(target.history_backfill_to)) : null;
        const first = done === null ? start : [start, nextDay(done)].sort().at(-1)!;
        if (first > until) {
          this.repository.progress(cid, done ?? until, true, this.clock.now());
          continue;
        }

        for (let month = first.slice(0, 7); `${month}-01` <= until; month = nextMonth(month)) {
          meter.spend();
          const days = [...new Set(await this.remote.historyIndex(cid, month, options.priority ?? 4, options.signal))]
            .map(checkedDay)
            .sort();
          for (const day of days)
            if ((done === null || day > done) && day <= until) {
              meter.spend();
              const at = this.clock.now(),
                content = await this.remote.history(cid, day, options.priority ?? 4, options.signal);
              await archiveHistoryDay(this.storage, text(target.bvid), cid, at, day, content);
              report.new += this.repository.history(cid, day, fromSegment(content), this.clock.now());
              report.days++;
              done = day;
            }
          // 整月扫描结束即推进日期，即使当月没有弹幕，也不必在下轮重复查询空月份。
          done = [addSeconds(`${nextMonth(month)}-01T00:00:00Z`, -86400).slice(0, 10), until].sort()[0]!;
          this.repository.progress(cid, done, done >= until, this.clock.now());
        }
      }
    } catch (error) {
      if (!(error instanceof BudgetSpent)) throw error;
      report.finished = false;
    }
    return report;
  }

  /** 秒边界按 ties-to-even 转为毫秒，查询采用左闭右开区间。 */
  window(cid: bigint, from?: number, to?: number): { aid: bigint; rows: SqlRow[] } {
    const aid = this.repository.pageAid(cid);
    if (aid === null) throw new DomainError('not_found', 'unknown page');

    return {
      aid,
      rows: this.repository.window(
        cid,
        from === undefined ? undefined : roundEven(from * 1000),
        to === undefined ? undefined : roundEven(to * 1000),
      ),
    };
  }

  json(cid: bigint, from?: number, to?: number): JsonObject {
    const { aid, rows } = this.window(cid, from, to);
    return {
      cid: String(cid),
      aid: String(aid),
      from: from ?? null,
      to: to ?? null,
      count: rows.length,
      items: rows.map(danmakuJson),
    };
  }
}
