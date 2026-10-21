from urllib.parse import parse_qs

import httpx
import pytest
import respx
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from bili_archive.bili import BiliClient, Credential, Fingerprint, auth
from bili_archive.bili.client import DEFAULT_UA
from bili_archive.bili.credential import (
    CookieParseError,
    cookies_from_url,
    parse_cookie_text,
)
from bili_archive.bili.errors import BiliApiError

from .bili_fixtures import (
    BILI_JCT,
    MID,
    NEW_REFRESH,
    OLD_REFRESH,
    QR_KEY,
    SESSDATA,
    envelope,
    install_login,
    install_refresh,
    qr_poll_response,
)

NETSCAPE = f"""# Netscape HTTP Cookie File
# This is a generated file!  Do not edit.

.bilibili.com\tTRUE\t/\tFALSE\t1807000000\tbuvid3\tsomebuvid
#HttpOnly_.bilibili.com\tTRUE\t/\tTRUE\t1807000000\tSESSDATA\t{SESSDATA}
.bilibili.com\tTRUE\t/\tFALSE\t1807000000\tbili_jct\t{BILI_JCT}
.bilibili.com\tTRUE\t/\tFALSE\t1807000000\tDedeUserID\t{MID}
.example.com\tTRUE\t/\tFALSE\t1807000000\tSESSDATA\tother
"""


@pytest.fixture
def ready(client: BiliClient) -> BiliClient:
    client.use(DEFAULT_UA, Fingerprint("b3", "b4", "1", "u", "t", 2**40), None)
    return client


def test_parse_cookie_header() -> None:
    text = f"Cookie: buvid3=x; SESSDATA={SESSDATA}; bili_jct={BILI_JCT}; DedeUserID={MID}; foo=bar"
    assert parse_cookie_text(text) == {
        "SESSDATA": SESSDATA,
        "bili_jct": BILI_JCT,
        "DedeUserID": str(MID),
    }


def test_parse_cookie_header_multiline_and_quotes() -> None:
    text = f'SESSDATA="{SESSDATA}"\nbili_jct={BILI_JCT}\n'
    assert parse_cookie_text(text) == {"SESSDATA": SESSDATA, "bili_jct": BILI_JCT}


def test_parse_netscape_cookies_txt() -> None:
    assert parse_cookie_text(NETSCAPE) == {
        "SESSDATA": SESSDATA,
        "bili_jct": BILI_JCT,
        "DedeUserID": str(MID),
    }


@pytest.mark.parametrize("text", ["", "foo=bar", f"SESSDATA={SESSDATA}", "not a cookie"])
def test_parse_rejects_incomplete(text: str) -> None:
    with pytest.raises(CookieParseError):
        parse_cookie_text(text)


def test_credential_properties() -> None:
    cred = Credential({"SESSDATA": "s", "bili_jct": "j", "DedeUserID": "42"}, "rt")
    assert (cred.csrf, cred.mid) == ("j", 42)
    assert Credential.from_stored(cred.cookies_json(), "rt") == cred
    merged = cred.merged({"SESSDATA": "s2", "buvid3": "x"}, "rt2")
    assert merged.cookies["SESSDATA"] == "s2" and "buvid3" not in merged.cookies
    assert merged.refresh_token == "rt2"
    assert Credential({"DedeUserID": "abc"}).mid is None


def test_cookies_from_cross_domain_url() -> None:
    url = f"https://passport.biligame.com/x?DedeUserID={MID}&SESSDATA={SESSDATA}&gourl=x"
    assert cookies_from_url(url) == {"DedeUserID": str(MID), "SESSDATA": SESSDATA}


async def test_qr_generate(ready: BiliClient, bili_mock: respx.MockRouter) -> None:
    install_login(bili_mock)
    ticket = await auth.qr_generate(ready)
    assert ticket.key == QR_KEY
    assert QR_KEY in ticket.url


@pytest.mark.parametrize(
    ("code", "state"),
    [
        (86101, auth.QrState.WAITING),
        (86090, auth.QrState.SCANNED),
        (86038, auth.QrState.EXPIRED),
    ],
)
async def test_qr_poll_pending_states(
    ready: BiliClient, bili_mock: respx.MockRouter, code: int, state: auth.QrState
) -> None:
    install_login(bili_mock)
    bili_mock["qr_poll"].mock(return_value=qr_poll_response(code, "msg"))
    result = await auth.qr_poll(ready, QR_KEY)
    assert result.state is state
    assert result.credential is None
    assert bili_mock["qr_poll"].calls.last.request.url.params["qrcode_key"] == QR_KEY


async def test_qr_poll_success(ready: BiliClient, bili_mock: respx.MockRouter) -> None:
    install_login(bili_mock)
    bili_mock["qr_poll"].mock(return_value=qr_poll_response(0))
    result = await auth.qr_poll(ready, QR_KEY)
    assert result.state is auth.QrState.SUCCESS
    assert result.credential is not None
    assert result.credential.cookies["SESSDATA"] == SESSDATA
    assert result.credential.cookies["sid"] == "abc123"
    assert result.credential.refresh_token == OLD_REFRESH
    assert result.credential.mid == MID


async def test_qr_poll_unknown_code(ready: BiliClient, bili_mock: respx.MockRouter) -> None:
    install_login(bili_mock)
    bili_mock["qr_poll"].mock(return_value=qr_poll_response(12345))
    with pytest.raises(BiliApiError):
        await auth.qr_poll(ready, QR_KEY)


async def test_login_info(ready: BiliClient, bili_mock: respx.MockRouter) -> None:
    assert (await auth.login_info(ready))["is_login"] is False
    bili_mock["nav"].mock(
        return_value=httpx.Response(
            200,
            json=envelope(
                {"isLogin": True, "mid": MID, "uname": "u", "vipStatus": 1, "wbi_img": {}}
            ),
        )
    )
    info = await auth.login_info(ready)
    assert info == {"is_login": True, "mid": MID, "uname": "u", "vip": 1}


def test_correspond_path_is_rsa_oaep_of_timestamp() -> None:
    private = rsa.generate_private_key(public_exponent=65537, key_size=1024)
    pem = private.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    path = auth.correspond_path(1792554570123, pem)
    oaep = padding.OAEP(mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None)
    assert private.decrypt(bytes.fromhex(path), oaep) == b"refresh_1792554570123"
    assert len(auth.correspond_path(1, auth.CORRESPOND_PUBLIC_KEY)) == 256
    assert path == path.lower()


def test_parse_refresh_csrf() -> None:
    assert auth.parse_refresh_csrf('<div id="1-name">abc123</div>') == "abc123"
    with pytest.raises(auth.RefreshError):
        auth.parse_refresh_csrf("<div id='other'></div>")


async def test_refresh_cookie_full_flow(ready: BiliClient, bili_mock: respx.MockRouter) -> None:
    install_refresh(bili_mock)
    old = Credential(
        {"SESSDATA": SESSDATA, "bili_jct": BILI_JCT, "DedeUserID": str(MID)}, OLD_REFRESH
    )
    ready.set_credential(old)
    assert await auth.cookie_info(ready) == (True, 1792554570123)
    refreshed = await auth.refresh_cookie(ready, old)

    assert bili_mock["cookie_info"].calls.last.request.url.params["csrf"] == BILI_JCT
    path = bili_mock["correspond"].calls.last.request.url.path
    assert len(path.rsplit("/", 1)[1]) == 256
    form = parse_qs(bili_mock["cookie_refresh"].calls.last.request.content.decode())
    assert form == {
        "csrf": [BILI_JCT],
        "refresh_csrf": ["fresh-csrf-token"],
        "source": ["main_web"],
        "refresh_token": [OLD_REFRESH],
    }
    assert (
        f"SESSDATA={SESSDATA}" in bili_mock["cookie_refresh"].calls.last.request.headers["cookie"]
    )
    confirm = bili_mock["confirm_refresh"].calls.last.request
    assert parse_qs(confirm.content.decode()) == {
        "csrf": ["fedcba9876543210fedcba9876543210"],
        "refresh_token": [OLD_REFRESH],
    }
    assert "SESSDATA=newsess%2C1" in confirm.headers["cookie"]
    assert refreshed.refresh_token == NEW_REFRESH
    assert refreshed.cookies["SESSDATA"] == "newsess%2C1"
    assert ready.credential == refreshed


async def test_refresh_requires_token(ready: BiliClient) -> None:
    with pytest.raises(auth.RefreshError):
        await auth.refresh_cookie(ready, Credential({"SESSDATA": "s", "bili_jct": "j"}))


async def test_refresh_rejected(ready: BiliClient, bili_mock: respx.MockRouter) -> None:
    install_refresh(bili_mock)
    bili_mock["cookie_refresh"].mock(
        return_value=httpx.Response(200, json=envelope(None, 86095, "refresh_csrf 错误"))
    )
    old = Credential({"SESSDATA": SESSDATA, "bili_jct": BILI_JCT}, OLD_REFRESH)
    ready.set_credential(old)
    with pytest.raises(auth.RefreshError, match="86095"):
        await auth.refresh_cookie(ready, old)
    assert not bili_mock["confirm_refresh"].called
    assert ready.credential == old


async def test_confirm_failure_keeps_new_session(
    ready: BiliClient, bili_mock: respx.MockRouter
) -> None:
    install_refresh(bili_mock)
    bili_mock["confirm_refresh"].mock(
        return_value=httpx.Response(200, json=envelope(None, -111, "csrf 校验失败"))
    )
    old = Credential({"SESSDATA": SESSDATA, "bili_jct": BILI_JCT}, OLD_REFRESH)
    ready.set_credential(old)
    refreshed = await auth.refresh_cookie(ready, old)
    assert refreshed.refresh_token == NEW_REFRESH
