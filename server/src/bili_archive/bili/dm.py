"""Danmaku endpoints (F-DM-1): protobuf `seg.so` segments, XML `list.so` fallback, and the
login-only history date index / per-day segments (P4 backfill)."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from google.protobuf import descriptor_pb2, descriptor_pool, message_factory
from google.protobuf.message import Message

from ..db.enums import Priority
from .client import API, BiliClient, BiliResponse, endpoint_of, raise_for_code

SEG_URL = f"{API}/x/v2/dm/wbi/web/seg.so"
XML_URL = f"{API}/x/v1/dm/list.so"
HISTORY_INDEX_URL = f"{API}/x/v2/dm/history/index"
HISTORY_SEG_URL = f"{API}/x/v2/dm/web/history/seg.so"
SEGMENT_SECONDS = 360
PACKAGE = "bilibili.community.service.dm.v1"

_F = descriptor_pb2.FieldDescriptorProto
_FIELDS: dict[str, list[tuple[str, int, int, str | None, bool]]] = {
    # name, number, type, message/enum type, repeated
    "DmSegMobileReply": [
        ("elems", 1, _F.TYPE_MESSAGE, "DanmakuElem", True),
        ("state", 2, _F.TYPE_INT32, None, False),
        ("ai_flag", 3, _F.TYPE_MESSAGE, "DanmakuAIFlag", False),
        ("colorfulSrc", 5, _F.TYPE_MESSAGE, "DmColorful", True),
    ],
    "DanmakuElem": [
        ("id", 1, _F.TYPE_INT64, None, False),
        ("progress", 2, _F.TYPE_INT32, None, False),
        ("mode", 3, _F.TYPE_INT32, None, False),
        ("fontsize", 4, _F.TYPE_INT32, None, False),
        ("color", 5, _F.TYPE_UINT32, None, False),
        ("midHash", 6, _F.TYPE_STRING, None, False),
        ("content", 7, _F.TYPE_STRING, None, False),
        ("ctime", 8, _F.TYPE_INT64, None, False),
        ("weight", 9, _F.TYPE_INT32, None, False),
        ("action", 10, _F.TYPE_STRING, None, False),
        ("pool", 11, _F.TYPE_INT32, None, False),
        ("idStr", 12, _F.TYPE_STRING, None, False),
        ("attr", 13, _F.TYPE_INT32, None, False),
        ("animation", 22, _F.TYPE_STRING, None, False),
        ("colorful", 24, _F.TYPE_ENUM, "DmColorfulType", False),
    ],
    "DanmakuAIFlag": [("dm_flags", 1, _F.TYPE_MESSAGE, "DanmakuFlag", True)],
    "DanmakuFlag": [
        ("dmid", 1, _F.TYPE_INT64, None, False),
        ("flag", 2, _F.TYPE_UINT32, None, False),
    ],
    "DmColorful": [
        ("type", 1, _F.TYPE_ENUM, "DmColorfulType", False),
        ("src", 2, _F.TYPE_STRING, None, False),
    ],
}


def _file_descriptor() -> descriptor_pb2.FileDescriptorProto:
    """Subset of bilibili.community.service.dm.v1 (see spikes/danmaku/dm.proto)."""
    proto = descriptor_pb2.FileDescriptorProto(
        name="bili_dm.proto", package=PACKAGE, syntax="proto3"
    )
    for name, fields in _FIELDS.items():
        message = proto.message_type.add(name=name)
        for field_name, number, kind, type_name, repeated in fields:
            field = message.field.add(name=field_name, number=number, type=kind)
            field.label = _F.LABEL_REPEATED if repeated else _F.LABEL_OPTIONAL
            if type_name:
                field.type_name = f".{PACKAGE}.{type_name}"
    enum = proto.enum_type.add(name="DmColorfulType")
    enum.value.add(name="NoneType", number=0)
    enum.value.add(name="VipGradualColor", number=60001)
    return proto


_POOL = descriptor_pool.DescriptorPool()
_POOL.Add(_file_descriptor())
DmSegMobileReply: type[Message] = message_factory.GetMessageClass(
    _POOL.FindMessageTypeByName(f"{PACKAGE}.DmSegMobileReply")
)


def parse_segment(content: bytes) -> Any:
    reply = DmSegMobileReply()
    reply.ParseFromString(content)
    return reply


def segment_count(duration: int | float | None) -> int:
    """F-DM-1: one 6-minute segment per started 360 s, at least one."""
    seconds = max(0, int(duration or 0))
    return max(1, -(-seconds // SEGMENT_SECONDS))


@dataclass(frozen=True)
class Segment:
    index: int
    status: int
    content: bytes

    @property
    def ended(self) -> bool:
        """HTTP 304 past the last segment: empty, nothing further (F-DM-1)."""
        return self.status == 304


async def fetch_segment(
    client: BiliClient, aid: int, cid: int, index: int, priority: int = Priority.REFRESH
) -> Segment:
    params = {"type": 1, "oid": cid, "pid": aid, "segment_index": index}
    response = await client.call("GET", SEG_URL, params=params, priority=priority, signed=True)
    return Segment(index, response.http.status_code, response.http.content)


async def fetch_xml(client: BiliClient, cid: int, priority: int = Priority.REFRESH) -> bytes:
    response = await client.call("GET", XML_URL, params={"oid": cid}, priority=priority)
    return response.http.content


async def fetch_history_index(
    client: BiliClient, cid: int, month: str, priority: int = Priority.BACKFILL
) -> list[str]:
    """Dates (YYYY-MM-DD) of `month` (YYYY-MM) that have history danmaku; -101 when logged out."""
    params = {"type": 1, "oid": cid, "month": month}
    data = await client.get(HISTORY_INDEX_URL, params=params, priority=priority)
    return [str(d) for d in data or []]


def _json_body(content: bytes) -> dict[str, Any] | None:
    """seg.so answers errors (e.g. -101) as JSON even without a JSON content type; a
    DmSegMobileReply never starts with `{` (field 15 is unused)."""
    if not content.startswith(b"{"):
        return None
    try:
        body = json.loads(content)
    except ValueError:
        return None
    return body if isinstance(body, dict) else None


async def fetch_history_seg(
    client: BiliClient, cid: int, day: str, priority: int = Priority.BACKFILL
) -> bytes:
    """DmSegMobileReply of all danmaku visible on `day` (YYYY-MM-DD)."""
    params = {"type": 1, "oid": cid, "date": day}
    response = await client.call("GET", HISTORY_SEG_URL, params=params, priority=priority)
    content = response.http.content
    if response.payload is None and (body := _json_body(content)) is not None:
        raise_for_code(endpoint_of(HISTORY_SEG_URL), BiliResponse(response.http, body))
    return content
