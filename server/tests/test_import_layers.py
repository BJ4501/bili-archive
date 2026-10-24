"""Package-level import cycle guard for ``bili_archive``.

Every subpackage and every root-level module is one node. Edges come from all
``import`` statements found by ``ast`` (including ones inside functions), so a
lazy import cannot hide a cycle. Importing ``bili_archive.x.y`` also runs
``bili_archive.x.__init__``, which is covered because both collapse to node
``x``. ``migrations`` is excluded: it only imports ``db``.

Strongly connected components are found with Tarjan's algorithm. Known cycles
are allow-listed while the architecture refactor untangles them; the list may
only shrink.
"""

import ast
from collections.abc import Iterator
from pathlib import Path

import bili_archive

ROOT = Path(bili_archive.__file__).parent
PKG = "bili_archive"
EXCLUDED = {"migrations", "__init__", "__main__"}

# Known package-level cycles. Shrink only; empty once the refactor is done.
KNOWN_CYCLE_NODES = {
    "alerts",
    "archive",
    "comments",
    "danmaku",
    "download",
    "jobs",
    "metrics",
    "ops_series",
    "services",
}


def _nodes() -> set[str]:
    nodes = {p.name for p in ROOT.iterdir() if p.is_dir() and (p / "__init__.py").exists()}
    nodes |= {p.stem for p in ROOT.glob("*.py")}
    return nodes


def _source_files() -> Iterator[tuple[str, Path]]:
    for path in sorted(ROOT.rglob("*.py")):
        rel = path.relative_to(ROOT)
        node = rel.parts[0] if len(rel.parts) > 1 else rel.stem
        if node not in EXCLUDED:
            yield node, path


def _package_of(path: Path) -> list[str]:
    rel = path.relative_to(ROOT)
    parts = [PKG, *rel.parts[:-1]]
    return parts


def _targets(path: Path, tree: ast.AST) -> Iterator[list[str]]:
    """Yield imported module paths (as dotted parts) that live inside ``bili_archive``."""
    for stmt in ast.walk(tree):
        if isinstance(stmt, ast.Import):
            for alias in stmt.names:
                parts = alias.name.split(".")
                if parts[0] == PKG:
                    yield parts
        elif isinstance(stmt, ast.ImportFrom):
            if stmt.level:
                base = _package_of(path)
                base = base[: len(base) - (stmt.level - 1)]
            else:
                base = []
            module = [*base, *(stmt.module.split(".") if stmt.module else [])]
            if not module or module[0] != PKG:
                continue
            if len(module) == 1:
                # ``from bili_archive import x`` / ``from .. import x``: x is the target.
                for alias in stmt.names:
                    yield [PKG, alias.name]
            else:
                yield module


def _graph() -> dict[str, set[str]]:
    nodes = _nodes() - EXCLUDED
    graph: dict[str, set[str]] = {n: set() for n in nodes}
    for node, path in _source_files():
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for parts in _targets(path, tree):
            if len(parts) < 2:
                continue
            target = parts[1]
            if target in nodes and target != node:
                graph[node].add(target)
    return graph


def _sccs(graph: dict[str, set[str]]) -> list[set[str]]:
    index: dict[str, int] = {}
    low: dict[str, int] = {}
    stack: list[str] = []
    on_stack: set[str] = set()
    result: list[set[str]] = []
    counter = 0

    def visit(v: str) -> None:
        nonlocal counter
        index[v] = low[v] = counter
        counter += 1
        stack.append(v)
        on_stack.add(v)
        for w in sorted(graph[v]):
            if w not in index:
                visit(w)
                low[v] = min(low[v], low[w])
            elif w in on_stack:
                low[v] = min(low[v], index[w])
        if low[v] == index[v]:
            component = set()
            while True:
                w = stack.pop()
                on_stack.discard(w)
                component.add(w)
                if w == v:
                    break
            if len(component) > 1:
                result.append(component)

    for v in sorted(graph):
        if v not in index:
            visit(v)
    return result


def test_graph_sees_root_modules_and_subpackages() -> None:
    graph = _graph()
    assert {"jobs", "db", "bili", "services", "alerts"} <= graph.keys()
    assert "db" in graph["jobs"]


def test_package_cycles_match_known_allowlist() -> None:
    cyclic = set().union(*_sccs(_graph()))
    unexpected = cyclic - KNOWN_CYCLE_NODES
    assert not unexpected, f"new package-level import cycle through {sorted(unexpected)}"
    resolved = KNOWN_CYCLE_NODES - cyclic
    assert not resolved, f"cycle resolved; shrink KNOWN_CYCLE_NODES by {sorted(resolved)}"
