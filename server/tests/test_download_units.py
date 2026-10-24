import json
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path
from xml.etree import ElementTree as ET

import pytest

from bili_archive.archive.storage import Storage
from bili_archive.config import RuntimeSettings
from bili_archive.db.enums import TrackKind
from bili_archive.db.models import MediaTrack
from bili_archive.download.export import cleanup_exports, pick_audio, pick_video
from bili_archive.download.fetcher import ByteRateLimiter, parse_content_range
from bili_archive.download.fmp4 import (
    codec_string,
    derive_segment_base,
    sidx_references_moofs,
    verify_segment_base,
)
from bili_archive.download.mpd import MPD_NS, build_mpd
from bili_archive.download.select import (
    Preferences,
    available_qn,
    higher_undownloaded,
    looks_logged_out,
    policy_cap,
    select_tracks,
    strongest_policy,
)
from bili_archive.download.service import duration_ok, durl_audio_id, is_interactive
from bili_archive.download.streams import (
    DashTrack,
    expiring,
    is_p2p_host,
    parse_playurl,
    rank_urls,
    url_deadline,
)
from bili_archive.download.subtitles import (
    bcc_to_vtt,
    parse_vtt_timestamp,
    safe_lang,
    vtt_timestamp,
    vtt_to_bcc,
)
from bili_archive.tokens import UrlSigner, hash_token

from .bili_fixtures import RAW_DIR
from .conftest import TEST_SECRET
from .media_fixtures import MediaSet, playurl_data

NOW = datetime(2026, 10, 21, 4, 0, tzinfo=UTC)


def recorded() -> dict:
    return json.loads((RAW_DIR / "playurl.json").read_text())["data"]


def track(qn: int, codecid: int, kind: TrackKind = TrackKind.VIDEO, **raw: object) -> DashTrack:
    codecs = {7: "avc1.640032", 12: "hvc1.1.6.L150.90", 13: "av01.0.08M.08", 0: "mp4a.40.2"}
    base = {"id": qn, "codecid": codecid, "codecs": codecs[codecid], "baseUrl": "https://u/x"}
    return DashTrack.parse(kind, base | raw)


# --- streams ---------------------------------------------------------------------


def test_cdn_ranking_prefers_upos_and_avoids_p2p() -> None:
    upos = "https://upos-sz-mirrorcos.bilivideo.com/a.m4s"
    other = "https://cn-gdfs-ct-01-01.bilivideo.com/a.m4s"
    mcdn = "https://xy1x2x3x4xy.mcdn.bilivideo.cn:4483/a.m4s"
    pcdn = "https://1.2.3.4:8082/a.m4s"
    assert is_p2p_host("xy1x2x3x4xy.mcdn.bilivideo.cn") and is_p2p_host("1.2.3.4")
    assert not is_p2p_host("upos-sz-mirrorcos.bilivideo.com")
    assert rank_urls([mcdn, other, upos, upos]) == [upos, other]
    assert rank_urls([mcdn, pcdn]) == [mcdn, pcdn]


def test_deadline_parsing() -> None:
    deadline = url_deadline("https://h/x.m4s?e=1&deadline=1792561776&x=2")
    assert deadline == datetime.fromtimestamp(1792561776, UTC)
    assert url_deadline("https://h/x.m4s") is None
    assert expiring(NOW + timedelta(minutes=9), NOW)
    assert not expiring(NOW + timedelta(minutes=11), NOW)
    assert not expiring(None, NOW)


def test_parse_recorded_playurl() -> None:
    playurl = parse_playurl(recorded())
    assert playurl.is_dash and playurl.quality == 32
    assert [(t.id, t.codecid) for t in playurl.video][:3] == [(32, 7), (32, 12), (32, 13)]
    first = playurl.video[0]
    assert (first.init_range, first.index_range) == ("0-914", "915-1038")
    assert first.frame_rate == "30.000" and (first.width, first.height) == (852, 480)
    assert all(u.split("/")[2].startswith("upos-") for u in first.urls) and len(first.urls) == 2
    assert playurl.deadline == datetime.fromtimestamp(1792561776, UTC)
    description = first.description()
    assert "baseUrl" not in description and "backup_url" not in description
    assert description["segment_base"] == {"initialization": "0-914", "index_range": "915-1038"}
    assert playurl.extra_audio == [] and playurl.durl == []


def test_recorded_guest_playurl_is_detected_as_logged_out() -> None:
    playurl = parse_playurl(recorded())
    prefs = Preferences(cap=80)
    assert looks_logged_out(playurl, prefs)
    assert not looks_logged_out(playurl, Preferences(cap=32))
    selection = select_tracks(playurl, prefs)
    assert selection is not None
    assert (selection.video.id, selection.video.codecid) == (32, 7)
    assert selection.audio is not None and selection.audio.id == 30280


def test_extra_audio_tracks() -> None:
    data = playurl_data([track(80, 7).raw], [track(30280, 0, TrackKind.AUDIO).raw])
    data["dash"]["dolby"] = {"type": 1, "audio": [{"id": 30250, "codecs": "ec-3", "baseUrl": "u"}]}
    data["dash"]["flac"] = {"audio": {"id": 30251, "codecs": "fLaC", "baseUrl": "u"}}
    playurl = parse_playurl(data)
    assert [t.role for t in playurl.extra_audio] == ["dolby", "flac"]
    plain = select_tracks(playurl, Preferences(cap=80))
    rich = select_tracks(playurl, Preferences(cap=80, extra_audio=True))
    assert plain is not None and len(plain.tracks) == 2
    assert rich is not None and [t.id for t in rich.tracks] == [80, 30280, 30250, 30251]


# --- selection (F-DL-3) ------------------------------------------------------------


def test_policy_parsing() -> None:
    assert policy_cap("best") is None
    assert policy_cap("max:1080p") == 80 and policy_cap("max:4K") == 120
    assert policy_cap("max:1080p+") == 112 and policy_cap("max:64") == 64
    with pytest.raises(ValueError):
        policy_cap("max:huge")
    assert strongest_policy("max:1080p", []) == "max:1080p"
    assert strongest_policy("max:1080p", [None, "max:720p"]) == "max:720p"
    assert strongest_policy("max:1080p", ["max:720p", "best", "max:4k"]) == "best"


def test_quality_first_then_codec() -> None:
    tracks = [track(120, 7), track(80, 13), track(80, 12), track(80, 7), track(64, 7)]
    default = Preferences(cap=80)
    assert select_video_key(tracks, default) == (80, 7)
    assert select_video_key(tracks, Preferences(cap=80, codecs=("av1", "hevc"))) == (80, 13)
    assert select_video_key(tracks, Preferences(cap=None)) == (120, 7)
    assert select_video_key(tracks, Preferences(cap=64, codecs=("hevc",))) == (64, 7)
    assert select_video_key([track(120, 7)], default) == (120, 7)


def select_video_key(tracks: list[DashTrack], prefs: Preferences) -> tuple[int, int]:
    data = playurl_data([t.raw for t in tracks], [])
    selection = select_tracks(parse_playurl(data), prefs)
    assert selection is not None
    return selection.video.id, selection.video.codecid


def test_hdr_and_dolby_vision_off_by_default() -> None:
    tracks = [track(126, 12), track(125, 12), track(120, 12), track(80, 7)]
    assert select_video_key(tracks, Preferences(cap=None)) == (120, 12)
    assert select_video_key(tracks, Preferences(cap=None, hdr=True)) == (126, 12)


def test_default_audio_is_aac() -> None:
    audio = [
        track(30216, 0, TrackKind.AUDIO, bandwidth=60000),
        track(30280, 0, TrackKind.AUDIO, bandwidth=190000),
        track(30232, 0, TrackKind.AUDIO, bandwidth=130000),
    ]
    data = playurl_data([track(80, 7).raw], [t.raw for t in audio])
    selection = select_tracks(parse_playurl(data), Preferences(cap=80))
    assert selection is not None and selection.audio is not None and selection.audio.id == 30280


def test_runtime_defaults() -> None:
    prefs = Preferences.from_runtime(RuntimeSettings())
    assert prefs == Preferences(cap=80, codecs=("avc", "hevc", "av1"))
    assert prefs.request_qn == 80 and Preferences(cap=None).request_qn == 127
    assert Preferences.from_runtime(RuntimeSettings(), "max:720p").cap == 64
    with pytest.raises(ValueError):
        RuntimeSettings(codec_preference="avc,mpeg2")
    with pytest.raises(ValueError):
        RuntimeSettings(quality_policy="1080")


def test_quality_probe_helpers() -> None:
    playurl = parse_playurl(playurl_data([track(64, 7).raw, track(80, 7).raw], []))
    assert available_qn(playurl, Preferences(cap=80)) == 80
    assert available_qn(playurl, Preferences(cap=64)) == 64
    assert higher_undownloaded([80, 64, 32], 64, Preferences(cap=80))
    assert not higher_undownloaded([80, 64, 32], 80, Preferences(cap=None))
    assert not higher_undownloaded([116, 80, 64], 80, Preferences(cap=80))
    assert not higher_undownloaded([126, 125, 120], 120, Preferences(cap=None))
    assert higher_undownloaded([126, 125, 120], 120, Preferences(cap=None, hdr=True))


# --- media helpers -------------------------------------------------------------------


def test_fmp4_helpers(media: MediaSet) -> None:
    base = derive_segment_base(media.video)
    assert verify_segment_base(media.video, base.initialization, base.index_range)
    assert not verify_segment_base(media.video, "0-10", base.index_range)
    assert not verify_segment_base(media.video_alt, base.initialization, base.index_range)
    assert verify_segment_base(media.video, None, None)
    assert sidx_references_moofs(media.video) and sidx_references_moofs(media.audio)
    init = media.video.read_bytes()[: int(base.initialization.split("-")[1]) + 1]
    assert codec_string(init, "h264") == "avc1.64000D"
    assert codec_string(b"", "aac", "HE-AAC") == "mp4a.40.5"


def test_small_helpers() -> None:
    assert duration_ok(4.02, 4) and duration_ok(61.0, 60) and not duration_ok(10.0, 4)
    assert not duration_ok(0.0, None) and duration_ok(3.0, None)
    assert durl_audio_id(64_000) == 30216 and durl_audio_id(320_000) == 30280
    assert is_interactive({"source": "view", "data": {"rights": {"is_stein_gate": 1}}})
    assert not is_interactive({"source": "fav_list", "data": {"rights": {"is_stein_gate": 1}}})
    assert parse_content_range("bytes 0-9/100") == (0, 9, 100)
    assert parse_content_range("bytes 0-9/*") == (0, 9, None)
    assert parse_content_range("garbage") is None


def test_bandwidth_limiter() -> None:
    now = [0.0]
    limiter = ByteRateLimiter(1000, clock=lambda: now[0])
    assert limiter.reserve(500) == 0.0
    assert limiter.reserve(1000) == pytest.approx(1.0)
    now[0] = 10.0
    assert limiter.reserve(100) == 0.0
    assert ByteRateLimiter(0).reserve(10**9) == 0.0


def test_vtt_conversion() -> None:
    assert vtt_timestamp(3725.5) == "01:02:05.500"
    bcc = {"body": [{"from": 0, "to": 1.2, "content": "a\nb"}, {"from": 2, "to": 3, "content": ""}]}
    assert bcc_to_vtt(bcc) == (
        "WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.200\na\nb\n\n2\n00:00:02.000 --> 00:00:03.000\n \n"
    )
    assert safe_lang("zh-CN") == "zh-CN" and safe_lang("../x") == "___x"


def test_vtt_to_bcc_round_trip() -> None:
    assert parse_vtt_timestamp("01:02:05.500") == 3725.5
    assert parse_vtt_timestamp("02:05,25") == 125.25
    bcc = {"body": [{"from": 0.25, "to": 1.2, "content": "a <b> & c\nd"}, {"from": 2, "to": 3}]}
    back = vtt_to_bcc(bcc_to_vtt(bcc), "zh-CN")
    assert back["lang"] == "zh-CN" and back["font_size"] == 0.4
    assert [(c["from"], c["to"], c["content"], c["sid"]) for c in back["body"]] == [
        (0.25, 1.2, "a <b> & c\nd", 1),
        (2.0, 3.0, "", 2),
    ]
    vtt = "\ufeffWEBVTT\r\n\r\nNOTE x\r\n\r\n00:01.000 --> 00:02.000 align:start\r\nhi\r\n"
    assert [(c["from"], c["to"], c["content"]) for c in vtt_to_bcc(vtt, "en")["body"]] == [
        (1.0, 2.0, "hi")
    ]


def test_url_signer() -> None:
    signer = UrlSigner(TEST_SECRET)
    query = dict(p.split("=", 1) for p in signer.signed_query("/media/track/5", 3, NOW).split("&"))
    exp, sig = int(query["exp"]), query["sig"]
    assert exp == int((NOW + timedelta(hours=6)).timestamp()) and query["tid"] == "3"
    assert signer.verify("/media/track/5", exp, 3, sig, NOW)
    assert not signer.verify("/media/track/6", exp, 3, sig, NOW)
    assert not signer.verify("/media/track/5", exp, 4, sig, NOW)
    assert not signer.verify("/media/track/5", exp, 3, sig, NOW + timedelta(hours=7))
    assert not UrlSigner("another-secret-0123456789").verify("/media/track/5", exp, 3, sig, NOW)
    assert hash_token("abc") != hash_token("abd") and len(hash_token("abc")) == 64


def stored(id_: int, kind: TrackKind, qn: int, codecid: int, **kw: object) -> MediaTrack:
    codecs = {7: "avc1.64001F", 12: "hvc1.1.6.L120.90", 0: "mp4a.40.2"}[codecid]
    values = {"codecs": codecs, "bandwidth": 1000 * id_, "is_primary": True, "init_range": "0-914"}
    values |= {"index_range": "915-1038", "width": 852, "height": 480, "frame_rate": "30.000"}
    return MediaTrack(
        id=id_, cid=1, kind=kind, bili_id=qn, codecid=codecid, path=f"x{id_}",
        **(values | kw),
    )  # fmt: skip


def test_mpd() -> None:
    tracks = [
        stored(1, TrackKind.VIDEO, 32, 7),
        stored(2, TrackKind.VIDEO, 32, 12),
        stored(3, TrackKind.VIDEO, 16, 7, is_primary=False),
        stored(4, TrackKind.AUDIO, 30280, 0),
    ]
    root = ET.fromstring(build_mpd(tracks, 31.9, lambda t: f"/media/track/{t.id}"))
    ns = {"d": MPD_NS}
    assert root.get("type") == "static" and root.get("mediaPresentationDuration") == "PT31.900S"
    sets = root.findall("d:Period/d:AdaptationSet", ns)
    assert [(s.get("contentType"), len(s)) for s in sets] == [
        ("video", 2),
        ("video", 1),
        ("audio", 1),
    ]
    rep = sets[0].find("d:Representation", ns)
    assert rep is not None
    assert rep.attrib == {
        "id": "1",
        "bandwidth": "1000",
        "codecs": "avc1.64001F",
        "width": "852",
        "height": "480",
        "frameRate": "30.000",
    }
    assert rep.findtext("d:BaseURL", namespaces=ns) == "/media/track/1"
    segment = rep.find("d:SegmentBase", ns)
    assert segment is not None and segment.get("indexRange") == "915-1038"
    init = segment.find("d:Initialization", ns)
    assert init is not None and init.get("range") == "0-914"
    audio = sets[2].find("d:Representation", ns)
    assert audio is not None and "width" not in audio.attrib


def test_export_track_choice() -> None:
    tracks = [
        stored(1, TrackKind.VIDEO, 64, 7, is_primary=False),
        stored(2, TrackKind.VIDEO, 80, 12),
        stored(3, TrackKind.VIDEO, 80, 7),
        stored(4, TrackKind.AUDIO, 30280, 0),
        stored(5, TrackKind.AUDIO, 30250, 0, codecs="ec-3", is_primary=False),
    ]
    picked = pick_video(tracks, None, ["avc", "hevc"])
    assert picked is not None and picked.id == 3
    picked = pick_video(tracks, 64, ["avc"])
    assert picked is not None and picked.id == 1
    assert pick_video(tracks, 16, ["avc"]) is None
    audio = pick_audio(tracks)
    assert audio is not None and audio.id == 4


def test_export_cleanup(tmp_path: Path) -> None:
    storage = Storage(tmp_path)
    storage.export_dir.mkdir(parents=True)
    old, fresh = storage.export_dir / "old.mp4", storage.export_dir / "fresh.mp4"
    old.write_bytes(b"x")
    fresh.write_bytes(b"y")
    os.utime(old, (1000.0, 1000.0))
    os.utime(fresh, (1000.0 + 3600, 1000.0 + 3600))
    assert cleanup_exports(storage, 1000.0 + 25 * 3600) == 1
    assert not old.exists() and fresh.exists()
    assert cleanup_exports(Storage(tmp_path / "none"), 0) == 0
