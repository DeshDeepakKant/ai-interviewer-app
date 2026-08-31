import pytest

from app.services.interview.planner import (
    ClaimInput,
    HotspotInput,
    ProjectInput,
    interview_order,
    plan_topics,
    topic_count,
)

DOCCHAT = ProjectInput(
    project_id="p1",
    repo_id="r1",
    name="DocChat",
    claims=[
        ClaimInput("90% accuracy", supported=False, chunk_ids=[]),
        ClaimInput("Caches embeddings in Redis.", supported=True, chunk_ids=["c1"]),
    ],
    hotspots=[
        HotspotInput("Cache.get", "cache.py", "c1"),
        HotspotInput("retrieve", "search.py", "c2"),
        HotspotInput("chunk", "chunk.py", "c3"),
    ],
    missing_stack=["Kafka"],
)
LIMITER = ProjectInput("p2", "r2", "Limiter", hotspots=[HotspotInput("allow", "limit.py", "c9")])


def titles(*projects: ProjectInput, time_limit_s: int = 3600) -> list[str]:
    return [topic["title"] for topic in plan_topics(projects, time_limit_s)]


def order(*hotspots: tuple[str, str]) -> list[str]:
    inputs = [HotspotInput(name, path, str(n)) for n, (name, path) in enumerate(hotspots)]
    return [hotspot.name for hotspot in interview_order(inputs)]


def test_claims_come_first_then_code_then_gaps() -> None:
    assert titles(DOCCHAT) == [
        "Caches embeddings in Redis",  # the code shows it, so there is something to ask about
        "90% accuracy",
        "retrieve in search.py",  # Cache.get backs a claim, so it is not asked about twice
        "chunk in chunk.py",
        "How Kafka is used",
    ]


def test_many_claims_leave_room_for_code() -> None:
    claims = [ClaimInput(f"Claim {n}", supported=False, chunk_ids=[]) for n in range(1, 6)]
    hotspots = [HotspotInput(name, f"{name}.py", name) for name in ("a", "b")]
    project = ProjectInput("p", "r", "X", claims=claims, hotspots=hotspots)
    assert titles(project, time_limit_s=900) == [
        "Claim 1",
        "Claim 2",
        "Claim 3",
        "a in a.py",
        "Claim 4",
        "b in b.py",
    ]


def test_projects_take_turns_and_then_titles_say_which_one() -> None:
    assert titles(DOCCHAT, LIMITER, time_limit_s=300) == [
        "DocChat: Caches embeddings in Redis",
        "Limiter: allow in limit.py",
        "DocChat: 90% accuracy",
        "DocChat: retrieve in search.py",
        "DocChat: chunk in chunk.py",
    ]


def test_plan_is_stable_and_ids_are_sequential() -> None:
    first, second = plan_topics([DOCCHAT, LIMITER], 3600), plan_topics([DOCCHAT, LIMITER], 3600)
    assert first == second
    assert [topic["id"] for topic in first] == [f"t{n}" for n in range(1, len(first) + 1)]


def test_topic_count_follows_the_time_limit() -> None:
    assert [topic_count(s) for s in (300, 600, 900, 1200, 1800, 3600)] == [5, 5, 6, 8, 10, 10]


def test_logic_comes_before_pages_and_sample_data() -> None:
    """The order of a real repository, where a navigation bar was ranked first."""
    assert order(
        ("Header", "web/src/components/Header.jsx"),
        ("Chat.connect", "web/src/components/Chat.jsx"),
        ("seed_db", "api/seed_demo_users.py"),
        ("AuthProvider", "web/src/contexts/AuthContext.jsx"),
        ("setup.send_answer", "api/socket_events.py"),
        ("colours", "web/src/theme.js"),
    ) == ["AuthProvider", "setup.send_answer", "Chat.connect", "Header", "seed_db", "colours"]


def test_no_file_comes_up_twice_before_the_others_have_come_up() -> None:
    assert order(
        ("login", "api/users.py"),
        ("refresh", "api/users.py"),
        ("logout", "api/users.py"),
        ("invite", "api/employers.py"),
        ("Chat.send", "web/components/Chat.tsx"),
        ("Page", "web/pages/Page.tsx"),
    ) == ["login", "invite", "Chat.send", "refresh", "logout", "Page"]


def test_a_repo_of_nothing_but_pages_still_gets_topics() -> None:
    pages = [HotspotInput(name, f"src/pages/{name}.jsx", name) for name in ("Home", "About")]
    assert titles(ProjectInput("p", "r", "Site", hotspots=pages)) == [
        "Home in Home.jsx",
        "About in About.jsx",
    ]


@pytest.mark.parametrize(
    ("name", "path", "title"),
    [
        (
            "build_interview_graph",
            "api/interview_graph.py",
            "build_interview_graph in interview_graph.py",
        ),
        ("Cache.get", "app/cache.py", "Cache.get in cache.py"),
        ("setup_socket_events.send_answer", "socket_events.py", "send_answer in socket_events.py"),
        ("Chat.connect", "src/components/Chat.jsx", "connect in Chat.jsx"),
        ("LoginForm.submit", "src/LoginPage.jsx", "LoginForm.submit in LoginPage.jsx"),
    ],
)
def test_code_titles_are_short(name: str, path: str, title: str) -> None:
    project = ProjectInput("p", "r", "A very long name", hotspots=[HotspotInput(name, path, "c")])
    assert titles(project) == [title]


def test_long_claims_get_a_short_title_but_stay_whole() -> None:
    claim = (
        "Architected an adaptive interview state machine via LangGraph StateGraph, parsing "
        "candidate resumes to drive contextual drill-downs."
    )
    [topic] = plan_topics([ProjectInput("p", "r", "X", claims=[ClaimInput(claim, False, [])])], 900)
    assert topic["title"] == (
        "Architected an adaptive interview state machine via LangGraph StateGraph…"
    )
    assert topic["claim"] == claim


def test_nothing_to_ask_about_gives_an_empty_plan() -> None:
    assert plan_topics([ProjectInput("p", "r", "Empty")], 1800) == []
