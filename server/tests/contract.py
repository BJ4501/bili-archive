"""Key-set comparison against recorded bilibili responses (PRD §5.2 contract tests)."""

from __future__ import annotations

from typing import Any


def key_paths(value: Any, prefix: str = "") -> set[str]:
    """Every dict key as a dotted path; list items are merged under `[]`."""
    paths: set[str] = set()
    if isinstance(value, dict):
        for key, item in value.items():
            path = f"{prefix}.{key}" if prefix else key
            paths.add(path)
            paths |= key_paths(item, path)
    elif isinstance(value, list):
        for item in value:
            paths |= key_paths(item, f"{prefix}[]")
    return paths


def under(path: str, prefixes: set[str]) -> bool:
    return any(path == p or path.startswith((f"{p}.", f"{p}[]")) for p in prefixes)


def assert_same_keys(
    ours: Any,
    recorded: Any,
    *,
    absent_ok: frozenset[str] = frozenset(),
    exact: tuple[str, ...] = (),
) -> None:
    """`absent_ok`: recorded paths NAS cannot fill (empty lists etc.); `exact`: subtrees whose
    key sets must match in both directions."""
    mine, theirs = key_paths(ours), key_paths(recorded)
    missing = {p for p in theirs - mine if not under(p, set(absent_ok))}
    assert not missing, f"missing keys: {sorted(missing)}"
    extra = {p for p in mine - theirs if under(p, set(exact))}
    assert not extra, f"unexpected keys: {sorted(extra)}"
