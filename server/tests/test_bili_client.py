import time
from datetime import date

import httpx
import pytest
import respx

from bili_archive.bili import BiliClient, Credential, Fingerprint
from bili_archive.bili.client import DEFAULT_UA
from bili_archive.bili.errors import (
    BiliApiError,
    CircuitOpenError,
    NotLoggedInError,
    RiskControlError,
    TransportError,
)
from bili_archive.bili.fingerprint import gen_uuid, ticket_hexsign
from bili_archive.bili.wbi import WbiKeys

from .bili_fixtures import BILI_JCT, BUVID3, BUVID4, IMG_KEY, SESSDATA, envelope, nav_logged_out

VIEW_URL = "https://api.bilibili.com/x/web-interface/wbi/view"
PLAIN_URL = "https://api.bilibili.com/x/web-interface/view"


def ok(data: object = None) -> httpx.Response:
    return httpx.Response(200, json=envelope(data or {}))


async def test_spi_activation_precedes_first_request(
    client: BiliClient, bili_mock: respx.MockRouter
) -> None:
    route = bili_mock.get(PLAIN_URL).mock(return_value=ok({"aid": 1}))
    saved: list[Fingerprint] = []

    async def hook(fp: Fingerprint) -> None:
        saved.append(fp)

    client.on_fingerprint_change = hook
    assert await client.get(PLAIN_URL, params={"bvid": "BV1"}) == {"aid": 1}
    order = [call.request.url.path for call in bili_mock.calls]
    assert order == [
        "/x/frontend/finger/spi",
        "/bapis/bilibili.api.ticket.v1.Ticket/GenWebTicket",
        "/x/web-interface/view",
    ]
    fp = client.fingerprint
    assert (fp.buvid3, fp.buvid4, fp.b_nut) == (BUVID3, BUVID4, "1792554570")
    assert fp.uuid.endswith("infoc")
    assert fp.bili_ticket.startswith("eyJ")
    assert fp.ticket_expires == pytest.approx(time.time() + 259200, abs=5)
    assert saved[-1] == fp
    cookie = route.calls.last.request.headers["cookie"]
    assert f"buvid3={BUVID3}" in cookie and "bili_ticket=" in cookie and "_uuid=" in cookie
    assert client.wbi_keys is not None and client.wbi_keys.img_key == IMG_KEY


async def test_activated_fingerprint_skips_spi(
    client: BiliClient, bili_mock: respx.MockRouter
) -> None:
    client.use("UA/1", Fingerprint("b3", "b4", "1", "u", "tkt", int(time.time()) + 86400 * 2), None)
    bili_mock.get(PLAIN_URL).mock(return_value=ok())
    await client.get(PLAIN_URL)
    assert not bili_mock["spi"].called
    assert not bili_mock["ticket"].called


async def test_ticket_refreshed_when_near_expiry(
    client: BiliClient, bili_mock: respx.MockRouter
) -> None:
    client.use("UA/1", Fingerprint("b3", "b4", "1", "u", "old", int(time.time()) + 3600), None)
    client.set_credential(Credential({"SESSDATA": SESSDATA, "bili_jct": BILI_JCT}))
    bili_mock.get(PLAIN_URL).mock(return_value=ok())
    await client.get(PLAIN_URL)
    request = bili_mock["ticket"].calls.last.request
    params = request.url.params
    assert params["key_id"] == "ec02"
    assert params["csrf"] == BILI_JCT
    assert params["hexsign"] == ticket_hexsign(int(params["context[ts]"]))
    assert client.fingerprint.bili_ticket != "old"


async def test_ticket_failure_is_not_fatal(client: BiliClient, bili_mock: respx.MockRouter) -> None:
    bili_mock["ticket"].mock(return_value=httpx.Response(200, json=envelope(None, -400, "bad")))
    bili_mock.get(PLAIN_URL).mock(return_value=ok())
    await client.get(PLAIN_URL)
    await client.get(PLAIN_URL)
    assert client.fingerprint.activated
    assert bili_mock["ticket"].call_count == 1


async def test_spi_failure_blocks_requests(client: BiliClient, bili_mock: respx.MockRouter) -> None:
    bili_mock["spi"].mock(return_value=httpx.Response(200, json=envelope(None, -500, "err")))
    route = bili_mock.get(PLAIN_URL).mock(return_value=ok())
    with pytest.raises(BiliApiError):
        await client.get(PLAIN_URL)
    assert not route.called


def test_ticket_hexsign_and_uuid_format() -> None:
    assert (
        ticket_hexsign(1700000000)
        == "bb79f0d980ffbb51597aa1a3e8b55603025cc1322ac766f4c1a98852e6182514"
    )
    uuid = gen_uuid(1_700_000_012_345)
    head, _, tail = uuid.partition("infoc")
    assert tail == ""
    assert [len(g) for g in head[:-5].split("-")] == [8, 4, 4, 4, 12]
    assert head[-5:] == "12345"


async def test_headers_ua_referer_and_cookies(
    client: BiliClient, bili_mock: respx.MockRouter
) -> None:
    client.use("Fixed-UA/9", Fingerprint("b3", "b4", "1", "u", "t", 2**40), None)
    client.set_credential(Credential({"SESSDATA": SESSDATA, "bili_jct": BILI_JCT}))
    get = bili_mock.get(PLAIN_URL).mock(return_value=ok())
    post = bili_mock.post("https://api.bilibili.com/x/post").mock(return_value=ok())
    await client.get(PLAIN_URL)
    await client.post("https://api.bilibili.com/x/post", data={"a": 1})
    headers = get.calls.last.request.headers
    assert headers["user-agent"] == "Fixed-UA/9"
    assert headers["referer"] == "https://www.bilibili.com/"
    assert f"SESSDATA={SESSDATA}" in headers["cookie"]
    assert "buvid3=b3" in headers["cookie"]
    assert post.calls.last.request.headers["origin"] == "https://www.bilibili.com"


async def test_response_cookies_do_not_leak_into_session(
    client: BiliClient, bili_mock: respx.MockRouter
) -> None:
    client.use(DEFAULT_UA, Fingerprint("b3", "b4", "1", "u", "t", 2**40), None)
    bili_mock.get(PLAIN_URL).mock(
        return_value=httpx.Response(200, json=envelope({}), headers={"set-cookie": "SESSDATA=x"})
    )
    await client.get(PLAIN_URL)
    await client.get(PLAIN_URL)
    assert "SESSDATA" not in bili_mock.calls.last.request.headers["cookie"]


@pytest.mark.parametrize(
    ("response", "reason"),
    [
        (httpx.Response(412, text="<html>412</html>"), "http 412"),
        (httpx.Response(200, json=envelope(None, -412, "请求被拦截")), "code -412"),
        (httpx.Response(200, json=envelope(None, -352, "风控校验失败")), "code -352"),
        (httpx.Response(200, json=envelope({"v_voucher": "voucher_x"}, -1, "")), "captcha"),
    ],
)
async def test_risk_trips_breaker_and_blocks(
    client: BiliClient, bili_mock: respx.MockRouter, response: httpx.Response, reason: str
) -> None:
    client.use(DEFAULT_UA, Fingerprint("b3", "b4", "1", "u", "t", 2**40), None)
    route = bili_mock.get(PLAIN_URL).mock(return_value=response)
    snapshots: list[dict] = []

    async def hook(snapshot: dict) -> None:
        snapshots.append(snapshot)

    client.on_circuit_change = hook
    with pytest.raises(RiskControlError) as info:
        await client.get(PLAIN_URL)
    assert info.value.reason == reason
    assert snapshots[-1]["state"] == "open"
    with pytest.raises(CircuitOpenError):
        await client.get(PLAIN_URL)
    assert route.call_count == 1
    stats = client.stats.snapshot()["api.bilibili.com/x/web-interface/view"]
    assert stats["risk"] == 1 and stats["success_rate"] == 0


async def test_recovery_sends_probes_then_closes(
    client: BiliClient, bili_mock: respx.MockRouter
) -> None:
    now = [1000.0]
    client.breaker._clock = lambda: now[0]
    client.use(DEFAULT_UA, Fingerprint("b3", "b4", "1", "u", "t", 2**40), None)
    client.breaker.trip("code -352")
    bili_mock.get(PLAIN_URL).mock(return_value=ok())
    with pytest.raises(CircuitOpenError):
        await client.get(PLAIN_URL)
    now[0] += 3600
    await client.get(PLAIN_URL)
    assert client.breaker.state.value == "half_open"
    await client.get(PLAIN_URL)
    assert client.breaker.state.value == "closed"


async def test_stats_per_endpoint(client: BiliClient, bili_mock: respx.MockRouter) -> None:
    client.use(DEFAULT_UA, Fingerprint("b3", "b4", "1", "u", "t", 2**40), None)
    bili_mock.get(PLAIN_URL).mock(
        side_effect=[
            ok(),
            httpx.Response(200, json=envelope(None, -404, "啥都木有")),
            httpx.Response(502),
            httpx.ConnectError("boom"),
        ]
    )
    await client.get(PLAIN_URL)
    with pytest.raises(BiliApiError) as info:
        await client.get(PLAIN_URL)
    assert info.value.code == -404
    for _ in range(2):
        with pytest.raises(TransportError):
            await client.get(PLAIN_URL)
    stats = client.stats.snapshot()["api.bilibili.com/x/web-interface/view"]
    assert (stats["ok"], stats["api_error"], stats["http_error"], stats["total"]) == (1, 1, 2, 4)
    assert stats["success_rate"] == 0.5
    assert stats["last_code"] is None


async def test_not_logged_in_error(client: BiliClient, bili_mock: respx.MockRouter) -> None:
    client.use(DEFAULT_UA, Fingerprint("b3", "b4", "1", "u", "t", 2**40), None)
    bili_mock.get(PLAIN_URL).mock(return_value=httpx.Response(200, json=envelope(None, -101)))
    with pytest.raises(NotLoggedInError):
        await client.get(PLAIN_URL)


async def test_wbi_signed_request_uses_cached_daily_keys(
    client: BiliClient, bili_mock: respx.MockRouter
) -> None:
    client.use(DEFAULT_UA, Fingerprint("b3", "b4", "1", "u", "t", 2**40), None)
    route = bili_mock.get(VIEW_URL).mock(return_value=ok())
    await client.get(VIEW_URL, params={"bvid": "BV1x"}, signed=True)
    await client.get(VIEW_URL, params={"bvid": "BV1x"}, signed=True)
    assert bili_mock["nav"].call_count == 1
    params = route.calls.last.request.url.params
    assert params["bvid"] == "BV1x" and len(params["w_rid"]) == 32 and params["wts"]
    client.wbi_keys = WbiKeys(IMG_KEY, IMG_KEY, date(2000, 1, 1))
    await client.get(VIEW_URL, params={"bvid": "BV1x"}, signed=True)
    assert bili_mock["nav"].call_count == 2


async def test_wbi_sign_error_forces_refresh_and_retries_once(
    client: BiliClient, bili_mock: respx.MockRouter
) -> None:
    client.use(DEFAULT_UA, Fingerprint("b3", "b4", "1", "u", "t", 2**40), None)
    client.wbi_keys = WbiKeys("0" * 32, "1" * 32, client.today())
    bili_mock["nav"].mock(return_value=httpx.Response(200, json=nav_logged_out()))
    route = bili_mock.get(VIEW_URL).mock(
        side_effect=[httpx.Response(200, json=envelope(None, -403, "访问权限不足")), ok({"x": 1})]
    )
    assert await client.get(VIEW_URL, params={"bvid": "BV1x"}, signed=True) == {"x": 1}
    assert bili_mock["nav"].call_count == 1
    assert client.wbi_keys.img_key == IMG_KEY
    assert route.call_count == 2
    first, second = (c.request.url.params["w_rid"] for c in route.calls)
    assert first != second


async def test_wbi_retry_only_once(client: BiliClient, bili_mock: respx.MockRouter) -> None:
    client.use(DEFAULT_UA, Fingerprint("b3", "b4", "1", "u", "t", 2**40), None)
    route = bili_mock.get(VIEW_URL).mock(
        return_value=httpx.Response(200, json=envelope(None, -403, "访问权限不足"))
    )
    with pytest.raises(BiliApiError):
        await client.get(VIEW_URL, signed=True)
    assert route.call_count == 2


async def test_nav_without_wbi_keys_raises(client: BiliClient, bili_mock: respx.MockRouter) -> None:
    client.use(DEFAULT_UA, Fingerprint("b3", "b4", "1", "u", "t", 2**40), None)
    bili_mock["nav"].mock(return_value=httpx.Response(200, json=envelope({"isLogin": False}, -101)))
    with pytest.raises(BiliApiError):
        await client.refresh_wbi_keys()


async def test_cdn_bypasses_limiter_and_breaker(
    client: BiliClient, bili_mock: respx.MockRouter
) -> None:
    client.use("Fixed-UA/9", Fingerprint("b3", "b4", "1", "u", "t", 2**40), None)
    client.breaker.trip("code -352")
    await client.limiter.set_rate(0.001)
    await client.limiter.acquire()
    cdn = "https://upos-sz-mirrorcosov.bilivideo.com/upgcxcode/x.m4s"
    route = bili_mock.get(cdn).mock(return_value=httpx.Response(206, content=b"abc"))
    response = await client.cdn.get(cdn, headers={"Range": "bytes=0-2"})
    assert response.content == b"abc"
    headers = route.calls.last.request.headers
    assert headers["user-agent"] == "Fixed-UA/9"
    assert headers["referer"] == "https://www.bilibili.com/"
    assert "cookie" not in headers
    assert not bili_mock["spi"].called
