"""Demo archive for the Web UI e2e tests: writes the database and /data directly, no bilibili calls.

python -m tests.seed_demo <config_dir> <data_dir> [--password P]  (P defaults to $ADMIN_PASSWORD)
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import shutil
import sys
import tempfile
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from bili_archive.admin import PASSWORD_HASH_KEY, hash_password
from bili_archive.archive.storage import Storage
from bili_archive.bili.bvid import av2bv
from bili_archive.comments.service import CommentFlag, comment_row, upsert_users
from bili_archive.db import Database
from bili_archive.db.enums import (
    ArchiveStatus,
    DanmakuSource,
    JobStatus,
    Priority,
    RemoteStatus,
    ResourceType,
    TrackKind,
)
from bili_archive.db.models import (
    ApiToken,
    BiliUser,
    Comment,
    Danmaku,
    FavoriteFolder,
    FavoriteItem,
    Job,
    MediaTrack,
    OpsMetricSnapshot,
    Page,
    StatSnapshot,
    Video,
    VideoRevision,
)
from bili_archive.download.fmp4 import derive_segment_base
from bili_archive.download.subtitles import bcc_to_vtt
from bili_archive.jobs.types import JobType, dedup_key_for
from bili_archive.logs import LOG_FILE
from bili_archive.migrate import migrate
from bili_archive.settings_store import put_value
from bili_archive.tokens import SCOPE_ENQUEUE, SCOPE_READ, hash_token

from .media_fixtures import FRAG, MediaSet, build_media, ffmpeg

FIXTURES = Path(__file__).parent / "fixtures" / "bili"
DEMO_SECRET = "e2e-demo-secret-key-0123456789abcdef"
DEMO_PASSWORD = "demo-admin-pass"
DEMO_TOKEN = "ba_demo-script-token"
REVOKED_TOKEN = "ba_demo-revoked-token"
READ_ONLY_TOKEN = "ba_demo-read-only-token"
XSS = "<img src=x onerror=window.__xss=1>"
NOW = datetime.now(UTC).replace(microsecond=0)
LONG_SECONDS = 760
DANMAKU_WINDOW = 360
QN_AUDIO = 30280
AVC, HEVC = 7, 12

AID_MAIN, AID_DELETED, AID_INVISIBLE, AID_PENDING = 170001, 170002, 170003, 170004
AID_DISPOSABLE = 170005
CID_MAIN_P1, CID_MAIN_P1_OLD, CID_MAIN_P2 = 270001, 270000, 270002
CID_DELETED, CID_INVISIBLE, CID_PENDING = 270021, 270031, 270041
CID_DISPOSABLE = 270051
AID_UNARCHIVED, CID_UNARCHIVED = 170099, 270991
UP_MAIN, UP_XSS, USER_PLAIN, USER_XSS = 9001, 9002, 9101, 9102
FOLDER_DEFAULT, FOLDER_STUDY = 1001, 1002
RPID_WITH_REPLIES = 2
SEARCH_DANMAKU = [(40_000, 42_000, "彩虹桥打卡 到此一游"), (40_001, 100_500, "🌈彩虹桥再见")]
SEARCH_COMMENTS = [(900, USER_PLAIN, "彩虹桥下的第一条评论"), (901, USER_XSS, f"彩虹评论{XSS}")]
SUB_REPLIES = [(201, UP_MAIN, "楼中楼：UP 的回复"), (202, USER_XSS, f"楼中楼注入{XSS}")]


@dataclass(frozen=True)
class Source:
    path: Path
    codecs: str
    width: int | None = None
    height: int | None = None


@dataclass(frozen=True)
class Sources:
    avc: Source
    avc_alt: Source
    hevc: Source
    audio: Source
    long_avc: Source
    long_audio: Source
    cover: Path


def _dash(src: Path, out: Path, kind: str) -> Path:
    select = ["-map", "0:v:0", "-an"] if kind == "video" else ["-map", "0:a:0", "-vn"]
    extra = ["-frag_duration", "2000000"] if kind == "audio" else []
    ffmpeg("-i", str(src), *select, "-c", "copy", "-f", "mp4", "-movflags", FRAG, *extra, str(out))
    return out


def _encode(out: Path, size: str, seconds: int, rate: int, video: list[str]) -> Path:
    ffmpeg(
        "-f", "lavfi", "-i", f"testsrc2=s={size}:r={rate}:d={seconds}",
        "-f", "lavfi", "-i", f"sine=f=440:d={seconds}",
        *video, "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "32k", "-shortest", str(out),
    )  # fmt: skip
    return out


def build_sources(root: Path) -> Sources:
    media: MediaSet = build_media(root)
    hevc_src = _encode(
        root / "hevc.mp4", "352x288", 4, 25,
        ["-c:v", "libx265", "-tag:v", "hvc1", "-x265-params", "keyint=25:log-level=error"],
    )  # fmt: skip
    long_src = _encode(
        root / "long.mp4", "160x120", LONG_SECONDS, 5, ["-c:v", "libx264", "-g", "10", "-crf", "40"]
    )
    cover = root / "cover.jpg"
    ffmpeg("-f", "lavfi", "-i", "testsrc2=s=320x200:d=1", "-frames:v", "1", str(cover))
    return Sources(
        avc=Source(media.video, "avc1.64000D", 320, 240),
        avc_alt=Source(media.video_alt, "avc1.64000D", 352, 288),
        hevc=Source(_dash(hevc_src, root / "hevc.m4s", "video"), "hvc1.1.6.L60.90", 352, 288),
        audio=Source(media.audio, "mp4a.40.2"),
        long_avc=Source(_dash(long_src, root / "long.m4s", "video"), "avc1.64000A", 160, 120),
        long_audio=Source(_dash(long_src, root / "long_a.m4s", "audio"), "mp4a.40.2"),
        cover=cover,
    )


def view_data(
    aid: int, bvid: str, owner: int, title: str, desc: str, pages: list[tuple[Any, ...]]
) -> dict[str, Any]:
    """A complete view `data` based on the recorded fixture, for /compat/view."""
    data = json.loads((FIXTURES / "view.json").read_text())["data"]
    live = [p for p in pages if not p[4]]
    recorded_page = data["pages"][0]
    data.update(
        aid=aid,
        bvid=bvid,
        title=title,
        desc=desc,
        videos=len(live),
        cid=live[0][0],
        duration=sum(p[3] for p in live),
        owner={**data["owner"], "mid": owner, "name": "演示UP主"},
        stat={**data["stat"], "aid": aid},
        honor_reply={"honor": [{**h, "aid": aid} for h in data["honor_reply"]["honor"]]},
        pages=[
            {**recorded_page, "cid": cid, "page": page_no, "part": part, "duration": seconds}
            for cid, page_no, part, seconds, *_ in live
        ],
    )
    return data


class Seeder:
    def __init__(self, db: Database, storage: Storage, sources: Sources) -> None:
        self.db = db
        self.storage = storage
        self.sources = sources
        self.track_ids: dict[str, list[int]] = {}

    def _track(
        self, bvid: str, page_no: int, cid: int, kind: TrackKind, qn: int, codecid: int, src: Source
    ) -> MediaTrack:
        path = self.storage.track_path(bvid, page_no, cid, kind.value, qn, codecid)
        path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src.path, path)
        base = derive_segment_base(path)
        return MediaTrack(
            cid=cid,
            kind=kind,
            bili_id=qn,
            codecid=codecid,
            codecs=src.codecs,
            bandwidth=max(1, path.stat().st_size * 8 // 4),
            width=src.width,
            height=src.height,
            frame_rate="25.000" if kind is TrackKind.VIDEO else None,
            init_range=base.initialization,
            index_range=base.index_range,
            path=self.storage.relative(path),
            size=path.stat().st_size,
            created_at=NOW - timedelta(days=1),
        )

    def _cover(self, bvid: str, captured_at: datetime) -> str:
        path = self.storage.cover_path(bvid, captured_at)
        path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(self.sources.cover, path)
        return self.storage.relative(path)

    def _revision(
        self,
        aid: int,
        bvid: str,
        title: str,
        desc: str,
        age: timedelta,
        view: dict[str, Any] | None = None,
    ) -> VideoRevision:
        captured_at = NOW - age
        raw = {"source": "view", "data": view} if view else {"source": "view", "bvid": bvid}
        path = self.storage.revision_path(bvid, captured_at)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(raw, ensure_ascii=False))
        return VideoRevision(
            aid=aid,
            title=title,
            desc=desc,
            cover_path=self._cover(bvid, captured_at),
            tags_json=["演示", "测试"],
            raw_json=raw,
            captured_at=captured_at,
        )

    def _subtitle(self, bvid: str, cid: int) -> None:
        bcc = {
            "body": [
                {"from": 0.2, "to": 1.8, "content": "第一句字幕"},
                {"from": 2.0, "to": 3.8, "content": f"第二句 {XSS}"},
            ]
        }
        bcc_path = self.storage.subtitle_path(bvid, cid, "zh-CN", "bcc.json")
        bcc_path.parent.mkdir(parents=True, exist_ok=True)
        bcc_path.write_text(json.dumps(bcc, ensure_ascii=False))
        self.storage.subtitle_path(bvid, cid, "zh-CN", "vtt").write_text(bcc_to_vtt(bcc))

    async def run(self) -> None:
        await self._users_and_folders()
        await self._videos()
        await self._danmaku()
        await self._comments()
        await self._jobs_and_tokens()
        await self._ops_samples()

    async def _users_and_folders(self) -> None:
        async with self.db.write() as session:
            session.add_all(
                [
                    BiliUser(mid=UP_MAIN, uname="演示UP主", face_url="https://i0.hdslb.com/u1.jpg"),
                    BiliUser(
                        mid=UP_XSS, uname=f"坏UP{XSS}", face_url="https://i0.hdslb.com/u2.jpg"
                    ),
                    FavoriteFolder(
                        media_id=FOLDER_DEFAULT, title="默认收藏夹", monitored=False, media_count=4
                    ),
                    FavoriteFolder(
                        media_id=FOLDER_STUDY, title="学习资料", monitored=False, media_count=2
                    ),
                ]
            )

    async def _videos(self) -> None:
        s = self.sources
        specs: list[dict[str, Any]] = [
            {
                "aid": AID_MAIN,
                "owner": UP_MAIN,
                "remote": RemoteStatus.NORMAL,
                "archive": ArchiveStatus.COMPLETE,
                "revisions": [
                    ("演示视频（旧标题）", "旧简介", timedelta(days=5)),
                    ("演示视频：多P与换源", "第一行简介\n第二行简介", timedelta(days=1)),
                ],
                "pages": [
                    (CID_MAIN_P1_OLD, 1, "P1 旧版本", 4, True, [(32, AVC, s.avc_alt)], s.audio),
                    (
                        CID_MAIN_P1,
                        1,
                        "P1 正片",
                        4,
                        False,
                        [(16, AVC, s.avc_alt), (32, AVC, s.avc), (64, HEVC, s.hevc)],
                        s.audio,
                    ),
                    (
                        CID_MAIN_P2,
                        2,
                        "P2 长视频",
                        LONG_SECONDS,
                        False,
                        [(16, AVC, s.long_avc)],
                        s.long_audio,
                    ),
                ],
                "folders": [(FOLDER_DEFAULT, 1, None), (FOLDER_STUDY, 4, None)],
                "view": True,
            },
            {
                "aid": AID_DELETED,
                "owner": UP_XSS,
                "remote": RemoteStatus.DELETED,
                "archive": ArchiveStatus.COMPLETE,
                "revisions": [(f"已删除视频{XSS}", f"简介里有注入{XSS}", timedelta(days=3))],
                "pages": [(CID_DELETED, 1, f"P1{XSS}", 4, False, [(32, AVC, s.avc)], s.audio)],
                "folders": [(FOLDER_DEFAULT, 2, None)],
            },
            {
                "aid": AID_INVISIBLE,
                "owner": UP_MAIN,
                "remote": RemoteStatus.INVISIBLE,
                "archive": ArchiveStatus.PARTIAL,
                "revisions": [("仅自己可见的视频", "", timedelta(days=2))],
                "pages": [(CID_INVISIBLE, 1, "", 4, False, [(32, AVC, s.avc)], None)],
                "folders": [(FOLDER_DEFAULT, 3, None), (FOLDER_STUDY, 5, timedelta(hours=6))],
            },
            {
                "aid": AID_PENDING,
                "owner": UP_MAIN,
                "remote": RemoteStatus.NORMAL,
                "archive": ArchiveStatus.PENDING,
                "revisions": [("等待下载的视频", "排队中", timedelta(hours=2))],
                "pages": [(CID_PENDING, 1, "", 4, False, [], None)],
                "folders": [(FOLDER_STUDY, 6, None)],
            },
            {
                "aid": AID_DISPOSABLE,
                "owner": UP_MAIN,
                "remote": RemoteStatus.NORMAL,
                "archive": ArchiveStatus.COMPLETE,
                "revisions": [("用于删除测试的视频", "删除后会从库中消失", timedelta(hours=8))],
                "pages": [(CID_DISPOSABLE, 1, "", 4, False, [(32, AVC, s.avc)], s.audio)],
                "folders": [(FOLDER_DEFAULT, 8, None)],
            },
        ]
        for spec in specs:
            await self._video(spec)

    async def _video(self, spec: dict[str, Any]) -> None:
        aid = spec["aid"]
        bvid = av2bv(aid)
        pages = spec["pages"]
        duration = sum(p[3] for p in pages if not p[4])
        async with self.db.write() as session:
            session.add(
                Video(
                    aid=aid,
                    bvid=bvid,
                    owner_mid=spec["owner"],
                    pubdate=NOW - timedelta(days=30, hours=aid % 10),
                    duration=duration,
                    remote_status=spec["remote"],
                    archive_status=spec["archive"],
                    first_seen_at=NOW - timedelta(days=7),
                    last_checked_at=NOW - timedelta(hours=1),
                )
            )
            await session.flush()
            *older, latest = spec["revisions"]
            view = (
                view_data(aid, bvid, spec["owner"], *latest[:2], pages)
                if spec.get("view")
                else None
            )
            session.add_all(self._revision(aid, bvid, *r) for r in older)
            session.add(self._revision(aid, bvid, *latest, view=view))
            for cid, page_no, title, seconds, removed, videos, audio in pages:
                session.add(
                    Page(
                        cid=cid,
                        aid=aid,
                        page_no=page_no,
                        part_title=title,
                        duration=seconds,
                        first_seen_at=NOW - timedelta(days=7 if removed else 2),
                        removed_at=NOW - timedelta(days=2) if removed else None,
                    )
                )
                await session.flush()
                tracks = [
                    self._track(bvid, page_no, cid, TrackKind.VIDEO, qn, codecid, src)
                    for qn, codecid, src in videos
                ]
                if audio is not None:
                    tracks.append(
                        self._track(bvid, page_no, cid, TrackKind.AUDIO, QN_AUDIO, 0, audio)
                    )
                session.add_all(tracks)
            for media_id, hours_ago, unfavorited in spec["folders"]:
                session.add(
                    FavoriteItem(
                        media_id=media_id,
                        resource_type=ResourceType.VIDEO,
                        resource_id=aid,
                        fav_time=NOW - timedelta(hours=hours_ago),
                        unfavorited_at=NOW - unfavorited if unfavorited else None,
                    )
                )
            session.add_all(self._stats(aid))
        if aid == AID_MAIN:
            self._subtitle(bvid, CID_MAIN_P1)

    @staticmethod
    def _stats(aid: int) -> list[StatSnapshot]:
        """The main video gets twelve daily samples with one missing like count (a curve gap)."""
        points = [(d, 1500 - d * 40) for d in range(11, -1, -1)] if aid == AID_MAIN else []
        return [
            StatSnapshot(
                aid=aid,
                captured_at=NOW - timedelta(days=days),
                view=view + aid % 100,
                like=None if aid == AID_MAIN and days == 4 else 88 - days * 3,
                coin=12,
                fav=34,
                danmaku=150,
                reply=30,
            )
            for days, view in points or [(3, 1200), (0, 1500)]
        ]

    async def _ops_samples(self) -> None:
        """A week of half-hourly ops samples; a restart 2 days ago leaves an endpoint gap."""
        rows = []
        for n in range(7 * 48, -1, -1):
            at = NOW - timedelta(minutes=30 * n)
            day = n // 48
            queue = {
                "0": 0,
                "1": day % 2,
                "2": 1,
                "3": 2 + (n // 24) % 4,
                "4": max(0, 30 - n // 12),
            }
            rows.append(
                OpsMetricSnapshot(
                    captured_at=at,
                    payload_json={
                        "videos": 6 - n // 96,
                        "danmaku": 900 - n * 2,
                        "comments": 120 - n // 4,
                        "media_bytes": (40 - n // 12) * 1024**2,
                        "disk_free_bytes": (700 + n // 8) * 1024**3,
                        "queue_by_priority": queue,
                        "endpoint_success": {}
                        if 96 <= n < 100
                        else {
                            "api.bilibili.com/x/web-interface/view": 0.98 - 0.04 * ((n // 24) % 3)
                        },
                    },
                )
            )
        async with self.db.write() as session:
            session.add_all(rows)

    async def _danmaku(self) -> None:
        rows: list[Danmaku] = []
        short = [
            (500, 1, 0xFFFFFF, 25, "滚动弹幕"),
            (900, 5, 0xFF0000, 25, "顶部红色弹幕"),
            (1300, 4, 0x00FF00, 18, "底部绿色小字"),
            (1800, 1, 0xFFFF00, 36, f"注入弹幕{XSS}"),
            (2500, 1, 0xFFFFFF, 25, "屏蔽词测试 广告"),
            (3200, 1, 0x66CCFF, 25, "第二句之后"),
        ]
        for n, (ms, mode, color, size, text) in enumerate(short):
            rows.append(self._dm(CID_MAIN_P1, 10_000 + n, ms, mode, color, size, text))
        for n, second in enumerate(range(5, LONG_SECONDS, 10)):
            window = second // DANMAKU_WINDOW
            text = f"窗口{window} 第{second}秒"
            rows.append(self._dm(CID_MAIN_P2, 20_000 + n, second * 1000, 1, 0xFFFFFF, 25, text))
        for dmid, ms, text in SEARCH_DANMAKU:
            rows.append(self._dm(CID_MAIN_P2, dmid, ms, 1, 0xFFFFFF, 25, text))
        rows.append(self._dm(CID_DELETED, 30_000, 1000, 1, 0xFFFFFF, 25, XSS))
        async with self.db.write() as session:
            session.add_all(rows)

    @staticmethod
    def _dm(cid: int, dmid: int, ms: int, mode: int, color: int, size: int, text: str) -> Danmaku:
        return Danmaku(
            dmid=dmid,
            cid=cid,
            progress_ms=ms,
            mode=mode,
            fontsize=size,
            color=color,
            ctime=NOW - timedelta(days=1, seconds=dmid),
            mid_hash=f"{dmid:08x}",
            content=text,
            source=DanmakuSource.SEG,
            first_seen_at=NOW,
            last_seen_at=NOW,
        )

    async def _comments(self) -> None:
        members = {
            UP_MAIN: {"mid": str(UP_MAIN), "uname": "演示UP主", "avatar": "https://i0.hdslb.com/u1.jpg"},
            USER_PLAIN: {"mid": str(USER_PLAIN), "uname": "路人甲", "avatar": "https://i0.hdslb.com/u3.jpg"},
            USER_XSS: {"mid": str(USER_XSS), "uname": f"路人{XSS}", "avatar": "https://i0.hdslb.com/u4.jpg"},
        }  # fmt: skip
        emote = {"[doge]": {"url": "https://i0.hdslb.com/bfs/emote/doge.png"}}
        picture = {"img_src": "https://i0.hdslb.com/bfs/p.jpg", "img_width": 640, "img_height": 360}
        specs: list[tuple[int, int, str, int, int, CommentFlag, dict[str, Any]]] = [
            (1, UP_MAIN, "置顶评论：欢迎观看", 10, 3, CommentFlag.TOP, {}),
            (2, USER_PLAIN, "UP 赞过的评论[doge]", 500, 2, CommentFlag.UP_LIKE, {"emote": emote}),
            (3, USER_PLAIN, "带图评论", 300, 0, CommentFlag(0), {"pictures": [picture]}),
            (4, USER_XSS, f"注入评论{XSS}", 200, 0, CommentFlag(0), {}),
            *[
                (100 + n, USER_PLAIN, f"普通评论 {n:02d}", n, 0, CommentFlag(0), {})
                for n in range(25)
            ],
        ]
        rows = []
        for rpid, mid, message, like, rcount, flags, extra in specs:
            reply = {
                "rpid": rpid,
                "oid": AID_MAIN,
                "type": 1,
                "mid": mid,
                "ctime": int((NOW - timedelta(hours=rpid)).timestamp()),
                "like": like,
                "rcount": rcount,
                "member": members[mid],
                "content": {"message": message, **extra},
            }
            rows.append(comment_row(reply, flags, NOW))
        for rpid, mid, message in SUB_REPLIES:
            reply = {
                "rpid": rpid,
                "oid": AID_MAIN,
                "type": 1,
                "mid": mid,
                "root": RPID_WITH_REPLIES,
                "parent": RPID_WITH_REPLIES,
                "dialog": rpid,
                "ctime": int((NOW - timedelta(minutes=300 - rpid)).timestamp()),
                "like": rpid % 10,
                "member": members[mid],
                "content": {"message": message},
            }
            rows.append(comment_row(reply, CommentFlag(0), NOW))
        for rpid, mid, message in SEARCH_COMMENTS:
            reply = {
                "rpid": rpid,
                "oid": AID_DELETED,
                "type": 1,
                "mid": mid,
                "ctime": int((NOW - timedelta(minutes=rpid)).timestamp()),
                "like": 1,
                "member": members[mid],
                "content": {"message": message},
            }
            rows.append(comment_row(reply, CommentFlag(0), NOW))
        async with self.db.write() as session:
            await upsert_users(session, members.values())
            session.add_all(Comment(**row) for row in rows)
            video = await session.get(Video, AID_MAIN)
            assert video is not None
            video.comment_total = len(specs) + 10
            video.comment_partial = False
            video.comment_full_capped = True
            video.comment_fetched_at = NOW - timedelta(hours=3)
        await self._comment_snapshot(len(specs) + 10, NOW - timedelta(hours=3))

    async def _comment_snapshot(self, total: int, fetched_at: datetime) -> None:
        """A comments/*.json.zst snapshot like CommentService writes, for /compat/reply."""
        page = json.loads((FIXTURES / "reply.json").read_text())["data"]
        page["cursor"].update(all_count=total, is_end=False)
        page.update(replies=[], top_replies=[], upper={"mid": UP_MAIN})
        snapshot = {
            "fetched_at": fetched_at.isoformat(),
            "type": 1,
            "oid": AID_MAIN,
            "mode": 3,
            "limit": 200,
            "logged_in": True,
            "partial": False,
            "pages": [page],
        }
        body = json.dumps(snapshot, ensure_ascii=False).encode()
        await self.storage.append_zst(self.storage.comments_path(av2bv(AID_MAIN), fetched_at), body)

    async def _jobs_and_tokens(self) -> None:
        def job(job_type: JobType, aid: int, status: JobStatus, **extra: Any) -> Job:
            priority = {
                JobType.DOWNLOAD: Priority.DOWNLOAD,
                JobType.DANMAKU_HISTORY: Priority.BACKFILL,
                JobType.COMMENT_FULL: Priority.BACKFILL,
            }.get(job_type, Priority.REFRESH)
            return Job(
                type=job_type.value,
                target=str(aid),
                dedup_key=dedup_key_for(job_type.value, str(aid)),
                priority=priority,
                payload_json={"aid": aid, "bvid": av2bv(aid)},
                status=status,
                created_at=NOW - timedelta(hours=2),
                next_run_at=NOW + timedelta(minutes=10),
                **extra,
            )

        async with self.db.write() as session:
            session.add_all(
                [
                    job(JobType.DOWNLOAD, AID_PENDING, JobStatus.QUEUED),
                    job(JobType.DOWNLOAD, AID_MAIN, JobStatus.SUCCEEDED, attempts=1),
                    job(
                        JobType.META_REFRESH,
                        AID_DELETED,
                        JobStatus.FAILED,
                        attempts=5,
                        error=f"bilibili error -404 {XSS}",
                    ),
                    job(JobType.DANMAKU, AID_INVISIBLE, JobStatus.FAILED, attempts=3, error="503"),
                    job(JobType.DANMAKU_HISTORY, AID_MAIN, JobStatus.QUEUED),
                    job(JobType.COMMENT_FULL, AID_MAIN, JobStatus.QUEUED),
                    ApiToken(
                        name="油猴脚本",
                        scopes=[SCOPE_READ, SCOPE_ENQUEUE],
                        hash=hash_token(DEMO_TOKEN),
                        created_at=NOW - timedelta(days=3),
                    ),
                    ApiToken(
                        name="旧手机",
                        scopes=[SCOPE_READ],
                        hash=hash_token(REVOKED_TOKEN),
                        created_at=NOW - timedelta(days=10),
                        revoked_at=NOW - timedelta(days=1),
                    ),
                    ApiToken(
                        name="只读脚本",
                        scopes=[SCOPE_READ],
                        hash=hash_token(READ_ONLY_TOKEN),
                        created_at=NOW - timedelta(days=4),
                    ),
                ]
            )


def write_logs(log_dir: Path) -> None:
    log_dir.mkdir(parents=True, exist_ok=True)
    entries = [
        ("INFO", "bili_archive.runtime.worker", "job 2 download succeeded"),
        ("WARNING", "bili_archive.bili.client", "rate limited, backing off"),
        ("ERROR", "bili_archive.runtime.worker", f"job 3 meta_refresh failed: {XSS}"),
    ]
    lines = [
        json.dumps(
            {
                "ts": (NOW - timedelta(minutes=30 - n)).isoformat(timespec="milliseconds"),
                "level": level,
                "logger": logger,
                "message": message,
            },
            ensure_ascii=False,
        )
        for n, (level, logger, message) in enumerate(entries)
    ]
    with (log_dir / LOG_FILE).open("a", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + "\n")


def summary(password: str) -> dict[str, Any]:
    return {
        "password": password,
        "token": DEMO_TOKEN,
        "revoked_token": REVOKED_TOKEN,
        "read_only_token": READ_ONLY_TOKEN,
        "xss": XSS,
        "videos": {
            "main": av2bv(AID_MAIN),
            "deleted": av2bv(AID_DELETED),
            "invisible": av2bv(AID_INVISIBLE),
            "pending": av2bv(AID_PENDING),
            "disposable": av2bv(AID_DISPOSABLE),
        },
        "cids": {
            "main_p1": str(CID_MAIN_P1),
            "main_p1_old": str(CID_MAIN_P1_OLD),
            "main_p2": str(CID_MAIN_P2),
            "deleted": str(CID_DELETED),
        },
        "aids": {"main": str(AID_MAIN)},
        "unarchived": {
            "bvid": av2bv(AID_UNARCHIVED),
            "aid": str(AID_UNARCHIVED),
            "cid": str(CID_UNARCHIVED),
        },
        "reply_root": str(RPID_WITH_REPLIES),
        "long_seconds": LONG_SECONDS,
        "search_dm_seconds": SEARCH_DANMAKU[0][1] // 1000,
    }


async def seed(config_dir: Path, data_dir: Path, password: str = DEMO_PASSWORD) -> dict[str, Any]:
    db_path = config_dir / "app.db"
    if db_path.exists():
        raise SystemExit(f"{db_path} already exists; seed only into an empty config dir")
    migrate(db_path, config_dir / "backups")
    db = Database(db_path)
    try:
        with tempfile.TemporaryDirectory(prefix="seed-media-") as work:
            sources = await asyncio.to_thread(build_sources, Path(work))
            await Seeder(db, Storage(data_dir), sources).run()
        async with db.write() as session:
            await put_value(session, PASSWORD_HASH_KEY, hash_password(password))
    finally:
        await db.dispose()
    write_logs(config_dir / "logs")
    result = summary(password)
    (config_dir / "seed.json").write_text(json.dumps(result, ensure_ascii=False, indent=1))
    return result


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="python -m tests.seed_demo")
    parser.add_argument("config_dir", type=Path)
    parser.add_argument("data_dir", type=Path)
    parser.add_argument("--password", default=os.environ.get("ADMIN_PASSWORD") or DEMO_PASSWORD)
    args = parser.parse_args(argv)
    args.config_dir.mkdir(parents=True, exist_ok=True)
    args.data_dir.mkdir(parents=True, exist_ok=True)
    result = asyncio.run(seed(args.config_dir, args.data_dir, args.password))
    json.dump(result, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
