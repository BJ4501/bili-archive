import Sqlite from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type SqlValue = null | string | number | bigint | Buffer;
export type SqlRow = Record<string, SqlValue>;
export type Parameters = readonly SqlValue[] | Record<string, SqlValue>;
export type Synchronous<T> = T extends PromiseLike<unknown> ? never : T;

/** 单连接同步事务不跨 await；IMMEDIATE 保证任务 claim 与去重的读改写原子性。 */
export class Database {
  readonly connection: Sqlite.Database;

  constructor(readonly path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.connection = new Sqlite(path, { timeout: 10_000 });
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

  write<T>(work: (db: Database) => T & Synchronous<T>): T {
    return this.transaction(work, 'immediate');
  }

  read<T>(work: (db: Database) => T & Synchronous<T>): T {
    return this.transaction(work, 'deferred');
  }

  close(): void {
    if (this.connection.open) this.connection.close();
  }
}
