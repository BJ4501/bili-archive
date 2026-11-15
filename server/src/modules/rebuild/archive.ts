import { readFileSync, readdirSync, statSync, type Dirent, type Stats } from 'node:fs';
import { basename, join } from 'node:path';
import { decompressSync, type Storage } from '../../infrastructure/storage/storage.js';
import { bv2av, isBvid } from '../../integrations/bilibili/identity.js';
import { array, integer, object, optionalObject, parseJson, text, type JsonObject } from '../../shared/json.js';
import { utc } from '../../shared/time.js';
import { snapshot, type Snapshot } from '../library/snapshot.js';

/** 已读取的元数据版本及同时间封面，cover 使用归档相对路径。 */
export interface RevisionFile {
  at: string;
  snapshot: Snapshot;
  cover: string | null;
}

export interface DanmakuFile {
  cid: bigint;
  at: string;
  kind: string;
  index: number;
  path: string;
}

/** 单视频的可恢复文件清单；弹幕和评论仅存路径，导入时逐个解压。 */
export interface VideoFiles {
  aid: bigint;
  bvid: string;
  revisions: RevisionFile[];
  tracks: JsonObject[];
  danmaku: DanmakuFile[];
  comments: { at: string; path: string }[];
}

/** 兼容一至六位小数的历史文件名时间戳，按 UTC 还原且保留微秒。 */
export function parseStamp(value: string): string {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{1,6})Z$/.exec(value);
  if (!match) throw new RangeError(`invalid archive timestamp '${value}'`);
  return utc(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.${match[7]}Z`);
}

/** 历史归档中的纯日期和无时区时间按 UTC 解释，不使用重建机器的本地时区。 */
export function archiveTime(value: string): string {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value;
  return utc(/(?:Z|[+-]\d{2}:\d{2})$/.test(date) ? date : `${date}+00:00`);
}

/** 仅供停服后的离线重建；逐文件同步解压可保留事务原子性，并限制峰值内存。 */
export class ArchiveReader {
  constructor(readonly storage: Storage) {}

  entries(path: string): Dirent[] {
    try {
      return readdirSync(this.storage.resolve(path), { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  stat(path: string): Stats | null {
    try {
      return statSync(this.storage.resolve(path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  bytes(path: string, compressed = false): Buffer {
    const content = readFileSync(this.storage.resolve(path));
    return compressed ? decompressSync(content) : content;
  }

  json(path: string, compressed = false): JsonObject {
    return object(parseJson(this.bytes(path, compressed).toString('utf8')));
  }

  /** 只识别 videos 分片目录下的合法 BV 目录，空筛选表示重建全部视频。 */
  videoDirs(only: readonly string[]): string[] {
    const root = join(this.storage.root, 'videos'),
      wanted = new Set(only),
      paths: string[] = [];
    for (const shard of this.entries(root).filter((entry) => entry.isDirectory()))
      for (const video of this.entries(join(root, shard.name)))
        if (video.isDirectory() && isBvid(video.name) && (!wanted.size || wanted.has(video.name)))
          paths.push(join(root, shard.name, video.name));
    return paths;
  }

  /** 版本和抓取文件按时间排序，恢复首次内容时不能以目录枚举顺序代替抓取顺序。 */
  scan(root: string): VideoFiles {
    const bvid = basename(root);
    const revisions = this.entries(join(root, 'revisions'))
      .filter((entry) => entry.name.endsWith('.json') && entry.isFile())
      .map((entry): RevisionFile => {
        const document = this.json(join(root, 'revisions', entry.name)),
          source = document.source === 'fav_list' ? 'fav_list' : 'view';
        const at = document.captured_at ? archiveTime(text(document.captured_at)) : parseStamp(entry.name.slice(0, -5));
        const cover = this.storage.coverPath(bvid, at);
        return {
          at,
          snapshot: snapshot(optionalObject(document.data), source === 'view' ? array(document.tags) : [], source),
          cover: this.stat(cover)?.isFile() ? this.storage.relative(cover) : null,
        };
      })
      .sort((a, b) => a.at.localeCompare(b.at));

    const tracks = this.entries(join(root, 'media'))
      .filter((entry) => entry.isDirectory() && /^p.*_/.test(entry.name))
      .flatMap((entry) => {
        const path = join(root, 'media', entry.name, 'tracks.json');
        return this.stat(path)?.isFile() ? [this.json(path)] : [];
      });

    const danmaku: DanmakuFile[] = [];
    for (const folder of this.entries(join(root, 'danmaku')).filter(
      (entry) => entry.isDirectory() && /^\d+$/.test(entry.name),
    ))
      for (const file of this.entries(join(root, 'danmaku', folder.name))) {
        const match = /^(\d{8}T\d{12}Z)\.(seg(\d+)\.pb|xml|history\.[\d-]+\.pb)\.zst$/.exec(file.name);
        if (match && file.isFile())
          danmaku.push({
            cid: integer(folder.name),
            at: parseStamp(match[1]!),
            kind: match[2]!,
            index: Number(match[3] ?? 0),
            path: join(root, 'danmaku', folder.name, file.name),
          });
      }
    danmaku.sort((a, b) => (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : a.at.localeCompare(b.at) || a.index - b.index));

    const comments = this.entries(join(root, 'comments'))
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json.zst'))
      .map((entry) => ({ at: parseStamp(entry.name.split('.')[0]!), path: join(root, 'comments', entry.name) }))
      .sort((a, b) => a.at.localeCompare(b.at));

    // 优先采用归档中的真实 aid，早期文件缺字段时才从 BV 号反解。
    const found =
      [...revisions]
        .reverse()
        .map((entry) => entry.snapshot.raw[entry.snapshot.source === 'view' ? 'aid' : 'id'])
        .find(Boolean) ?? tracks.map((document) => document.aid).find(Boolean);
    return { aid: found ? integer(found) : bv2av(bvid), bvid, revisions, tracks, danmaku, comments };
  }
}
