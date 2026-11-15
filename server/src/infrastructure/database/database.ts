import Sqlite from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type SqlValue = null | string | number | bigint | Buffer;
export type SqlRow = Record<string, SqlValue>;
export type Parameters = readonly SqlValue[] | Record<string, SqlValue>;

/** 编译期排除异步回调，事务执行时还会检查绕过类型约束的 thenable。 */
export type Synchronous<T> = T extends PromiseLike<unknown> ? never : T;

/** 单连接同步事务不跨 await；IMMEDIATE 保证任务 claim 与去重的读改写原子性。 */
export class Database {
  readonly connection: Sqlite.Database;

  constructor(readonly path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });

    this.connection = new Sqlite(path, { timeout: 10_000 });
    // SQLite 的 64 位整数统一读为 bigint，避免 aid、cid 等标识符丢失精度。
    this.connection.defaultSafeIntegers(true);
    this.connection.pragma('journal_mode = WAL');
    this.connection.pragma('foreign_keys = ON');
    this.connection.pragma('busy_timeout = 10000');
    this.connection.pragma('synchronous = NORMAL');
  }

  exec(sql: string): void {
    this.connection.exec(sql);
  }

  get<T = SqlRow>(sql: string, parameters: Parameters = []): T | undefined {
    const statement = this.connection.prepare(sql);
    return (Array.isArray(parameters) ? statement.get(...parameters) : statement.get(parameters)) as T | undefined;
  }

  all<T = SqlRow>(sql: string, parameters: Parameters = []): T[] {
    const statement = this.connection.prepare(sql);
    return (Array.isArray(parameters) ? statement.all(...parameters) : statement.all(parameters)) as T[];
  }

  run(sql: string, parameters: Parameters = []): Sqlite.RunResult {
    const statement = this.connection.prepare(sql);
    return Array.isArray(parameters) ? statement.run(...parameters) : statement.run(parameters);
  }

  private transaction<T>(work: (db: Database) => T, mode: 'immediate' | 'deferred'): T {
    const transaction = this.connection.transaction(() => {
      const result = work(this);
      // 拒绝异步结果，不能让事务在回调的异步操作完成前被误判为成功。
      if (
        result !== null &&
        (typeof result === 'object' || typeof result === 'function') &&
        'then' in result &&
        typeof result.then === 'function'
      ) {
        throw new TypeError('SQLite transactions must be synchronous');
      }

      return result;
    });

    return transaction[mode]();
  }

  /** 进入时取得写锁，使读取后更新保持原子性；同步异常回滚整次事务。 */
  write<T>(work: (db: Database) => T & Synchronous<T>): T {
    return this.transaction(work, 'immediate');
  }

  /** 使用 DEFERRED 事务读取一致快照，避免只读操作提前持有写锁。 */
  read<T>(work: (db: Database) => T & Synchronous<T>): T {
    return this.transaction(work, 'deferred');
  }

  close(): void {
    if (this.connection.open) this.connection.close();
  }
}
