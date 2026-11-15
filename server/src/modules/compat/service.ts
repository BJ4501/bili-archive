import { readFile, readdir, stat } from 'node:fs/promises';
import type { Settings } from '../../config/settings.js';
import type { SqlRow } from '../../infrastructure/database/database.js';
import { scalar } from '../../infrastructure/database/codec.js';
import type { Storage } from '../../infrastructure/storage/storage.js';
import { encodeSegment, segmentCount } from '../../integrations/bilibili/danmaku.js';
import { isBvid } from '../../integrations/bilibili/identity.js';
import { DomainError } from '../../shared/errors.js';
import { integer, number, stringifyJson, text, type JsonObject } from '../../shared/json.js';
import { epoch, optionalTime, type Clock } from '../../shared/time.js';
import type { AuthService } from '../auth/service.js';
import { safeLanguage, vttToBcc } from '../download/subtitles.js';
import type { LibraryService } from '../library/service.js';
import type { SettingsService } from '../settings/service.js';
import { CompatReplies, parsePagination } from './replies.js';
import type { Archived, CompatRepository } from './repository.js';
import { playurlData, proxyUrl, qualities, viewData } from './views.js';

const LANGUAGES: Record<string, string> = {
  'zh-CN': '中文（中国）',
  'zh-Hans': '中文（简体）',
  'zh-Hant': '中文（繁體）',
  'zh-HK': '中文（香港）',
  'zh-TW': '中文（台湾）',
  'ai-zh': '中文（自动生成）',
  'ai-en': '英语（自动生成）',
  en: 'English',
  'en-US': 'English',
  ja: '日本語',
  ko: '한국어',
};
const missing = (message = 'not archived') => new DomainError('not_found', message);

function checkedBvid(bvid: string): string {
  if (!isBvid(bvid)) throw new DomainError('bad_request', 'invalid bvid');
  return bvid;
}

/** 只从本地记录重建 B 站兼容响应；媒体直连签名绑定调用方 Token，不泄露远端 CDN 凭证。 */
export class CompatService {
  private readonly replies: CompatReplies;

  constructor(
    private readonly repository: CompatRepository,
    private readonly storage: Storage,
    private readonly settings: Pick<Settings, 'compat_dm_seg_limit' | 'userscript_path'>,
    private readonly values: SettingsService,
    private readonly library: LibraryService,
    private readonly auth: AuthService,
    private readonly clock: Clock,
  ) {
    this.replies = new CompatReplies(repository, storage);
  }

  private archived(bvid: string): Archived {
    const result = this.repository.archived(checkedBvid(bvid));
    if (!result) throw missing();
    return result;
  }

  private async languages(bvid: string, cid: bigint): Promise<string[]> {
    let files: string[];
    try {
      files = await readdir(this.storage.subtitleDir(bvid));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return [];
    }

    const langs = new Set<string>(),
      prefix = `${cid}.`;
    for (const file of files)
      for (const extension of ['.bcc.json', '.vtt'])
        if (file.startsWith(prefix) && file.endsWith(extension)) {
          const lang = file.slice(prefix.length, -extension.length);
          if (lang && lang === safeLanguage(lang)) langs.add(lang);
        }
    return [...langs].sort();
  }

  /** 返回脚本需要的本地能力清单，已移除分 P 仍列出并显式标记。 */
  async lookup(bvid: string): Promise<JsonObject> {
    const archived = this.archived(bvid),
      { video, latest } = archived;
    return {
      aid: integer(video.aid),
      bvid,
      duration: scalar(video.duration) || 0,
      remote_status: text(video.remote_status),
      archive_status: text(video.archive_status),
      title: text(latest?.title),
      desc: text(latest?.desc),
      pages: await Promise.all(
        archived.pages.map(async (page) => {
          const cid = integer(page.cid),
            tracks = archived.videoTracks(cid);
          return {
            cid,
            page_no: scalar(page.page_no),
            part_title: text(page.part_title),
            removed: page.removed_at !== null,
            has_media: tracks.length > 0,
            qualities: qualities(tracks),
            subtitles: (await this.languages(bvid, cid)).map((lan) => ({ lan, lan_doc: LANGUAGES[lan] ?? lan })),
          };
        }),
      ),
    };
  }

  view(bvid: string): JsonObject {
    const archived = this.archived(bvid);
    return viewData(archived, this.repository.sources(archived));
  }

  /** 直连必须绑定调用方 Token；管理员会话本身没有可用于撤销签名 URL 的 Token ID。 */
  playurl(
    bvid: string,
    cid: bigint,
    requested: number | undefined,
    mode: 'proxy' | 'direct',
    tokenId: bigint | null,
    baseUrl: string,
  ): JsonObject {
    const archived = this.archived(bvid),
      page = archived.page(cid);
    if (!page) throw missing('unknown cid');
    if (mode === 'direct' && tokenId === null) throw new DomainError('bad_request', 'direct mode needs a Bearer token');

    const runtime = this.values.runtime();
    const urlFor =
      mode === 'proxy'
        ? proxyUrl
        : (track: SqlRow) =>
            this.auth.signer.url(
              runtime.public_base_url || baseUrl,
              `/media/track/${track.id}`,
              tokenId!,
              epoch(this.clock.now()),
            );
    const data = playurlData(archived, page, requested, urlFor, runtime.codec_preference);
    if (!data) throw missing('no local tracks');
    return data;
  }

  /** 超出时长推导的末段返回 null，由传输层转成 B 站约定的 304 结束信号。 */
  segment(oid: bigint, index: number, pid?: bigint): Buffer | null {
    if (index < 1) throw new DomainError('bad_request', 'bad segment_index');

    const page = this.repository.pageForOid(oid, pid),
      video = page ? this.repository.videoForOid(integer(page.aid)) : undefined;
    if (!page || !video) throw missing();
    if (index > segmentCount(number(page.duration || video.duration))) return null;

    return encodeSegment({
      elems: this.repository.danmaku(integer(page.cid), index, this.settings.compat_dm_seg_limit).map((dm) => ({
        id: String(dm.dmid),
        idStr: String(dm.dmid),
        progress: number(dm.progress_ms),
        mode: number(dm.mode),
        fontsize: number(dm.fontsize),
        color: number(dm.color),
        midHash: text(dm.mid_hash),
        content: text(dm.content),
        ctime: dm.ctime ? String(Math.trunc(epoch(optionalTime(dm.ctime)!))) : '0',
        weight: number(dm.weight),
        pool: number(dm.pool),
        attr: number(dm.attr),
      })),
    });
  }

  async mainComments(oid: bigint, mode: 2 | 3, rawPagination?: string): Promise<JsonObject> {
    let offset: bigint;
    try {
      offset = parsePagination(rawPagination, mode);
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof RangeError)) throw error;
      throw new DomainError('bad_request', 'bad pagination_str');
    }

    const video = this.repository.videoForOid(oid);
    if (!video) throw missing();
    return this.replies.main(video, mode, offset);
  }

  async nestedComments(oid: bigint, root: bigint, pn: number, ps: number): Promise<JsonObject> {
    const video = this.repository.videoForOid(oid);
    if (!video) throw missing();
    const data = await this.replies.nested(video, root, pn, ps);
    if (!data) throw missing('unknown root');
    return data;
  }

  /** 优先返回原始 BCC，仅在缺失时将本地 VTT 转为兼容 BCC，不请求远端字幕。 */
  async subtitle(cid: bigint, lang: string): Promise<Buffer> {
    if (lang !== safeLanguage(lang)) throw new DomainError('bad_request', 'bad subtitle language');
    const entry = this.repository.pageVideo(cid);
    if (!entry) throw missing();

    for (const extension of ['bcc.json', 'vtt']) {
      const path = this.storage.subtitlePath(text(entry.video.bvid), cid, lang, extension);
      let file;
      try {
        file = await stat(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      if (file.isFile()) {
        const body = await readFile(path);
        return extension === 'bcc.json' ? body : Buffer.from(stringifyJson(vttToBcc(body.toString('utf8'), lang)));
      }
    }
    throw missing('subtitle not found');
  }

  async enqueue(bvid: string): Promise<JsonObject> {
    const result = await this.library.manual(checkedBvid(bvid), 'download');
    return {
      id: integer(result.id),
      type: result.type!,
      status: result.status!,
      created: result.created!,
      aid: integer(result.aid),
      bvid,
    };
  }

  /** 仅替换元信息头中的服务地址占位符，不改脚本正文，也不注入用户凭证。 */
  async userscript(baseUrl: string): Promise<string> {
    const path = this.settings.userscript_path;
    if (!path) throw missing('userscript not built');

    let source: string;
    try {
      if (!(await stat(path)).isFile()) throw missing('userscript not built');
      source = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw missing('userscript not built');
      throw error;
    }

    const end = source.indexOf('// ==/UserScript==');
    return end < 0
      ? source
      : source.slice(0, end).replaceAll('__BA_BASE_URL__', this.values.runtime().public_base_url || baseUrl) +
          source.slice(end);
  }
}
