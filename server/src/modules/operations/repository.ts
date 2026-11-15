import type { Database, SqlValue } from '../../infrastructure/database/database.js';
import { jsonColumn, scalar } from '../../infrastructure/database/codec.js';
import { object, stringifyJson, text, type JsonObject } from '../../shared/json.js';
import { addSeconds, apiTime, dbTime } from '../../shared/time.js';
import { ARCHIVE_STATUSES, REMOTE_STATUSES } from '../library/types.js';

/** 本地运维聚合与历史采样，历史缺项保留 null，不补写虚构的零值。 */
export class OperationsRepository {
  constructor(private readonly db: Database) {}

  available(): boolean {
    return this.db.get('SELECT 1') !== undefined;
  }

  /** counts 为 false 时省去大表的全量计数，仍返回媒体总量和视频状态分组。 */
  library(counts = true): JsonObject {
    const media = this.db.get('SELECT coalesce(sum(size),0) AS media_bytes,count(*) AS tracks FROM media_track')!;
    const grouped = (field: string, defaults: readonly string[]) => ({
      ...Object.fromEntries(defaults.map((name) => [name, 0])),
      ...Object.fromEntries(
        this.db
          .all(`SELECT ${field},count(*) AS count FROM video GROUP BY ${field}`)
          .map((row) => [text(row[field]), scalar(row.count)]),
      ),
    });
    return {
      media_bytes: scalar(media.media_bytes),
      tracks: scalar(media.tracks),
      archive_status: grouped('archive_status', ARCHIVE_STATUSES),
      remote_status: grouped('remote_status', REMOTE_STATUSES),
      ...(counts
        ? Object.fromEntries(
            [
              ['videos', 'video'],
              ['pages', 'page'],
              ['danmaku', 'danmaku'],
              ['comments', 'comment'],
            ].map(([key, table]) => [key, scalar(this.db.get(`SELECT count(*) AS count FROM ${table}`)!.count)]),
          )
        : {}),
    };
  }

  /** 同一采样时刻幂等覆盖，并在同一事务内保留最近 180 天的历史。 */
  record(now: string, payload: JsonObject): void {
    this.db.write(() => {
      this.db.run(
        'INSERT INTO ops_metric_snapshot(captured_at,payload_json) VALUES(?,?) ON CONFLICT(captured_at) DO UPDATE SET payload_json=excluded.payload_json',
        [dbTime(now), stringifyJson(payload)],
      );
      this.db.run('DELETE FROM ops_metric_snapshot WHERE captured_at<?', [dbTime(addSeconds(now, -180 * 86400))]);
    });
  }

  /** 指标路径只拆第一个点，接口名中后续的点属于键名，不递归访问对象。 */
  series(metrics: readonly string[], since?: string, until?: string): JsonObject[] {
    const where: string[] = [],
      values: SqlValue[] = [];
    if (since) {
      where.push('captured_at>=?');
      values.push(dbTime(since));
    }
    if (until) {
      where.push('captured_at<=?');
      values.push(dbTime(until));
    }

    return this.db
      .all(
        `SELECT * FROM ops_metric_snapshot ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY captured_at`,
        values,
      )
      .map((row) => {
        const payload = object(jsonColumn(row.payload_json));
        return {
          captured_at: apiTime(row.captured_at),
          values: Object.fromEntries(
            metrics.map((metric) => {
              const index = metric.indexOf('.'),
                key = index < 0 ? metric : metric.slice(0, index),
                rest = index < 0 ? '' : metric.slice(index + 1);
              const value = payload[key];
              return [
                metric,
                rest && value && typeof value === 'object' && !Array.isArray(value)
                  ? (value[rest] ?? null)
                  : (value ?? null),
              ];
            }),
          ),
        };
      });
  }
}
