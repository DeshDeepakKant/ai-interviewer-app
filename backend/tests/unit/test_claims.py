from uuid import uuid4

import pytest

from app.db.models import CodeChunk
from app.services.repo_analyzer.claims import (
    Match,
    match_claim,
    missing_names,
    parts_of,
    searchable,
    stem,
    terms,
)


def chunk(path: str, content: str, *, function: bool = True) -> CodeChunk:
    return CodeChunk(id=uuid4(), path=path, content=content, node_id=uuid4() if function else None)


CACHE = chunk(
    "app/cache.py",
    'class EmbeddingCache:\n    """Caches embeddings in Redis."""\n    TTL = 3600',
)
# A small version of the project whose three claims were all reported as unverified
GRAPH = chunk(
    "api/interview_graph.py",
    "def build_interview_graph():\n    workflow = StateGraph(InterviewState)\n"
    '    workflow.add_node("drill_down", drill_down_node)',
)
IMPORTS = chunk(
    "api/interview_graph.py",
    "from langgraph.graph import StateGraph\nfrom pydantic import BaseModel",
    function=False,
)
ASSESS = chunk(
    "api/interview_graph.py",
    "async def assess_answer(state: InterviewState):\n"
    '    """Assess the last turn against the candidate\'s resume, with a schema."""',
)
SERVER = chunk(
    "api/main.py",
    "from fastapi import FastAPI\nimport socketio\napp = socketio.ASGIApp(sio, FastAPI())",
)
STORE = chunk("api/redis_store.py", "async def init_redis():\n    return redis.from_url(url)")
SOCKET = chunk("web/src/socket.js", "const socket = io(url, { transports: ['websocket'] })")
AUTH = chunk(
    "api/auth_router.py",
    "from google.oauth2 import id_token\ndef login():\n    return jwt.encode(claims, key)",
)
EMPLOYER = chunk(
    "api/employer_router.py",
    'def list_campaigns(user):\n    if user.role != "employer":\n        raise Forbidden()',
)
REPO = [GRAPH, IMPORTS, ASSESS, SERVER, STORE, SOCKET, AUTH, EMPLOYER]


def match(
    claim: str, kind: str, *chunks: CodeChunk, nearest: list[CodeChunk] | None = None
) -> Match:
    near = chunks if nearest is None else nearest
    return match_claim(claim, kind, [c.id for c in near], searchable(chunks))


@pytest.mark.parametrize(
    ("claim", "kind", "status"),
    [
        ("Used Redis to cache embeddings", "tech", "supported"),
        ("Deployed to Kubernetes with Helm charts", "tech", "unverified"),
        ("deployed on kubernetes", "feature", "unverified"),
        ("Cached embeddings in Redis, cutting cost by 40%", "metric", "partial"),
        ("Redis embedding cache with a 3,600 second TTL", "metric", "supported"),
        ("Cached embeddings in Redis and Memcached", "feature", "partial"),
        ("Fraud scoring with Redis", "feature", "partial"),  # Redis alone is not fraud scoring
        ("Built a system", "feature", "unverified"),
    ],
)
def test_technologies_and_figures_decide(claim: str, kind: str, status: str) -> None:
    result = match(claim, kind, CACHE)
    assert result.status == status
    assert bool(result.evidence) is (status != "unverified")


def test_a_claim_is_compared_with_several_chunks_together() -> None:
    result = match(
        "Architected an adaptive interview state machine via LangGraph StateGraph, parsing "
        "candidate resumes to drive contextual drill-downs, Pydantic schema validation, and "
        "multi-turn technical assessments.",
        "feature",
        *REPO,
    )
    assert result.status == "supported"
    assert result.note == "Found LangGraph, StateGraph and Pydantic in the code."
    assert {found.path for found in result.evidence} == {"api/interview_graph.py"}
    assert result.evidence[-1] is IMPORTS  # there is more to ask about in a function


def test_a_figure_that_the_code_does_not_show_makes_it_partial() -> None:
    result = match(
        "Engineered ASGI streaming backend using FastAPI, python-socketio, and Redis session "
        "caching, sustaining full-duplex WebSocket connections with <150ms round-trip state sync.",
        "metric",
        *REPO,
    )
    assert result.status == "partial"
    assert result.note == (
        "Found ASGI, FastAPI, python-socketio, Redis and WebSocket in the code. "
        "Nothing shows the 150 ms figure."
    )
    assert SERVER in result.evidence
    assert len(result.evidence) <= 3


def test_a_technology_that_is_missing_makes_it_partial() -> None:
    result = match(
        "Implemented multi-tenant RBAC with OAuth 2.0 and JWT, isolating candidate employer "
        "campaigns.",
        "feature",
        *REPO,
    )
    assert result.status == "partial"
    assert result.note == "Found RBAC, OAuth and JWT in the code. Nothing shows multi-tenant."
    assert set(result.evidence) == {AUTH, EMPLOYER}


def test_a_technology_counts_wherever_it_is_in_the_repo() -> None:
    """The nearest chunks are a guess, and a guess must not decide what a repo uses."""
    claim = "Interview flow in LangGraph"
    assert match(claim, "tech", *REPO, nearest=[]).note == "Found LangGraph in the code."
    assert match(claim, "tech", *REPO, nearest=[STORE]).status != "unverified"


def test_the_order_of_the_chunks_does_not_change_the_result() -> None:
    claim = "Interview graph with LangGraph and Pydantic schema"
    forward, backward = match(claim, "tech", *REPO), match(claim, "tech", *reversed(REPO))
    assert (forward.status, forward.note) == (backward.status, backward.note)


def test_a_page_or_sample_data_naming_a_technology_does_not_use_it() -> None:
    page = chunk(
        "web/src/components/Skills.jsx",
        "const skills = ['Kubernetes', 'Helm']\nreturn <p>Learn Kubernetes with us</p>\n"
        "      We run everything on Kubernetes, always.",
    )
    seed = chunk("api/seed_demo_users.py", 'USERS = [{"skills": "Kubernetes and Helm"}]')
    result = match("Runs on Kubernetes with Helm", "tech", page, seed)
    assert result.status == "unverified"
    assert result.note == "Nothing in the code shows Kubernetes or Helm."


def test_a_page_uses_what_it_imports() -> None:
    page = chunk("web/src/pages/Room.jsx", "import { io } from 'socket.io-client'\nconst room = 1")
    assert match("Interview room on Socket.io", "feature", page).status == "supported"


@pytest.mark.parametrize(("kind", "status"), [("tech", "supported"), ("feature", "partial")])
def test_the_words_of_a_manifest_only_back_technology_claims(kind: str, status: str) -> None:
    content = 'description = "Caches embeddings"\ndependencies = ["redis"]'
    manifest = chunk("pyproject.toml", content, function=False)
    assert match("Caches embeddings in Redis", kind, manifest).status == status


def test_claims_without_a_technology_are_decided_by_their_words() -> None:
    evict = chunk("cache.py", "def evict_oldest(self):\n    if self.full: self.items.popitem()")
    full = match("Cache evicts the oldest item when it is full", "feature", evict)
    assert (full.status, full.note) == (
        "supported",
        "The code contains what this claim describes.",
    )
    assert match("Trained a model of user behaviour", "feature", evict).status == "unverified"
    nothing = match("Reduced page load time by 40%", "metric", evict)
    assert nothing.note == "Nothing in the code clearly matches this claim."


def test_parts_tell_technologies_from_prose() -> None:
    parts = parts_of(
        "Engineered Redis-backed queues in Python 3.12 with OAuth 2.0 for 5k users", "tech"
    )
    assert [name.text for name in parts.names] == ["Redis", "OAuth"]
    assert [figure.text for figure in parts.figures] == ["5k"]
    assert parts.words == {stem("backed"), stem("queues")}


def test_capitals_mean_nothing_in_a_headline() -> None:
    parts = parts_of("Adaptive Interview Engine With Live Scoring On FastAPI", "feature")
    assert [name.text for name in parts.names] == ["FastAPI"]


@pytest.mark.parametrize(
    ("claim", "code", "found"),
    [
        ("Java", "import javascript", False),
        ("a WebSocket", "useWebSocket(url)", True),
        ("a WebSocket", "web_socket.send()", True),
        ("the MongoDB", "MONGODB_URI", True),
        ("with JWTs", "import jwt", True),
        ("with RBAC", "role = data.role", False),
        ("with RBAC", "@require_role('admin')", True),
        ("on Go2Market", "go()", False),
    ],
)
def test_names_are_found_in_identifiers_but_not_inside_other_words(
    claim: str, code: str, found: bool
) -> None:
    assert (match(claim, "tech", chunk("a.py", code)).status == "supported") is found


def test_terms_split_identifiers_and_ignore_filler() -> None:
    assert terms("Built using RateLimiter") == {stem("rate"), stem("limiter")}
    assert stem("caching") == stem("caches") == stem("cached") == stem("cache")


def test_a_listed_technology_is_missing_when_nothing_uses_it() -> None:
    stack = ["Python", "FastAPI", "Kafka", "REST APIs", "HTML/CSS", "WebSockets", "Node.js"]
    assert missing_names(stack, searchable(REPO)) == ["Kafka", "Node.js"]
