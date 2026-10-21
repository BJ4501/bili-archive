"""Shared helpers for M0 spikes: rate-limited anonymous client for bilibili.

Every direct request to *.bilibili.com / *.bilivideo.* goes through `get()`,
which enforces a >=2s global interval (file-lock based, across processes) and
appends a line to spikes/common/data/requests.log for auditing.
No login, no cookies other than the anonymous buvid ones the server sets.
"""
import fcntl, json, os, time, hashlib, urllib.parse
import httpx

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(ROOT, "data")
os.makedirs(DATA, exist_ok=True)
LOCK = os.path.join(DATA, "rate.lock")
LOG = os.path.join(DATA, "requests.log")
MIN_INTERVAL = 2.0
UA = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/156.0.0.0 Safari/537.36")
HEADERS = {"User-Agent": UA, "Referer": "https://www.bilibili.com/"}
RISK_CODES = {-352, -412}


class RiskBlocked(Exception):
    pass


def wait_turn(tag=""):
    """Global >=2s spacing between any two bilibili requests (all spikes)."""
    with open(LOCK, "a+") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        f.seek(0)
        try:
            last = float(f.read() or 0)
        except ValueError:
            last = 0
        now = time.time()
        if now - last < MIN_INTERVAL:
            time.sleep(MIN_INTERVAL - (now - last))
        f.seek(0); f.truncate(); f.write(str(time.time()))
        fcntl.flock(f, fcntl.LOCK_UN)


def log(line):
    with open(LOG, "a") as f:
        t = time.time()
        f.write(time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(t)) + f".{int(t*1000)%1000:03d} " + line + "\n")


_client = None


def client():
    global _client
    if _client is None:
        _client = httpx.Client(headers=HEADERS, timeout=30, follow_redirects=False)
    return _client


def get(url, params=None, headers=None, tag="", check_code=True, **kw):
    wait_turn(tag)
    log(f"{tag} START {url}")
    r = client().get(url, params=params, headers=headers, **kw)
    log(f"{tag} GET {r.request.url} -> {r.status_code} {len(r.content)}B")
    if r.status_code == 412:
        raise RiskBlocked(f"HTTP 412 on {url}")
    if check_code and "json" in r.headers.get("content-type", ""):
        j = r.json()
        if j.get("code") in RISK_CODES:
            raise RiskBlocked(f"code {j.get('code')} on {url}: {j.get('message')}")
    return r


# ---- WBI signing (algorithm per bilibili-API-collect docs/misc/sign/wbi.md) ----
MIXIN_KEY_ENC_TAB = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
    33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40,
    61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11,
    36, 20, 34, 44, 52,
]


def mixin_key(img_key, sub_key):
    s = img_key + sub_key
    return "".join(s[i] for i in MIXIN_KEY_ENC_TAB)[:32]


def wbi_sign(params, img_key, sub_key, wts=None):
    p = dict(params)
    p["wts"] = int(wts if wts is not None else time.time())
    p = dict(sorted(p.items()))
    p = {k: "".join(c for c in str(v) if c not in "!'()*") for k, v in p.items()}
    q = urllib.parse.urlencode(p)
    p["w_rid"] = hashlib.md5((q + mixin_key(img_key, sub_key)).encode()).hexdigest()
    return p


def keys_from_nav(nav_json):
    w = nav_json["data"]["wbi_img"]
    f = lambda u: u.rsplit("/", 1)[1].split(".")[0]
    return f(w["img_url"]), f(w["sub_url"])


def save_json(name, obj):
    path = os.path.join(DATA, name)
    with open(path, "w") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
    return path
