from datetime import UTC, datetime, timedelta

import pytest

from bili_archive.db.enums import RefreshTarget, RemoteStatus
from bili_archive.jobs.policy import (
    DORMANT_RECHECK,
    base_time,
    jittered,
    next_quality_probe,
    quality_probe_times,
    refresh_interval,
    retry_delay,
    reviewing_interval,
)

D = timedelta(days=1)
T0 = datetime(2026, 1, 1, tzinfo=UTC)


def test_retry_delays_follow_f_dl_8() -> None:
    delays = [retry_delay(n) for n in range(1, 7)]
    assert delays == [
        timedelta(minutes=1),
        timedelta(minutes=5),
        timedelta(minutes=30),
        timedelta(hours=2),
        timedelta(hours=12),
        None,
    ]
    assert retry_delay(0) is None


@pytest.mark.parametrize(("r", "factor"), [(0.0, 0.8), (0.5, 1.0), (0.999999, 1.2)])
def test_poll_jitter_is_plus_minus_20_percent(r: float, factor: float) -> None:
    result = jittered(timedelta(minutes=30), lambda: r)
    assert result.total_seconds() == pytest.approx(1800 * factor, abs=0.01)


def test_base_time_is_latest_of_pubdate_and_fav_time() -> None:
    assert base_time(T0, T0 + D) == T0 + D
    assert base_time(T0 + D, T0) == T0 + D
    assert base_time(None, T0) == T0
    assert base_time(None, None) is None


@pytest.mark.parametrize(
    ("age_days", "danmaku", "comment"),
    [(0, 1, 1), (6.9, 1, 1), (7, 3, 7), (29, 3, 7), (30, 14, 30), (364, 14, 30), (365, 60, 90)],
)
def test_heat_decay(age_days: float, danmaku: int, comment: int) -> None:
    age = age_days * D
    assert refresh_interval(RefreshTarget.DANMAKU, age) == danmaku * D
    assert refresh_interval(RefreshTarget.COMMENT, age) == comment * D
    assert refresh_interval(RefreshTarget.META, age) == danmaku * D


@pytest.mark.parametrize("status", [RemoteStatus.DELETED, RemoteStatus.INVISIBLE])
def test_dead_videos_stop_danmaku_and_comment_refresh(status: RemoteStatus) -> None:
    assert refresh_interval(RefreshTarget.DANMAKU, D, status) is None
    assert refresh_interval(RefreshTarget.COMMENT, D, status) is None
    assert refresh_interval(RefreshTarget.META, D, status) == DORMANT_RECHECK


def test_reviewing_meta_backs_off() -> None:
    assert reviewing_interval(0) == timedelta(hours=6)
    assert reviewing_interval(2) == timedelta(hours=24)
    assert reviewing_interval(10) == 7 * D
    assert refresh_interval(RefreshTarget.META, D, RemoteStatus.REVIEWING, 1) == timedelta(hours=12)


def test_quality_probe_schedule() -> None:
    assert quality_probe_times(T0) == [
        T0 + timedelta(hours=6),
        T0 + timedelta(hours=24),
        T0 + timedelta(hours=48),
    ]
    assert next_quality_probe(T0, T0) == T0 + timedelta(hours=6)
    assert next_quality_probe(T0, T0 + timedelta(hours=6)) == T0 + timedelta(hours=24)
    assert next_quality_probe(T0, T0 + timedelta(hours=48)) is None
