import pytest

from bili_archive.bili.circuit import CircuitBreaker, CircuitState
from bili_archive.bili.errors import CircuitOpenError


class Clock:
    def __init__(self) -> None:
        self.now = 1_000_000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock() -> Clock:
    return Clock()


def make(clock: Clock, rng: float = 0.0) -> CircuitBreaker:
    return CircuitBreaker(clock=clock, rng=lambda: rng)


def test_closed_allows_requests(clock: Clock) -> None:
    breaker = make(clock)
    assert breaker.check() is False
    breaker.raise_if_paused()


@pytest.mark.parametrize(("rng", "pause"), [(0.0, 1800), (1.0, 3600), (0.5, 2700)])
def test_trip_pauses_30_to_60_minutes(clock: Clock, rng: float, pause: float) -> None:
    breaker = make(clock, rng)
    assert breaker.trip("code -352")
    assert breaker.state is CircuitState.OPEN
    with pytest.raises(CircuitOpenError) as info:
        breaker.check()
    assert info.value.retry_at == clock.now + pause
    assert info.value.reason == "code -352"
    clock.now += pause - 1
    with pytest.raises(CircuitOpenError):
        breaker.raise_if_paused()


def test_second_trip_while_open_is_ignored(clock: Clock) -> None:
    breaker = make(clock)
    breaker.trip("http 412")
    assert breaker.trip("http 412") is False
    assert breaker.snapshot()["trips"] == 1


def test_half_open_probes_then_close(clock: Clock) -> None:
    breaker = make(clock)
    breaker.trip("http 412")
    clock.now += 1800
    assert breaker.check() is True
    assert breaker.state is CircuitState.HALF_OPEN
    with pytest.raises(CircuitOpenError):
        breaker.check()
    assert breaker.record_success(True) is False
    assert breaker.check() is True
    assert breaker.record_success(True) is True
    assert breaker.state is CircuitState.CLOSED
    assert breaker.check() is False


def test_probe_failure_doubles_pause(clock: Clock) -> None:
    breaker = make(clock)
    breaker.trip("code -412")
    clock.now += 1800
    assert breaker.check() is True
    breaker.trip("code -412")
    assert breaker.snapshot()["level"] == 1
    assert breaker.status()["retry_in"] == 3600
    clock.now += 3600
    assert breaker.check() is True
    breaker.trip("code -412")
    assert breaker.status()["retry_in"] == 7200


def test_pause_is_capped(clock: Clock) -> None:
    breaker = CircuitBreaker(clock=clock, rng=lambda: 1.0, max_pause=5000)
    breaker.trip("x")
    clock.now += 3600
    breaker.check()
    breaker.trip("x")
    assert breaker.status()["retry_in"] == 5000


def test_level_memory(clock: Clock) -> None:
    breaker = make(clock)
    breaker.trip("x")
    clock.now += 1800
    for _ in range(2):
        breaker.check()
        breaker.record_success(True)
    clock.now += 60
    breaker.trip("x")
    assert breaker.snapshot()["level"] == 1
    clock.now += 3600
    for _ in range(2):
        breaker.check()
        breaker.record_success(True)
    clock.now += 7 * 3600
    breaker.trip("x")
    assert breaker.snapshot()["level"] == 0


def test_released_probe_allows_next(clock: Clock) -> None:
    breaker = make(clock)
    breaker.trip("x")
    clock.now += 1800
    assert breaker.check() is True
    breaker.release(True)
    assert breaker.check() is True


def test_snapshot_restore_keeps_pause(clock: Clock) -> None:
    breaker = make(clock)
    breaker.trip("captcha")
    restored = make(clock)
    restored.restore(breaker.snapshot())
    assert restored.state is CircuitState.OPEN
    with pytest.raises(CircuitOpenError):
        restored.check()
    status = restored.status()
    assert status["reason"] == "captcha"
    assert status["notice"]
    assert status["retry_in"] == 1800


def test_reset(clock: Clock) -> None:
    breaker = make(clock)
    breaker.trip("x")
    breaker.reset()
    assert breaker.check() is False
    assert breaker.status()["notice"] == ""
