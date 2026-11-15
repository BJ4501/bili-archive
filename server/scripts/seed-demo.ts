import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { Database, type SqlRow } from '../src/infrastructure/database/database.js';
import { migrate } from '../src/infrastructure/database/migrations.js';
import { Storage, exists } from '../src/infrastructure/storage/storage.js';
import { av2bv } from '../src/integrations/bilibili/identity.js';
import { deriveSegmentBase } from '../src/integrations/ffmpeg/boxes.js';
import { hashPassword } from '../src/modules/auth/password.js';
import { hashToken } from '../src/modules/auth/signatures.js';
import { CommentFlag, prepareComments, type ReplyItem } from '../src/modules/comments/records.js';
import { CommentsRepository } from '../src/modules/comments/repository.js';
import { bccToVtt } from '../src/modules/download/subtitles.js';
import { object, parseJson, stringifyJson, type JsonObject } from '../src/shared/json.js';
import { addSeconds, apiTime, dbTime, epoch, utc } from '../src/shared/time.js';

// 固定值仅供隔离回归环境复现登录与 Token 权限，不作为生产默认凭证。
export const DEMO_SECRET = 'e2e-demo-secret-key-0123456789abcdef';
export const DEMO_PASSWORD = 'demo-admin-pass';
export const DEMO_TOKEN = 'ba_demo-script-token';
const REVOKED_TOKEN = 'ba_demo-revoked-token',
  READ_ONLY_TOKEN = 'ba_demo-read-only-token';
// 同一注入样本进入标题、字幕、弹幕和评论，验证各展示入口都按文本处理。
export const XSS = '<img src=x onerror=window.__xss=1>';
const FRAG = '+frag_keyframe+empty_moov+default_base_moof+global_sidx',
  LONG_SECONDS = 760;
const exec = promisify(execFile);
type Source = { path: string; codecs: string; width: number | null; height: number | null };
type Page = {
  cid: number;
  no: number;
  title: string;
  duration: number;
  removed?: boolean;
  video: [number, number, Source][];
  audio?: Source;
};
const fixture = async (name: string) =>
  object(parseJson(await readFile(new URL(`../tests/fixtures/bili/${name}.json`, import.meta.url), 'utf8')));
const ffmpeg = async (...args: string[]) => {
  await exec('ffmpeg', ['-v', 'error', '-y', ...args], { maxBuffer: 8 * 1024 * 1024 });
};

/** 用合成音画生成真实 AVC、HEVC 和音频轨道，不依赖远端媒体可用性。 */
async function sources(root: string) {
  async function encode(
    name: string,
    width: number,
    height: number,
    seconds: number,
    rate: number,
    extra: string[],
    codecs: string,
    audioRate = '32k',
  ) {
    const original = join(root, `${name}.mp4`),
      video = join(root, `${name}.m4s`),
      audio = join(root, `${name}-audio.m4s`);

    await ffmpeg(
      '-f',
      'lavfi',
      '-i',
      `testsrc2=s=${width}x${height}:r=${rate}:d=${seconds}`,
      '-f',
      'lavfi',
      '-i',
      `sine=f=440:d=${seconds}`,
      ...extra,
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      audioRate,
      '-shortest',
      original,
    );

    for (const [kind, output] of [
      ['video', video],
      ['audio', audio],
    ] as const)
      await ffmpeg(
        '-i',
        original,
        '-map',
        kind === 'video' ? '0:v:0' : '0:a:0',
        kind === 'video' ? '-an' : '-vn',
        '-c',
        'copy',
        '-f',
        'mp4',
        '-movflags',
        FRAG,
        ...(kind === 'audio' ? ['-frag_duration', '2000000'] : []),
        output,
      );

    return {
      video: { path: video, codecs, width, height },
      audio: { path: audio, codecs: 'mp4a.40.2', width: null, height: null },
    };
  }

  const avc = await encode('avc', 320, 240, 4, 25, ['-c:v', 'libx264', '-g', '25'], 'avc1.64000D', '64k');
  const alt = await encode('alt', 352, 288, 4, 25, ['-c:v', 'libx264', '-g', '10'], 'avc1.64000D', '64k');
  const hevc = await encode(
    'hevc',
    352,
    288,
    4,
    25,
    ['-c:v', 'libx265', '-tag:v', 'hvc1', '-x265-params', 'keyint=25:log-level=error'],
    'hvc1.1.6.L60.90',
  );
  // 长样本跨过两个六分钟分段边界，避免窗口预取测试只落在首段。
  const long = await encode(
    'long',
    160,
    120,
    LONG_SECONDS,
    5,
    ['-c:v', 'libx264', '-g', '10', '-crf', '40'],
    'avc1.64000A',
  );
  const cover = join(root, 'cover.jpg');
  await ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=320x200:d=1', '-frames:v', '1', cover);
  return {
    avc: avc.video,
    alt: alt.video,
    audio: avc.audio,
    hevc: hevc.video,
    long: long.video,
    longAudio: long.audio,
    cover,
  };
}

/** 返回回归用的稳定 ID 和测试凭证；CLI 只输出种子文件位置及视频 ID，不输出完整对象。 */
export function demoInfo(password: string) {
  return {
    password,
    token: DEMO_TOKEN,
    revoked_token: REVOKED_TOKEN,
    read_only_token: READ_ONLY_TOKEN,
    xss: XSS,
    videos: {
      main: av2bv(170001n),
      deleted: av2bv(170002n),
      invisible: av2bv(170003n),
      pending: av2bv(170004n),
      disposable: av2bv(170005n),
    },
    cids: { main_p1: '270001', main_p1_old: '270000', main_p2: '270002', deleted: '270021' },
    aids: { main: '170001' },
    unarchived: { bvid: av2bv(170099n), aid: '170099', cid: '270991' },
    reply_root: '2',
    long_seconds: LONG_SECONDS,
    search_dm_seconds: 42,
  };
}

/** 只写隔离的空目录；固定凭证仅供测试，seed.json 限制为当前用户读写，命令输出不打印凭证。 */
export async function seedDemo(config: string, data: string, password = DEMO_PASSWORD) {
  const path = join(config, 'app.db');
  if (await exists(path)) throw new Error(`${path} already exists; seed only into an empty config dir`);
  if ((await exists(data)) && (await readdir(data)).length) throw new Error('seed only into an empty data directory');

  await mkdir(config, { recursive: true });
  await mkdir(data, { recursive: true });
  const db = new Database(path),
    storage = new Storage(data),
    work = await mkdtemp(join(tmpdir(), 'bili-archive-seed-'));
  const now = utc(new Date(Math.floor(Date.now() / 1000) * 1000)),
    ago = (seconds: number) => addSeconds(now, -seconds),
    at = (seconds: number) => dbTime(ago(seconds));
  const insert = (table: string, row: SqlRow) => {
    const fields = Object.keys(row);
    db.run(
      `INSERT INTO "${table}"(${fields.map((key) => `"${key}"`).join(',')}) VALUES(${fields.map(() => '?').join(',')})`,
      fields.map((key) => row[key]!),
    );
  };

  try {
    await migrate(db, join(config, 'backups'));
    const media = await sources(work);

    for (const [mid, uname, face] of [
      [9001, '演示UP主', 'u1'],
      [9002, `坏UP${XSS}`, 'u2'],
    ] as const)
      insert('bili_user', { mid, uname, face_url: `https://i0.hdslb.com/${face}.jpg`, updated_at: dbTime(now) });
    for (const [id, title, count] of [
      [1001, '默认收藏夹', 4],
      [1002, '学习资料', 2],
    ] as const)
      insert('favorite_folder', { media_id: id, title, monitored: 0, full_comment_mode: 0, media_count: count });

    // 同一分 P 保留新旧 cid，并组合多编码、无音频和未下载状态，供播放与版本选择回归。
    const pages: Page[][] = [
      [
        {
          cid: 270000,
          no: 1,
          title: 'P1 旧版本',
          duration: 4,
          removed: true,
          video: [[32, 7, media.alt]],
          audio: media.audio,
        },
        {
          cid: 270001,
          no: 1,
          title: 'P1 正片',
          duration: 4,
          video: [
            [16, 7, media.alt],
            [32, 7, media.avc],
            [64, 12, media.hevc],
          ],
          audio: media.audio,
        },
        {
          cid: 270002,
          no: 2,
          title: 'P2 长视频',
          duration: LONG_SECONDS,
          video: [[16, 7, media.long]],
          audio: media.longAudio,
        },
      ],
      [{ cid: 270021, no: 1, title: `P1${XSS}`, duration: 4, video: [[32, 7, media.avc]], audio: media.audio }],
      [{ cid: 270031, no: 1, title: '', duration: 4, video: [[32, 7, media.avc]] }],
      [{ cid: 270041, no: 1, title: '', duration: 4, video: [] }],
      [{ cid: 270051, no: 1, title: '', duration: 4, video: [[32, 7, media.avc]], audio: media.audio }],
    ];
    const revisions: [string, string, number][][] = [
      [
        ['演示视频（旧标题）', '旧简介', 5 * 86400],
        ['演示视频：多P与换源', '第一行简介\n第二行简介', 86400],
      ],
      [[`已删除视频${XSS}`, `简介里有注入${XSS}`, 3 * 86400]],
      [['仅自己可见的视频', '', 2 * 86400]],
      [['等待下载的视频', '排队中', 7200]],
      [['用于删除测试的视频', '删除后会从库中消失', 28800]],
    ];
    const folders: [number, number, number | null][][] = [
      [
        [1001, 1, null],
        [1002, 4, null],
      ],
      [[1001, 2, null]],
      [
        [1001, 3, null],
        [1002, 5, 6],
      ],
      [[1002, 6, null]],
      [[1001, 8, null]],
    ];

    for (let index = 0; index < 5; index++) {
      const aid = 170001 + index,
        bvid = av2bv(BigInt(aid)),
        owner = index === 1 ? 9002 : 9001,
        live = pages[index]!.filter((page) => !page.removed);
      const duration = live.reduce((sum, page) => sum + page.duration, 0);
      insert('video', {
        aid,
        bvid,
        owner_mid: owner,
        pubdate: at(30 * 86400 + (aid % 10) * 3600),
        duration,
        remote_status: ['normal', 'deleted', 'invisible', 'normal', 'normal'][index]!,
        remote_status_hits: 0,
        archive_status: ['complete', 'complete', 'partial', 'pending', 'complete'][index]!,
        first_seen_at: at(7 * 86400),
        last_checked_at: at(3600),
      });

      for (const [revisionIndex, [title, desc, age]] of revisions[index]!.entries()) {
        let raw: JsonObject = { source: 'view', bvid };
        if (index === 0 && revisionIndex === revisions[0]!.length - 1) {
          const view = object((await fixture('view')).data),
            page = object((view.pages as JsonObject[])[0]),
            honor = object(view.honor_reply);
          raw = {
            source: 'view',
            data: {
              ...view,
              aid,
              bvid,
              title,
              desc,
              videos: live.length,
              cid: live[0]!.cid,
              duration,
              owner: { ...object(view.owner), mid: owner, name: '演示UP主' },
              stat: { ...object(view.stat), aid },
              honor_reply: { honor: (honor.honor as JsonObject[]).map((entry) => ({ ...entry, aid })) },
              pages: live.map((entry) => ({
                ...page,
                cid: entry.cid,
                page: entry.no,
                part: entry.title,
                duration: entry.duration,
              })),
            },
          };
        }
        const cover = storage.coverPath(bvid, ago(age));
        await storage.writeJson(storage.revisionPath(bvid, ago(age)), raw);
        await copyFile(media.cover, cover);
        insert('video_revision', {
          aid,
          title,
          desc,
          cover_path: storage.relative(cover),
          tags_json: stringifyJson(['演示', '测试']),
          raw_json: stringifyJson(raw),
          captured_at: at(age),
        });
      }

      for (const page of pages[index]!) {
        insert('page', {
          cid: page.cid,
          aid,
          page_no: page.no,
          part_title: page.title,
          duration: page.duration,
          first_seen_at: at((page.removed ? 7 : 2) * 86400),
          removed_at: page.removed ? at(2 * 86400) : null,
        });

        const tracks: [string, number, number, Source][] = page.video.map(([qn, codecid, source]) => [
          'video',
          qn,
          codecid,
          source,
        ]);
        if (page.audio) tracks.push(['audio', 30280, 0, page.audio]);

        for (const [kind, qn, codecid, source] of tracks) {
          const target = storage.trackPath(bvid, page.no, String(page.cid), kind, qn, codecid);
          await mkdir(dirname(target), { recursive: true });
          await copyFile(source.path, target);
          const base = await deriveSegmentBase(target),
            size = (await stat(target)).size;
          insert('media_track', {
            cid: page.cid,
            kind,
            bili_id: qn,
            codecid,
            codecs: source.codecs,
            bandwidth: Math.max(1, Math.floor((size * 8) / 4)),
            width: source.width,
            height: source.height,
            frame_rate: kind === 'video' ? '25.000' : null,
            init_range: base.initialization,
            index_range: base.index_range,
            path: storage.relative(target),
            size,
            created_at: at(86400),
            is_primary: 1,
          });
        }
      }

      for (const [id, hours, removed] of folders[index]!)
        insert('favorite_item', {
          media_id: id,
          resource_type: 2,
          resource_id: aid,
          fav_time: at(hours * 3600),
          unfavorited_at: removed ? at(removed * 3600) : null,
        });

      // 特意保留点赞缺测点，验证图表断线而不是把缺失值画成零。
      for (const day of index === 0 ? Array.from({ length: 12 }, (_, i) => 11 - i) : [3, 0])
        insert('stat_snapshot', {
          aid,
          captured_at: at(day * 86400),
          view: (index === 0 ? 1500 - day * 40 : day ? 1200 : 1500) + (aid % 100),
          like: index === 0 && day === 4 ? null : 88 - day * 3,
          coin: 12,
          fav: 34,
          danmaku: 150,
          reply: 30,
        });
    }

    const info = demoInfo(password),
      subtitle = {
        body: [
          { from: 0.2, to: 1.8, content: '第一句字幕' },
          { from: 2, to: 3.8, content: `第二句 ${XSS}` },
        ],
      };
    await storage.writeJson(storage.subtitlePath(info.videos.main, info.cids.main_p1, 'zh-CN', 'bcc.json'), subtitle);
    await storage.writeBytes(
      storage.subtitlePath(info.videos.main, info.cids.main_p1, 'zh-CN', 'vtt'),
      bccToVtt(subtitle),
    );

    const dm = (
      cid: number,
      dmid: number,
      progress: number,
      mode: number,
      color: number,
      fontsize: number,
      content: string,
    ) =>
      insert('danmaku', {
        cid,
        dmid,
        progress_ms: progress,
        mode,
        color,
        fontsize,
        content,
        pool: 0,
        weight: 0,
        attr: 0,
        ctime: at(86400 + dmid),
        mid_hash: dmid.toString(16).padStart(8, '0'),
        source: 'seg',
        first_seen_at: dbTime(now),
        last_seen_at: dbTime(now),
      });

    const short: [number, number, number, number, string][] = [
      [500, 1, 0xffffff, 25, '滚动弹幕'],
      [900, 5, 0xff0000, 25, '顶部红色弹幕'],
      [1300, 4, 0x00ff00, 18, '底部绿色小字'],
      [1800, 1, 0xffff00, 36, `注入弹幕${XSS}`],
      [2500, 1, 0xffffff, 25, '屏蔽词测试 广告'],
      [3200, 1, 0x66ccff, 25, '第二句之后'],
    ];
    for (const [n, values] of short.entries()) dm(270001, 10000 + n, ...values);
    for (let second = 5, n = 0; second < LONG_SECONDS; second += 10, n++)
      dm(270002, 20000 + n, second * 1000, 1, 0xffffff, 25, `窗口${Math.floor(second / 360)} 第${second}秒`);
    dm(270002, 40000, 42000, 1, 0xffffff, 25, '彩虹桥打卡 到此一游');
    dm(270002, 40001, 100500, 1, 0xffffff, 25, '🌈彩虹桥再见');
    dm(270021, 30000, 1000, 1, 0xffffff, 25, XSS);

    const members: Record<number, JsonObject> = {
      9001: { mid: '9001', uname: '演示UP主', avatar: 'https://i0.hdslb.com/u1.jpg' },
      9101: { mid: '9101', uname: '路人甲', avatar: 'https://i0.hdslb.com/u3.jpg' },
      9102: { mid: '9102', uname: `路人${XSS}`, avatar: 'https://i0.hdslb.com/u4.jpg' },
    };
    const comments: ReplyItem[] = [];
    const specs: [number, number, string, number, number, number, JsonObject][] = [
      [1, 9001, '置顶评论：欢迎观看', 10, 3, CommentFlag.TOP, {}],
      [
        2,
        9101,
        'UP 赞过的评论[doge]',
        500,
        2,
        CommentFlag.UP_LIKE,
        { emote: { '[doge]': { url: 'https://i0.hdslb.com/bfs/emote/doge.png' } } },
      ],
      [
        3,
        9101,
        '带图评论',
        300,
        0,
        0,
        { pictures: [{ img_src: 'https://i0.hdslb.com/bfs/p.jpg', img_width: 640, img_height: 360 }] },
      ],
      [4, 9102, `注入评论${XSS}`, 200, 0, 0, {}],
      ...Array.from({ length: 25 }, (_, n): [number, number, string, number, number, number, JsonObject] => [
        100 + n,
        9101,
        `普通评论 ${String(n).padStart(2, '0')}`,
        n,
        0,
        0,
        {},
      ]),
    ];

    for (const [rpid, mid, message, like, rcount, flags, extra] of specs)
      comments.push([
        {
          rpid,
          oid: 170001,
          type: 1,
          mid,
          ctime: Math.trunc(epoch(ago(rpid * 3600))),
          like,
          rcount,
          member: members[mid]!,
          content: { message, ...extra },
        },
        flags,
      ]);

    for (const [rpid, mid, message] of [
      [201, 9001, '楼中楼：UP 的回复'],
      [202, 9102, `楼中楼注入${XSS}`],
    ] as const)
      comments.push([
        {
          rpid,
          oid: 170001,
          type: 1,
          mid,
          root: 2,
          parent: 2,
          dialog: rpid,
          ctime: Math.trunc(epoch(ago((300 - rpid) * 60))),
          like: rpid % 10,
          member: members[mid]!,
          content: { message },
        },
        0,
      ]);

    for (const [rpid, mid, message] of [
      [900, 9101, '彩虹桥下的第一条评论'],
      [901, 9102, `彩虹评论${XSS}`],
    ] as const)
      comments.push([
        {
          rpid,
          oid: 170002,
          type: 1,
          mid,
          ctime: Math.trunc(epoch(ago(rpid * 60))),
          like: 1,
          member: members[mid]!,
          content: { message },
        },
        0,
      ]);
    new CommentsRepository(db).store(await prepareComments(comments, now), now, 170001n, {
      comment_total: specs.length + 10,
      comment_partial: 0,
      comment_full_capped: 1,
      comment_fetched_at: at(10800),
    });

    const reply = object((await fixture('reply')).data);
    reply.cursor = { ...object(reply.cursor), all_count: specs.length + 10, is_end: false };
    Object.assign(reply, { replies: [], top_replies: [], upper: { mid: 9001 } });
    await storage.appendZstd(
      storage.commentsPath(info.videos.main, ago(10800)),
      Buffer.from(
        stringifyJson({
          fetched_at: apiTime(ago(10800)),
          type: 1,
          oid: 170001,
          mode: 3,
          limit: 200,
          logged_in: true,
          partial: false,
          pages: [reply],
        }),
      ),
    );

    const jobs: [string, number, string, number, number, string | null][] = [
      ['download', 170004, 'queued', 1, 0, null],
      ['download', 170001, 'succeeded', 1, 1, null],
      ['meta_refresh', 170002, 'failed', 3, 5, `bilibili error -404 ${XSS}`],
      ['danmaku', 170003, 'failed', 3, 3, '503'],
      ['danmaku_history', 170001, 'queued', 4, 0, null],
      ['comment_full', 170001, 'queued', 4, 0, null],
    ];

    for (const [type, aid, status, priority, attempts, error] of jobs)
      insert('job', {
        type,
        target: String(aid),
        dedup_key: `${type}:${aid}`,
        priority,
        sort_key: 0,
        payload_json: stringifyJson({ aid, bvid: av2bv(BigInt(aid)) }),
        status,
        attempts,
        error,
        created_at: at(7200),
        next_run_at: at(-600),
      });

    for (const [name, token, scopes, days, revoked] of [
      ['油猴脚本', DEMO_TOKEN, ['us:read', 'us:enqueue'], 3, false],
      ['旧手机', REVOKED_TOKEN, ['us:read'], 10, true],
      ['只读脚本', READ_ONLY_TOKEN, ['us:read'], 4, false],
    ] as const)
      insert('api_token', {
        name,
        hash: hashToken(token),
        scopes: stringifyJson([...scopes]),
        created_at: at(days * 86400),
        revoked_at: revoked ? at(86400) : null,
      });

    // 七天半小时采样中故意缺少一段接口指标，覆盖历史曲线的缺项处理。
    for (let n = 7 * 48; n >= 0; n--)
      insert('ops_metric_snapshot', {
        captured_at: at(1800 * n),
        payload_json: stringifyJson({
          videos: 6 - Math.floor(n / 96),
          danmaku: 900 - n * 2,
          comments: 120 - Math.floor(n / 4),
          media_bytes: (40 - Math.floor(n / 12)) * 1024 ** 2,
          disk_free_bytes: (700 + Math.floor(n / 8)) * 1024 ** 3,
          queue_by_priority: {
            '0': 0,
            '1': Math.floor(n / 48) % 2,
            '2': 1,
            '3': 2 + (Math.floor(n / 24) % 4),
            '4': Math.max(0, 30 - Math.floor(n / 12)),
          },
          endpoint_success:
            n >= 96 && n < 100
              ? {}
              : { 'api.bilibili.com/x/web-interface/view': 0.98 - 0.04 * (Math.floor(n / 24) % 3) },
        }),
      });

    insert('setting', {
      key: 'admin.password_hash',
      value_json: stringifyJson(await hashPassword(password)),
      updated_at: dbTime(now),
    });

    await mkdir(join(config, 'logs'), { recursive: true });
    const logs = [
      ['INFO', 'bili_archive.runtime.worker', 'job 2 download succeeded'],
      ['WARNING', 'bili_archive.bili.client', 'rate limited, backing off'],
      ['ERROR', 'bili_archive.runtime.worker', `job 3 meta_refresh failed: ${XSS}`],
    ];
    await writeFile(
      join(config, 'logs', 'app.log'),
      logs
        .map(([level, logger, message], n) =>
          stringifyJson({ ts: apiTime(ago((30 - n) * 60)), level: level!, logger: logger!, message: message! }),
        )
        .join('\n') + '\n',
    );

    await writeFile(join(config, 'seed.json'), stringifyJson(info, 1), { mode: 0o600 });
    return info;
  } finally {
    db.close();
    await rm(work, { recursive: true, force: true });
  }
}

// 作为模块导入时只提供测试辅助，不自动生成媒体或写入数据库。
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs({ allowPositionals: true, options: { password: { type: 'string' } } });
  if (args.positionals.length !== 2) throw new Error('Usage: seed-demo <config_dir> <data_dir> [--password value]');
  const info = await seedDemo(
    resolve(args.positionals[0]!),
    resolve(args.positionals[1]!),
    args.values.password ?? (process.env.ADMIN_PASSWORD || DEMO_PASSWORD),
  );
  process.stdout.write(
    `${stringifyJson({ seed_file: join(resolve(args.positionals[0]!), 'seed.json'), videos: info.videos })}\n`,
  );
}
