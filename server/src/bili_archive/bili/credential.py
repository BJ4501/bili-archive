from __future__ import annotations

import json
from dataclasses import dataclass, field, replace
from urllib.parse import urlsplit

AUTH_COOKIES = ("SESSDATA", "bili_jct", "DedeUserID", "DedeUserID__ckMd5", "sid")
REQUIRED_COOKIES = ("SESSDATA", "bili_jct")
_NETSCAPE_FIELDS = 7
_HTTPONLY_PREFIX = "#HttpOnly_"


class CookieParseError(ValueError):
    pass


@dataclass(frozen=True)
class Credential:
    cookies: dict[str, str] = field(default_factory=dict)
    refresh_token: str | None = None

    @property
    def csrf(self) -> str:
        return self.cookies.get("bili_jct", "")

    @property
    def mid(self) -> int | None:
        value = self.cookies.get("DedeUserID", "")
        return int(value) if value.isdigit() else None

    def merged(self, cookies: dict[str, str], refresh_token: str | None = None) -> Credential:
        return replace(
            self,
            cookies={**self.cookies, **filter_auth_cookies(cookies)},
            refresh_token=refresh_token or self.refresh_token,
        )

    def cookies_json(self) -> str:
        return json.dumps(self.cookies, separators=(",", ":"))

    @classmethod
    def from_stored(cls, cookies_json: str, refresh_token: str | None) -> Credential:
        return cls(json.loads(cookies_json), refresh_token or None)


def filter_auth_cookies(cookies: dict[str, str]) -> dict[str, str]:
    return {k: v for k, v in cookies.items() if k in AUTH_COOKIES and v}


def parse_cookie_header(text: str) -> dict[str, str]:
    cookies = {}
    for part in text.replace("\n", ";").split(";"):
        name, sep, value = part.strip().partition("=")
        if sep and name:
            cookies[name.strip()] = value.strip().strip('"')
    return cookies


def parse_netscape(text: str) -> dict[str, str]:
    cookies = {}
    for line in text.splitlines():
        line = line.strip()
        if line.startswith(_HTTPONLY_PREFIX):
            line = line[len(_HTTPONLY_PREFIX) :]
        elif not line or line.startswith("#"):
            continue
        fields = line.split("\t")
        if len(fields) != _NETSCAPE_FIELDS:
            continue
        domain, name, value = fields[0], fields[5], fields[6]
        if domain.lstrip(".").endswith("bilibili.com"):
            cookies[name] = value
    return cookies


def is_netscape(text: str) -> bool:
    return any(len(line.split("\t")) == _NETSCAPE_FIELDS for line in text.splitlines())


def parse_cookie_text(text: str) -> dict[str, str]:
    """F-AUTH-2: a `Cookie:` header value or a Netscape cookies.txt; keeps auth cookies only."""
    text = text.strip()
    if text.lower().startswith("cookie:"):
        text = text[len("cookie:") :]
    raw = parse_netscape(text) if is_netscape(text) else parse_cookie_header(text)
    cookies = filter_auth_cookies(raw)
    missing = [name for name in REQUIRED_COOKIES if name not in cookies]
    if missing:
        raise CookieParseError(f"missing cookies: {', '.join(missing)}")
    return cookies


def cookies_from_url(url: str) -> dict[str, str]:
    """Cross-domain login url params, kept percent-encoded exactly as Set-Cookie sends them."""
    pairs = (part.partition("=") for part in urlsplit(url).query.split("&"))
    return filter_auth_cookies({name: value for name, _, value in pairs})
