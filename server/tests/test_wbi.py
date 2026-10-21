import hashlib
from datetime import date

from bili_archive.bili import wbi

from .bili_fixtures import IMG_KEY, SUB_KEY, wbi_img


def test_mixin_key_known_vector() -> None:
    assert wbi.mixin_key(IMG_KEY, SUB_KEY) == "ea1db124af3c7062474693fa704f4ff8"


def test_sign_known_vector() -> None:
    signed = wbi.sign(
        {"foo": "114", "bar": "514", "zab": 1919810}, wbi.mixin_key(IMG_KEY, SUB_KEY), 1702204169
    )
    assert signed == {
        "bar": "514",
        "foo": "114",
        "wts": "1702204169",
        "zab": "1919810",
        "w_rid": "8f6f2b5b3d485fe1886cec6a0be8c5d4",
    }


def test_sign_filters_chars_and_replaces_old_signature() -> None:
    mixin = wbi.mixin_key(IMG_KEY, SUB_KEY)
    a = wbi.sign({"q": "a!b'c(d)e*", "w_rid": "stale", "wts": 1}, mixin, 100)
    b = wbi.sign({"q": "abcde"}, mixin, 100)
    assert a == b
    assert a["q"] == "abcde"


def test_sign_encodes_like_encode_uri_component() -> None:
    mixin = wbi.mixin_key(IMG_KEY, SUB_KEY)
    signed = wbi.sign({"keyword": "a b/中"}, mixin, 1)
    query = "keyword=a%20b%2F%E4%B8%AD&wts=1"
    assert signed["w_rid"] == hashlib.md5((query + mixin).encode()).hexdigest()


def test_keys_from_nav() -> None:
    keys = wbi.keys_from_nav({"wbi_img": wbi_img()}, date(2026, 10, 21))
    assert (keys.img_key, keys.sub_key) == (IMG_KEY, SUB_KEY)
    assert keys.mixin_key == "ea1db124af3c7062474693fa704f4ff8"
