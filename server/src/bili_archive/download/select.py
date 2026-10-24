"""Track selection (F-DL-3): quality cap first, then codec preference; AAC as the main audio."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass

from ..config import RuntimeSettings
from .streams import DashTrack, Playurl

QN_LABELS: dict[str, int] = {
    "240p": 6,
    "360p": 16,
    "480p": 32,
    "720p": 64,
    "720p60": 74,
    "1080p": 80,
    "1080p+": 112,
    "1080p60": 116,
    "4k": 120,
    "hdr": 125,
    "dolby": 126,
    "8k": 127,
}
BEST_QN = 127
HDR_QNS = frozenset({125, 126})
GUEST_MAX_QN = 32
CODEC_IDS = {"avc": 7, "hevc": 12, "av1": 13}


def policy_cap(policy: str) -> int | None:
    """`best` -> None (no cap); `max:<label|qn>` -> qn."""
    policy = policy.strip().lower()
    if policy == "best":
        return None
    _, _, label = policy.partition(":")
    if label.isdigit():
        return int(label)
    if label not in QN_LABELS:
        raise ValueError(f"unknown quality {label!r}")
    return QN_LABELS[label]


def strongest_policy(default: str, overrides: Iterable[str | None]) -> str:
    """A video in several folders follows the most generous folder override."""
    chosen = [p for p in overrides if p]
    if not chosen:
        return default
    return max(chosen, key=lambda p: policy_cap(p) or BEST_QN + 1)


@dataclass(frozen=True)
class Preferences:
    cap: int | None
    codecs: tuple[str, ...] = ("avc", "hevc", "av1")
    hdr: bool = False
    extra_audio: bool = False

    @classmethod
    def from_runtime(cls, runtime: RuntimeSettings, policy: str | None = None) -> Preferences:
        return cls(
            cap=policy_cap(policy or runtime.quality_policy),
            codecs=tuple(runtime.codec_preference),
            hdr=runtime.hdr,
            extra_audio=runtime.extra_audio,
        )

    @property
    def request_qn(self) -> int:
        return BEST_QN if self.cap is None else self.cap

    def allows(self, qn: int) -> bool:
        return (self.hdr or qn not in HDR_QNS) and (self.cap is None or qn <= self.cap)


@dataclass(frozen=True)
class Selection:
    video: DashTrack
    audio: DashTrack | None
    extras: tuple[DashTrack, ...] = ()

    @property
    def tracks(self) -> list[DashTrack]:
        main = [self.video] + ([self.audio] if self.audio else [])
        return main + list(self.extras)


def _codec_rank(track: DashTrack, codecs: tuple[str, ...]) -> int:
    order = [CODEC_IDS[c] for c in codecs if c in CODEC_IDS]
    return order.index(track.codecid) if track.codecid in order else len(order)


def select_video(tracks: list[DashTrack], prefs: Preferences) -> DashTrack | None:
    allowed = [t for t in tracks if prefs.allows(t.id)]
    if not allowed:
        sdr = [t for t in tracks if t.id not in HDR_QNS] or tracks
        lowest = min((t.id for t in sdr), default=None)
        allowed = [t for t in sdr if t.id == lowest]
    if not allowed:
        return None
    best = max(t.id for t in allowed)
    return min((t for t in allowed if t.id == best), key=lambda t: _codec_rank(t, prefs.codecs))


def select_audio(tracks: list[DashTrack]) -> DashTrack | None:
    aac = [t for t in tracks if t.codecs.startswith("mp4a")] or tracks
    return max(aac, key=lambda t: (t.bandwidth, t.id), default=None)


def select_tracks(playurl: Playurl, prefs: Preferences) -> Selection | None:
    video = select_video(playurl.video, prefs)
    if video is None:
        return None
    extras = tuple(playurl.extra_audio) if prefs.extra_audio else ()
    return Selection(video, select_audio(playurl.audio), extras)


def available_qn(playurl: Playurl, prefs: Preferences) -> int:
    """Best quality the policy would take from this response."""
    if playurl.is_dash:
        video = select_video(playurl.video, prefs)
        return video.id if video else 0
    return playurl.quality


def looks_logged_out(playurl: Playurl, prefs: Preferences) -> bool:
    """Guests get at most 480P even when higher qualities exist (M0 §3.4)."""
    offered = max((t.id for t in playurl.video), default=playurl.quality)
    higher_exists = any(q > GUEST_MAX_QN and prefs.allows(q) for q in playurl.accept_quality)
    return offered <= GUEST_MAX_QN and higher_exists


def higher_undownloaded(accept_quality: Iterable[int], current_qn: int, prefs: Preferences) -> bool:
    """F-DL-11: playurl lists a quality the policy allows above the downloaded one."""
    return any(q > current_qn and prefs.allows(q) for q in accept_quality)
