"""Rank the code worth asking about: written by the candidate, central, and not trivial.

score = authored share x connectedness x substance, each between 0 and 1. The score only decides
which code the interview talks about. It is never part of a candidate's result.
"""

import math
import re
from collections import defaultdict
from collections.abc import Collection, Mapping
from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import Literal

from app.services.repo_analyzer.types import CodeGraph, CodeNode, EdgeKind

# Being used in many places says more about importance than using many things does.
CALLER_WEIGHT = 2.0
CALLEE_WEIGHT = 1.0

# Calls are resolved by name without running the code, so "no known calls" often means "not
# resolved" (framework handlers, callbacks). Such code keeps this part of its score.
UNCONNECTED_FACTOR = 0.3

# Size and complexity stop adding to the score here: past this point a function is simply big, and
# a generated giant shouldn't outrank everything else.
FULL_SIZE_LINES = 100
FULL_COMPLEXITY = 20

# Anything shorter is a getter or a one-line wrapper, with little to discuss.
MIN_LINES = 4

# Tests, migrations, configuration and trivial functions stay available for a repo that has little
# else, but a typical function of ordinary code should come first.
LOW_PRIORITY_FACTOR = 0.1
# A component that is mostly markup is long and branches a lot, and so looks important. The code
# behind it says more about its author.
MARKUP_FACTOR = 0.25

# Places in the ranking for one file, while other files have something to offer
MAX_PER_FILE = 3

_SUPPORT_DIRS = frozenset(
    {
        "__mocks__",
        "__tests__",
        "alembic",
        "config",
        "cypress",
        "demo",
        "e2e",
        "examples",
        "fixtures",
        "migrations",
        "scripts",
        "seeds",
        "settings",
        "spec",
        "specs",
        "styles",
        "test",
        "tests",
    }
)
_SUPPORT_FILE = re.compile(
    r"""
    (test_.*|.*_test|tests|conftest)\.py          # Python tests
    | .*\.(test|spec|stories|config)\.[a-z]+      # app.test.tsx, vite.config.ts
    | (setup|manage|wsgi|asgi)\.py
    | (config|settings|gulpfile|gruntfile)\.[a-z]+
    | (seed|demo)([_.-].*)?\.[a-z]+ | seed(s|er|data|db)\.[a-z]+
    | (.*[._-])?(theme|styles?)\.[a-z]+
    """,
    re.VERBOSE,
)

_MARKUP_SUFFIXES = frozenset({".jsx", ".tsx", ".vue", ".svelte"})
_SCRIPT_SUFFIXES = frozenset({".js", ".ts"})  # these hold components too, in the right folder
_UI_DIRS = frozenset({"components", "layouts", "pages", "screens", "views"})
# Folders whose code is logic whatever its suffix: AuthContext.jsx, pages/api/login.ts
_LOGIC_DIRS = frozenset(
    {
        "api",
        "context",
        "contexts",
        "hooks",
        "lib",
        "providers",
        "server",
        "services",
        "store",
        "stores",
        "utils",
    }
)

Role = Literal["logic", "ui", "support"]


def role_of(path: str) -> Role:
    """What a file is for, as far as its path tells. `support`: tests, settings, sample data."""
    file = PurePosixPath(path.lower())
    folders = set(file.parts[:-1])
    if folders & _SUPPORT_DIRS or _SUPPORT_FILE.fullmatch(file.name):
        return "support"
    if folders & _LOGIC_DIRS:
        return "logic"
    if file.suffix in _MARKUP_SUFFIXES or (file.suffix in _SCRIPT_SUFFIXES and folders & _UI_DIRS):
        return "ui"
    return "logic"


def is_markup(path: str, name: str) -> bool:
    """A component itself, as opposed to a handler inside it such as `Chat.sendMessage`."""
    return role_of(path) == "ui" and name.rpartition(".")[2][:1].isupper()


@dataclass(frozen=True)
class Hotspot:
    node_key: str
    score: float
    authored_share: float
    centrality: float


def centrality(graph: CodeGraph) -> dict[str, float]:
    """How connected each node is, from 0 (no known links) to 1 (the most connected in the repo).

    Functions and classes are compared with each other by calls, files with each other by imports.
    The scale is logarithmic, so one hub doesn't push everything else to zero.
    """
    files = {node.key for node in graph.nodes if node.kind == "file"}
    symbols = {node.key for node in graph.nodes if node.kind != "file"}
    return _degrees(graph, "imports", files) | _degrees(graph, "calls", symbols)


def rank_hotspots(graph: CodeGraph, shares: Mapping[str, float], limit: int = 20) -> list[Hotspot]:
    """The best code to ask about, best first. `shares` maps node keys to the authored share.

    Nodes missing from `shares`, or with a share of 0, are never returned.
    """
    central = centrality(graph)
    own_lines, with_methods = _outline(graph)
    scored: list[tuple[Hotspot, CodeNode]] = []
    for node in graph.nodes:
        share = min(1.0, shares.get(node.key, 0.0))
        if node.kind == "file" or node.key in with_methods or share <= 0:
            continue
        connected = UNCONNECTED_FACTOR + (1 - UNCONNECTED_FACTOR) * central[node.key]
        score = share * connected * _substance(node, own_lines[node.key]) * _priority(node)
        scored.append((Hotspot(node.key, score, share, central[node.key]), node))
    scored.sort(key=lambda item: (-item[0].score, item[1].path, item[1].start_line, item[1].key))

    first: list[Hotspot] = []
    surplus: list[Hotspot] = []  # one large file must not take all the places
    kept: defaultdict[str, list[CodeNode]] = defaultdict(list)
    for hotspot, node in scored:
        if len(first) >= limit:
            break
        same_file = kept[node.path]
        # A nested function and the one around it would lead to the same question twice.
        if len(same_file) == limit or any(_nested(node, other) for other in same_file):
            continue
        same_file.append(node)
        (first if len(same_file) <= MAX_PER_FILE else surplus).append(hotspot)
    return (first + surplus)[:limit]


def _degrees(graph: CodeGraph, kind: EdgeKind, keys: Collection[str]) -> dict[str, float]:
    incoming: defaultdict[str, set[str]] = defaultdict(set)
    outgoing: defaultdict[str, set[str]] = defaultdict(set)
    for edge in graph.edges:
        # Recursion says nothing about how the rest of the code depends on a function.
        if edge.kind == kind and edge.src_key != edge.dst_key:
            incoming[edge.dst_key].add(edge.src_key)
            outgoing[edge.src_key].add(edge.dst_key)
    weights = {
        key: math.log1p(CALLER_WEIGHT * len(incoming[key]) + CALLEE_WEIGHT * len(outgoing[key]))
        for key in keys
    }
    highest = max(weights.values(), default=0.0)
    return {key: weight / highest if highest else 0.0 for key, weight in weights.items()}


def _outline(graph: CodeGraph) -> tuple[dict[str, int], set[str]]:
    """Lines of each symbol outside the symbols nested in it, and the classes that have methods."""
    own_lines: dict[str, int] = {}
    with_methods: set[str] = set()
    by_path: defaultdict[str, list[CodeNode]] = defaultdict(list)
    for node in graph.nodes:
        if node.kind != "file":
            by_path[node.path].append(node)
    for nodes in by_path.values():
        enclosing: list[CodeNode] = []
        for node in sorted(nodes, key=lambda n: (n.start_line, -n.end_line, n.key)):
            while enclosing and enclosing[-1].end_line < node.end_line:
                enclosing.pop()
            own_lines[node.key] = _lines(node)
            if enclosing:
                own_lines[enclosing[-1].key] -= _lines(node)
            if node.kind == "function":
                with_methods.update(outer.key for outer in enclosing if outer.kind == "class")
            enclosing.append(node)
    return own_lines, with_methods


def _substance(node: CodeNode, own_lines: int) -> float:
    # A decorator and its inner function are best discussed as one. A long function made of other
    # functions is a container, and only what it adds itself counts.
    lines = own_lines if _lines(node) > FULL_SIZE_LINES else _lines(node)
    size = math.log1p(max(lines, 1)) / math.log1p(FULL_SIZE_LINES)
    branches = math.log1p(max(node.complexity - 1, 0)) / math.log1p(FULL_COMPLEXITY - 1)
    return (min(size, 1.0) + min(branches, 1.0)) / 2


def _priority(node: CodeNode) -> float:
    factor = 1.0
    if role_of(node.path) == "support":
        factor *= LOW_PRIORITY_FACTOR
    elif is_markup(node.path, node.name):
        factor *= MARKUP_FACTOR
    if _lines(node) < MIN_LINES:
        factor *= LOW_PRIORITY_FACTOR
    return factor


def _lines(node: CodeNode) -> int:
    return node.end_line - node.start_line + 1


def _nested(a: CodeNode, b: CodeNode) -> bool:
    """Whether one contains the other. Merely sharing a line, as `}, () => {` does, is fine."""
    outer, inner = (a, b) if _lines(a) >= _lines(b) else (b, a)
    return outer.start_line <= inner.start_line and inner.end_line <= outer.end_line
