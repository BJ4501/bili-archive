import type { Database, SqlValue } from '../../infrastructure/database/database.js';
import { jsonColumn, scalar } from '../../infrastructure/database/codec.js';
import { object, stringifyJson, text, type JsonObject } from '../../shared/json.js';
import { addSeconds, apiTime, dbTime } from '../../shared/time.js';
import { ARCHIVE_STATUSES, REMOTE_STATUSES } from '../library/types.js';

export class OperationsRepository {
  constructor(private readonly db: Database) {}
  available(): boolean {
    return this.db.get('SELECT 1') !== undefined;
  }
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
  record(now: string, payload: JsonObject): void {
    this.db.write(() => {
      this.db.run(
        'INSERT INTO ops_metric_snapshot(captured_at,payload_json) VALUES(?,?) ON CONFLICT(captured_at) DO UPDATE SET payload_json=excluded.payload_json',
        [dbTime(now), stringifyJson(payload)],
      );
      this.db.run('DELETE FROM ops_metric_snapshot WHERE captured_at<?', [dbTime(addSeconds(now, -180 * 86400))]);
    });
  }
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
