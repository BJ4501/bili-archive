import { parseLevel, readLogs } from '../../infrastructure/logging/read.js';
import type { BiliClient } from '../../integrations/bilibili/client.js';
import type { DiskGuard } from '../../jobs/gates.js';
import type { JobOutcomes } from '../../jobs/outcomes.js';
import type { JobQueue } from '../../jobs/queue.js';
import { JOB_STATUSES } from '../../jobs/types.js';
import { DomainError } from '../../shared/errors.js';
import { number, object, optionalObject, type JsonObject } from '../../shared/json.js';
import { fromEpoch, type Clock } from '../../shared/time.js';
import { moment } from '../library/service.js';
import { renderMetrics } from './metrics.js';
import type { OperationsRepository } from './repository.js';

const SCALARS = new Set(['videos', 'danmaku', 'comments', 'media_bytes', 'disk_free_bytes']);
const GROUPS = new Set(['queue_by_priority', 'endpoint_success']);

// 仅接受固定标量或分组，分组子键可以缺失，由历史查询返回 null。
function metricsList(raw: string): string[] {
  const paths = [
    ...new Set(
      raw
        .split(',')
        .map((path) => path.trim())
        .filter(Boolean),
    ),
  ];
  if (!paths.length) throw new DomainError('invalid', 'metrics is required');

  for (const path of paths) {
    const index = path.indexOf('.'),
      head = index < 0 ? path : path.slice(0, index),
      rest = index < 0 ? '' : path.slice(index + 1);
    if (!((SCALARS.has(head) && !rest) || (GROUPS.has(head) && (rest || path === head))))
      throw new DomainError('invalid', `unknown metric '${path}'`);
  }

  return paths;
}

/** 管理指标、历史曲线和日志只读取本地状态；Worker 与告警通过只读回调隔离。 */
export class OperationsService {
  constructor(
    private readonly repository: OperationsRepository,
    private readonly queue: JobQueue,
    private readonly client: BiliClient,
    private readonly outcomes: JobOutcomes,
    private readonly disk: DiskGuard,
    private readonly clock: Clock,
    private readonly logDir: string,
    private readonly version: string,
    private readonly worker: () => JsonObject | null,
    private readonly alerts: () => JsonObject[],
  ) {}

  private queueStats(): JsonObject {
    const counts = this.queue.counts();
    return Object.fromEntries(
      [0, 1, 2, 3, 4].map((priority) => [
        String(priority),
        {
          ...Object.fromEntries(JOB_STATUSES.map((status) => [status, 0])),
          ...optionalObject(counts[String(priority)]),
        },
      ]),
    );
  }

  stats(): JsonObject {
    const { media_bytes, ...library } = this.repository.library();
    return {
      storage: { media_bytes: media_bytes!, disk: this.disk.snapshot() },
      library,
      queue: { by_priority: this.queueStats(), worker: this.worker() },
      jobs: this.outcomes.snapshot(),
      endpoints: this.client.stats.snapshot(),
      circuit: this.client.breaker.status(),
      rate_limit: { rps: this.client.limiter.rate, waiting: this.client.limiter.waiting },
      alerts: this.alerts(),
    };
  }

  /** 保存当前快照；队列深度只计排队和运行中的任务，不累加已结算任务。 */
  record(): JsonObject {
    const library = this.repository.library(),
      disk = this.disk.snapshot(),
      counts = this.queueStats(),
      endpoints = this.client.stats.snapshot();
    const payload: JsonObject = {
      videos: library.videos!,
      danmaku: library.danmaku!,
      comments: library.comments!,
      media_bytes: library.media_bytes!,
      disk_free_bytes: disk.free!,
      queue_by_priority: Object.fromEntries(
        Object.entries(counts).map(([priority, statuses]) => {
          const row = object(statuses);
          return [priority, number(row.queued) + number(row.running)];
        }),
      ),
      endpoint_success: Object.fromEntries(
        Object.entries(endpoints).map(([name, value]) => [name, object(value).success_rate!]),
      ),
    };
    this.repository.record(this.clock.now(), payload);
    return payload;
  }

  series(metrics: string, start?: string, end?: string): JsonObject {
    const paths = metricsList(metrics);
    return { metrics: paths, items: this.repository.series(paths, moment(start), moment(end)) };
  }

  /** 日志起点兼容带小数的 Unix 秒及日期时间；参数错误转为业务校验错误。 */
  async logs(level: string, since: string | undefined, limit: number): Promise<JsonObject> {
    let parsed: string | undefined;
    try {
      parsed = since && /^\d+(?:\.\d*)?$/.test(since) ? fromEpoch(Number(since)) : moment(since);
    } catch {
      throw new DomainError('invalid', `bad since '${since}'`);
    }

    try {
      return { items: await readLogs(this.logDir, parseLevel(level), parsed, limit) };
    } catch (error) {
      if (error instanceof RangeError) throw new DomainError('invalid', error.message);
      throw error;
    }
  }

  /** 抓取指标时省去弹幕和评论大表计数，不额外创建历史采样。 */
  metrics(): string {
    return renderMetrics(
      this.version,
      this.outcomes.snapshot(),
      this.queueStats(),
      this.client.stats.snapshot(),
      this.client.breaker.status(),
      this.repository.library(false),
      this.disk.snapshot(),
    );
  }
}
