import { basename, join, resolve } from 'node:path';
import type { Logger } from 'pino';
import type { Storage } from '../../infrastructure/storage/storage.js';
import { parseTrack } from '../../integrations/bilibili/streams.js';
import { array, integer, number, object, optionalObject, text } from '../../shared/json.js';
import type { Clock } from '../../shared/time.js';
import type { CommentIndex } from '../comments/index-service.js';
import { collectReplies } from '../comments/records.js';
import type { DanmakuIndex } from '../danmaku/index-service.js';
import { ArchiveReader, archiveTime, type VideoFiles } from './archive.js';
import type { RebuildRepository } from './repository.js';

const emptyReport = () => ({
  videos: 0,
  revisions: 0,
  pages: 0,
  tracks: 0,
  danmaku_files: 0,
  danmaku_new: 0,
  comment_files: 0,
  comments_new: 0,
  avatars: 0,
  excluded: [] as string[],
  errors: [] as string[],
});

/** 仅累计已提交视频的恢复数量，坏归档和排除视频另行列出。 */
export type RebuildReport = ReturnType<typeof emptyReport>;

const COUNTS = [
  'videos',
  'revisions',
  'pages',
  'tracks',
  'danmaku_files',
  'danmaku_new',
  'comment_files',
  'comments_new',
  'avatars',
] as const;

/** 必须停服运行；每个视频独立回滚，重复执行不重复插入，坏归档不阻塞其他视频。 */
export class IndexRebuilder {
  private readonly reader: ArchiveReader;

  constructor(
    private readonly repository: RebuildRepository,
    private readonly storage: Storage,
    private readonly danmaku: DanmakuIndex,
    private readonly comments: CommentIndex,
    private readonly clock: Clock,
    private readonly logger: Logger,
  ) {
    this.reader = new ArchiveReader(storage);
  }

  /** 每视频同步事务内逐文件导入；单视频失败记入报告，其他视频继续恢复。 */
  run(only: readonly string[] = []): RebuildReport {
    const report = emptyReport(),
      now = this.clock.now();
    for (const root of this.reader.videoDirs(only)) {
      try {
        const files = this.reader.scan(root),
          delta = emptyReport();
        this.repository.transaction(() => {
          if (this.repository.excluded(files.aid)) {
            delta.excluded.push(files.bvid);
            return;
          }

          this.repository.ensureVideo(files, now);
          delta.revisions = this.repository.revisions(files.aid, files.revisions);
          delta.pages = this.repository.pages(files, now);
          this.tracks(files, now, delta);

          for (const file of files.danmaku) {
            if (!this.danmaku.hasPage(file.cid)) {
              delta.errors.push(`${files.bvid}: danmaku for unknown cid ${file.cid}`);
              continue;
            }
            delta.danmaku_new += this.danmaku.restore(
              file.cid,
              this.reader.bytes(file.path, true),
              file.kind === 'xml' ? 'xml' : file.kind.startsWith('history') ? 'history' : 'seg',
              file.at,
            );
            delta.danmaku_files++;
          }

          for (const file of files.comments) {
            const document = this.reader.json(file.path, true),
              pages = array(document.pages).map(object);
            const items = [
              ...collectReplies(pages, document.limit === null ? null : number(document.limit, 200)),
              ...collectReplies(
                array(document.nested).map((value) => optionalObject(object(value).page)),
                null,
              ),
            ];
            delta.comments_new += this.comments.restore(items, file.at);
            this.repository.comments(files.aid, document, file.at);
            delta.comment_files++;
          }

          this.repository.finish(files, now);
          delta.videos++;
        });
        // 事务成功后才合并统计，不能把已回滚的插入算进重建结果。
        for (const key of COUNTS) report[key] += delta[key];
        report.excluded.push(...delta.excluded);
        report.errors.push(...delta.errors);
      } catch (error) {
        this.logger.error({ err: error, bvid: basename(root) }, 'rebuild failed');
        report.errors.push(
          `${basename(root)}: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`,
        );
      }
    }

    this.repository.transaction(() => {
      for (const file of this.reader.entries(join(this.storage.root, 'avatars'))) {
        const match = /^(\d+)\.jpg$/.exec(file.name);
        if (match && file.isFile()) {
          this.repository.avatar(
            integer(match[1]),
            this.storage.relative(join(this.storage.root, 'avatars', file.name)),
          );
          report.avatars++;
        }
      }
    });
    return report;
  }

  /** 只登记实际存在的媒体，体积取文件系统值；清单中的路径仍须通过归档根目录校验。 */
  private tracks(files: VideoFiles, now: string, report: RebuildReport): void {
    for (const document of files.tracks) {
      const cid = integer(document.cid),
        folder = this.storage.mediaDir(files.bvid, number(document.page_no || 1), cid);
      for (const value of array(document.tracks)) {
        const entry = object(value),
          path = resolve(folder, text(entry.file)),
          relative = this.storage.relative(path);
        if (this.repository.hasTrack(relative)) continue;

        const info = this.reader.stat(path);
        if (!info?.isFile()) continue;
        if (entry.kind !== 'video' && entry.kind !== 'audio') throw new TypeError('invalid track kind');

        this.repository.track(
          cid,
          parseTrack(entry.kind, entry.description),
          relative,
          BigInt(info.size),
          entry.captured_at ? archiveTime(text(entry.captured_at)) : now,
          entry.is_primary === undefined ? true : Boolean(entry.is_primary),
        );
        report.tracks++;
      }
    }
  }
}
