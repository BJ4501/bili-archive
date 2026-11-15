import { compress as encodeZstd, decompress as decodeZstd } from '@mongodb-js/zstd';
import { readlinkSync, realpathSync } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { stringifyJson, type JsonValue } from '../../shared/json.js';
import { stamp, type Moment } from '../../shared/time.js';

// 归档统一使用 Zstd 10 级，同步与异步实现保持相同的压缩设置。
export const compress = (content: Buffer): Promise<Buffer> => encodeZstd(content, 10);
export const decompress = (content: Buffer): Promise<Buffer> => decodeZstd(content);
export const decompressSync = (content: Buffer): Buffer => zstdDecompressSync(content);
export const compressSync = (content: Buffer): Buffer =>
  zstdCompressSync(content, { params: { [constants.ZSTD_c_compressionLevel]: 10 } });

// 新归档路径允许尚不存在，但已有父目录和悬空符号链接仍需解析，不能借此越过数据根目录。
function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(path) === path) throw error;

    let link: string | undefined;
    try {
      link = readlinkSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    return link === undefined
      ? join(canonical(dirname(path)), basename(path))
      : canonical(resolve(dirname(path), link));
  }
}

/** 仅路径不存在时返回 false；权限等文件系统错误不能伪装成缺失。 */
export async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * 归档路径及同卷原子写入；追加型快照不得覆盖已有文件。
 * 拼接方法接受可信标识符，外部路径必须另经 resolve 校验。
 */
export class Storage {
  readonly root: string;
  readonly #pending = new Map<string, Promise<void>>();

  constructor(root: string) {
    this.root = resolve(root);
  }

  get tmpDir(): string {
    return join(this.root, 'tmp');
  }

  get exportDir(): string {
    return join(this.tmpDir, 'export');
  }

  get coverCacheDir(): string {
    return join(this.tmpDir, 'covers');
  }

  /** 按 BV 号末两位分片，避免所有视频目录集中在同一级。 */
  videoDir(bvid: string): string {
    return join(this.root, 'videos', bvid.slice(-2), bvid);
  }

  revisionPath(bvid: string, at: Moment): string {
    return join(this.videoDir(bvid), 'revisions', `${stamp(at)}.json`);
  }

  coverPath(bvid: string, at: Moment): string {
    return join(this.videoDir(bvid), `cover_${stamp(at)}.jpg`);
  }

  /** 分 P 编号补齐以便目录排序，cid 区分同一分 P 的不同媒体版本。 */
  mediaDir(bvid: string, page: number, cid: string | bigint): string {
    return join(this.videoDir(bvid), 'media', `p${String(page).padStart(4, '0')}_${cid}`);
  }

  trackPath(bvid: string, page: number, cid: string | bigint, kind: string, id: number, codecid: number): string {
    return join(this.mediaDir(bvid, page, cid), `${kind}_${id}_${codecid}.m4s`);
  }

  tracksJsonPath(bvid: string, page: number, cid: string | bigint): string {
    return join(this.mediaDir(bvid, page, cid), 'tracks.json');
  }

  subtitleDir(bvid: string): string {
    return join(this.videoDir(bvid), 'subtitles');
  }

  subtitlePath(bvid: string, cid: string | bigint, language: string, extension: string): string {
    return join(this.subtitleDir(bvid), `${cid}.${language}.${extension}`);
  }

  danmakuDir(bvid: string, cid: string | bigint): string {
    return join(this.videoDir(bvid), 'danmaku', String(cid));
  }

  danmakuSegPath(bvid: string, cid: string | bigint, at: Moment, index: number): string {
    return join(this.danmakuDir(bvid, cid), `${stamp(at)}.seg${index}.pb.zst`);
  }

  danmakuHistoryPath(bvid: string, cid: string | bigint, at: Moment, day: string): string {
    return join(this.danmakuDir(bvid, cid), `${stamp(at)}.history.${day}.pb.zst`);
  }

  danmakuHistoryMonthPath(bvid: string, cid: string | bigint, at: Moment, month: string): string {
    // 允许复用已有快照的紧凑时间前缀，不把文件名时间串再次当作日期解析。
    const prefix = typeof at === 'string' && /^\d{8}T\d{12}Z$/.test(at) ? at : stamp(at);
    return join(this.danmakuDir(bvid, cid), `${prefix}.history.${month}.pb.zst`);
  }

  danmakuXmlPath(bvid: string, cid: string | bigint, at: Moment): string {
    return join(this.danmakuDir(bvid, cid), `${stamp(at)}.xml.zst`);
  }

  commentsPath(bvid: string, at: Moment): string {
    return join(this.videoDir(bvid), 'comments', `${stamp(at)}.json.zst`);
  }

  downloadDir(cid: string | bigint): string {
    return join(this.tmpDir, 'download', String(cid));
  }

  coverCachePath(bvid: string, width: number): string {
    return join(this.coverCacheDir, `${bvid}_${width}.jpg`);
  }

  avatarPath(mid: string | bigint): string {
    return join(this.root, 'avatars', `${mid}.jpg`);
  }

  /** 转为统一使用 / 分隔的归档相对路径，写入数据库前再次校验边界。 */
  relative(path: string): string {
    const result = relative(canonical(this.root), canonical(resolve(path)))
      .split(sep)
      .join('/');
    this.resolve(result);
    return result;
  }

  /** 校验符号链接解析后的目标；越界抛出 RangeError，文件系统错误直接上抛。 */
  resolve(path: string): string {
    const root = canonical(this.root),
      target = canonical(resolve(this.root, path));
    if (target !== root && !target.startsWith(`${root}${sep}`)) throw new RangeError('path escapes archive');
    return target;
  }

  /** 目标须已校验且与源文件同卷，依赖 rename 原子切换最终文件。 */
  async moveIntoPlace(source: string, destination: string): Promise<void> {
    await mkdir(dirname(destination), { recursive: true });
    await rename(source, destination);
  }

  /** 完整写入临时文件后替换目标；允许覆盖，失败时清理本次临时目录。 */
  async writeBytes(path: string, content: Buffer | string): Promise<void> {
    await mkdir(this.tmpDir, { recursive: true });
    const temporary = await mkdtemp(join(this.tmpDir, '.write-'));

    try {
      const source = join(temporary, 'content');
      await writeFile(source, content);
      await this.moveIntoPlace(source, path);
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }

  async writeJson(path: string, value: JsonValue): Promise<void> {
    await this.writeBytes(path, stringifyJson(value, 1));
  }

  async readZstd(path: string): Promise<Buffer> {
    return decompress(await readFile(path));
  }

  /** 创建新的压缩快照，不合并已有内容；目标已存在时抛出 EEXIST。 */
  async appendZstd(path: string, content: Buffer): Promise<void> {
    const compressed = await compress(content);

    // 压缩在锁外完成，同一路径只在当前 Storage 实例内串行检查和写入。
    const preceding = this.#pending.get(path);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.#pending.set(path, pending);
    await preceding;

    try {
      if (await exists(path)) {
        throw Object.assign(new Error(`archive already exists: ${path}`), { code: 'EEXIST' });
      }

      await this.writeBytes(path, compressed);
    } finally {
      release();
      // 后继写入可能已替换队尾，当前完成时不能删除其等待状态。
      if (this.#pending.get(path) === pending) this.#pending.delete(path);
    }
  }
}
