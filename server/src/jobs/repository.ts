import { jsonColumn } from '../infrastructure/database/codec.js';
import type { Database, SqlRow, SqlValue, Synchronous } from '../infrastructure/database/database.js';
import { integer, number, object, stringifyJson, text, type JsonObject } from '../shared/json.js';
import { dbTime, fromDbTime, optionalTime } from '../shared/time.js';
import type { ClaimOptions, JobFilter, JobRequest, JobStatus, JobView } from './types.js';

function view(row: SqlRow): JobView {
  return {
    id: integer(row.id),
    ...(typeof row.video_title === 'string' ? { video_title: row.video_title } : {}),
    ...(typeof row.video_bvid === 'string' ? { video_bvid: row.video_bvid } : {}),
    type: text(row.type),
    target: text(row.target),
    dedup_key: text(row.dedup_key),
    priority: number(row.priority),
    sort_key: integer(row.sort_key),
    payload: object(jsonColumn(row.payload_json) ?? {}),
    status: text(row.status) as JobStatus,
    attempts: number(row.attempts),
    next_run_at: fromDbTime(text(row.next_run_at)),
    lease_owner: row.lease_owner === null ? null : text(row.lease_owner),
    lease_expires_at: optionalTime(row.lease_expires_at),
    error: row.error === null ? null : text(row.error),
    created_at: fromDbTime(text(row.created_at)),
  };
}

type Patch = Partial<
  Pick<
    JobView,
    | 'priority'
    | 'sort_key'
    | 'payload'
    | 'status'
    | 'attempts'
    | 'next_run_at'
    | 'lease_owner'
    | 'lease_expires_at'
    | 'error'
  >
>;

const videoJoin = `LEFT JOIN video v ON v.aid=job.target AND job.type NOT IN ('folder_sync','subscription_sync')
 LEFT JOIN video_revision r ON r.id=(SELECT max(id) FROM video_revision WHERE aid=v.aid)`;

function filters(filter: JobFilter): { sql: string; values: SqlValue[] } {
  const where: string[] = [],
    values: SqlValue[] = [];
  if (filter.statuses?.length) {
    where.push(`status IN (${filter.statuses.map(() => '?').join(',')})`);
    values.push(...filter.statuses);
  }
  if (filter.priority !== undefined) {
    where.push('priority=?');
    values.push(filter.priority);
  }
  if (filter.job_type) {
    where.push('type=?');
    values.push(filter.job_type);
  }

  if (filter.q) {
    where.push(
      `(instr(lower(v.bvid),lower(?)) OR instr(lower(r.title),lower(?)) OR instr(lower(job.target),lower(?)) OR CAST(job.id AS TEXT)=?)`,
    );
    values.push(filter.q, filter.q, filter.q, filter.q.replace(/^#/, ''));
  }
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', values };
}

/** 任务持久化层；筛选和更新由队列在短事务内组合，不在数据库事务中执行处理器。 */
export class JobRepository {
  constructor(private readonly db: Database) {}

  transaction<T>(work: () => T & Synchronous<T>): T {
    return this.db.write<T>(work);
  }

  get(id: bigint): JobView | null {
    const row = this.db.get('SELECT * FROM job WHERE id=?', [id]);
    return row ? view(row) : null;
  }

  active(key: string): JobView | null {
    const row = this.db.get("SELECT * FROM job WHERE dedup_key=? AND status IN ('queued','running')", [key]);
    return row ? view(row) : null;
  }

  /** 按状态和 owner 判断当前归属；租约时间由回收流程处理，不在此隐式改变任务状态。 */
  owned(id: bigint, owner: string): JobView | null {
    const row = this.get(id);
    return row?.status === 'running' && row.lease_owner === owner ? row : null;
  }

  create(request: JobRequest, key: string, now: string): JobView {
    const result = this.db.run(
      `INSERT INTO job
      (type,target,dedup_key,priority,sort_key,payload_json,status,attempts,next_run_at,created_at)
      VALUES (?,?,?,?,?,?,'queued',0,?,?)`,
      [
        request.type,
        request.target,
        key,
        request.priority,
        request.sort_key ?? 0,
        stringifyJson(request.payload ?? {}),
        dbTime(request.run_at ?? now),
        dbTime(now),
      ],
    );
    return this.get(integer(result.lastInsertRowid))!;
  }

  update(id: bigint, patch: Patch): JobView {
    const fields: string[] = [],
      values: SqlValue[] = [];
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      fields.push(`${key === 'payload' ? 'payload_json' : key}=?`);
      values.push(
        key === 'payload'
          ? stringifyJson(value)
          : ['next_run_at', 'lease_expires_at'].includes(key) && value !== null
            ? dbTime(String(value))
            : (value as SqlValue),
      );
    }

    this.db.run(`UPDATE job SET ${fields.join(',')} WHERE id=?`, [...values, id]);
    return this.get(id)!;
  }

  /** priorities 空数组表示不选任何任务，空排除列表则不加限制。 */
  due(now: string, options: ClaimOptions): JobView[] {
    const where = ["status='queued'", 'next_run_at<=?'],
      values: SqlValue[] = [dbTime(now)];
    for (const [name, items, excluded] of [
      ['priority', options.priorities, false],
      ['priority', options.exclude_priorities, true],
      ['type', options.exclude_types, true],
    ] as const) {
      if (items === undefined || (excluded && !items.length)) continue;
      where.push(items.length ? `${name} ${excluded ? 'NOT IN' : 'IN'} (${items.map(() => '?').join(',')})` : '0');
      values.push(...items);
    }

    return this.db
      .all(
        `SELECT * FROM job WHERE ${where.join(' AND ')}
      ORDER BY priority,sort_key,next_run_at,id LIMIT ?`,
        [...values, options.limit ?? 1],
      )
      .map(view);
  }

  expired(now: string, all: boolean): JobView[] {
    return this.db
      .all(`SELECT * FROM job WHERE status='running'${all ? '' : ' AND lease_expires_at<?'}`, all ? [] : [dbTime(now)])
      .map(view);
  }

  list(filter: JobFilter = {}): JobView[] {
    const { sql, values } = filters(filter);
    return this.db
      .all(
        `SELECT job.* ${filter.include_video ? ',v.bvid AS video_bvid,r.title AS video_title' : ''}
 FROM job ${filter.include_video || filter.q ? videoJoin : ''} ${sql}
 ORDER BY priority,sort_key,next_run_at,job.id LIMIT ? OFFSET ?`,
        [...values, filter.limit ?? 100, filter.offset ?? 0],
      )
      .map(view);
  }

  count(filter: JobFilter = {}): number {
    const { sql, values } = filters(filter);
    return number(this.db.get(`SELECT count(*) AS count FROM job ${filter.q ? videoJoin : ''} ${sql}`, values)?.count);
  }

  counts(): JsonObject {
    const result: JsonObject = {};
    for (const row of this.db.all('SELECT priority,status,count(*) AS count FROM job GROUP BY priority,status')) {
      const key = String(row.priority),
        value = (result[key] as JsonObject) ?? {};
      value[text(row.status)] = number(row.count);
      result[key] = value;
    }
    return result;
  }

  /** 只返回排队任务的最早到期时间，不代表运行时门控已经允许执行。 */
  nextDue(exclude: readonly number[] = []): string | null {
    return optionalTime(
      this.db.get(
        `SELECT min(next_run_at) AS due FROM job WHERE status='queued'
      ${exclude.length ? `AND priority NOT IN (${exclude.map(() => '?').join(',')})` : ''}`,
        [...exclude],
      )?.due,
    );
  }
}
