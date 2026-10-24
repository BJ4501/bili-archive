"""Server enums and the web client's TypeScript string-literal unions must agree (P1-5).

The TS sources are read from the monorepo; a missing file fails the test instead of
skipping it, because the web client always ships alongside the server.
"""

import re
from enum import StrEnum
from pathlib import Path

import pytest

from bili_archive.db.enums import AccountMode, ArchiveStatus, JobStatus, RemoteStatus, TrackKind

WEB_API = Path(__file__).parents[2] / "web/src/api"
LITERAL = re.compile(r"'([^']*)'")


def _source(name: str) -> str:
    path = WEB_API / name
    assert path.is_file(), f"missing web client source {path}"
    return path.read_text(encoding="utf-8")


def _literals(body: str) -> list[str]:
    return LITERAL.findall(body)


def _type_alias(source: str, name: str) -> list[str]:
    """Literals of `export type <name> = 'a' | 'b' ...`, which may span several lines."""
    match = re.search(rf"^export type {name} =(.*?)(?=^\S|\Z)", source, re.M | re.S)
    assert match, f"export type {name} not found"
    return _literals(match.group(1))


def _interface_field(source: str, interface: str, field: str) -> list[str]:
    block = re.search(rf"^export interface {interface} \{{(.*?)^\}}", source, re.M | re.S)
    assert block, f"export interface {interface} not found"
    line = re.search(rf"^\s*{field}: (.+)$", block.group(1), re.M)
    assert line, f"{interface}.{field} not found"
    return _literals(line.group(1))


def _values(enum: type[StrEnum]) -> list[str]:
    return sorted(member.value for member in enum)


@pytest.mark.parametrize(
    ("enum", "file", "alias"),
    [
        (RemoteStatus, "types.ts", "RemoteStatus"),
        (ArchiveStatus, "types.ts", "ArchiveStatus"),
        (JobStatus, "admin.ts", "JobStatus"),
        (AccountMode, "admin.ts", "AccountMode"),
    ],
)
def test_type_alias_matches_enum(enum: type[StrEnum], file: str, alias: str) -> None:
    assert sorted(_type_alias(_source(file), alias)) == _values(enum)


def test_media_track_kind_matches_track_kind() -> None:
    kinds = _interface_field(_source("types.ts"), "MediaTrack", "kind")
    assert sorted(kinds) == _values(TrackKind)


def test_type_alias_parser_reads_multiline_unions() -> None:
    source = "export type A =\n  | 'x'\n  | 'y'\n\nexport type B = 'z'\n"
    assert _type_alias(source, "A") == ["x", "y"]
    assert _type_alias(source, "B") == ["z"]
