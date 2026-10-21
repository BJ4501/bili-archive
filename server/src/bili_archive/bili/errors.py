from __future__ import annotations


class BiliError(Exception):
    pass


class BiliApiError(BiliError):
    def __init__(self, endpoint: str, code: int, message: str = "") -> None:
        super().__init__(f"{endpoint}: code {code} {message}".strip())
        self.endpoint = endpoint
        self.code = code
        self.message = message


class NotLoggedInError(BiliApiError):
    pass


class RiskControlError(BiliError):
    """-412/-352/HTTP 412/captcha: the circuit breaker has been tripped (F-JOB-5)."""

    def __init__(self, endpoint: str, reason: str) -> None:
        super().__init__(f"{endpoint}: risk control ({reason})")
        self.endpoint = endpoint
        self.reason = reason


class CircuitOpenError(BiliError):
    def __init__(self, retry_at: float, reason: str) -> None:
        super().__init__(f"bilibili requests paused ({reason})")
        self.retry_at = retry_at
        self.reason = reason


class TransportError(BiliError):
    pass
