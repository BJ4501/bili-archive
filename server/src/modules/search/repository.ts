import type { Database, SqlRow, SqlValue } from '../../infrastructure/database/database.js';
import { integer } from '../../shared/json.js';

export interface SearchQuery {
  q: string;
  type: 'danmaku' | 'comment';
  page: number;
  page_size: number;
  bvid?: string;
}

/** 三个 Unicode 字符起走 trigram，短词按字面 LIKE 匹配；总数统计最多读取 1001 行。 */
export class SearchRepository {
  constructor(private readonly db: Database) {}

  search(query: SearchQuery): { rows: SqlRow[]; total: number } {
    const danmaku = query.type === 'danmaku',
      table = danmaku ? 'danmaku' : 'comment',
      alias = danmaku ? 'd' : 'c',
      key = danmaku ? 'dmid' : 'rpid';
    const args: SqlValue[] = [],
      where: string[] = danmaku ? [] : ['c.type=1'];

    if ([...query.q].length >= 3) {
      where.push(`${alias}.${key} IN (SELECT rowid FROM ${table}_fts WHERE ${table}_fts MATCH ?)`);
      args.push(`"${query.q.replaceAll('"', '""')}"`);
    } else {
      // 短词的 %、_ 和转义符按字面匹配，不能让搜索内容改变 LIKE 的通配语义。
      where.push(`${alias}.content LIKE ? ESCAPE '/'`);
      args.push(`%${query.q.replaceAll('/', '//').replaceAll('%', '/%').replaceAll('_', '/_')}%`);
    }

    if (query.bvid) {
      where.push('v.bvid=?');
      args.push(query.bvid);
    }

    const joins = danmaku
      ? 'danmaku d JOIN page p ON p.cid=d.cid JOIN video v ON v.aid=p.aid'
      : 'comment c JOIN video v ON v.aid=c.oid LEFT JOIN bili_user u ON u.mid=c.mid';
    const source = `FROM ${joins} WHERE ${where.join(' AND ')}`;
    const fields = danmaku ? 'd.*,p.page_no,v.aid,v.bvid' : 'c.*,u.uname,v.bvid';

    return {
      // 多读一条区分恰好 1000 条与超过上限，只限制计数成本，不截断分页查询本身。
      total: Number(integer(this.db.get(`SELECT count(*) AS count FROM (SELECT 1 ${source} LIMIT 1001)`, args)!.count)),
      rows: this.db.all(
        `SELECT ${fields},(SELECT r.title FROM video_revision r WHERE r.aid=v.aid ORDER BY r.id DESC LIMIT 1) AS video_title
        ${source} ORDER BY ${alias}.ctime DESC,${alias}.${key} DESC LIMIT ? OFFSET ?`,
        [...args, query.page_size, (query.page - 1) * query.page_size],
      ),
    };
  }
}
