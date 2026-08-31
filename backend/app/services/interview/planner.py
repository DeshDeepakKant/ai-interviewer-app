"""Topic planning. Pure and deterministic: the same inputs always give the same plan."""

from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass, field
from itertools import zip_longest
from pathlib import PurePosixPath
from textwrap import shorten
from typing import Literal, TypedDict

from app.services.repo_analyzer.hotspots import is_markup, role_of

SECONDS_PER_TOPIC = 150
MIN_TOPICS = 5
MAX_TOPICS = 10
# Claims asked about before the first topic about code. Further ones take turns with it.
CLAIMS_FIRST = 3
MAX_TITLE = 80
MIN_AUTHORED_SHARE = 0.5


class Topic(TypedDict):
    """Stored as JSON in the interview and in the graph's checkpoints."""

    id: str
    project_id: str
    repo_id: str
    title: str
    kind: Literal["claim", "hotspot", "stack_gap"]
    claim: str | None
    chunk_ids: list[str]  # where to start looking; more is retrieved by searching


@dataclass(frozen=True)
class ClaimInput:
    text: str
    supported: bool  # by the code, wholly or partly
    chunk_ids: list[str]  # evidence, limited to chunks the candidate wrote


@dataclass(frozen=True)
class HotspotInput:
    name: str
    path: str
    chunk_id: str


@dataclass(frozen=True)
class ProjectInput:
    project_id: str
    repo_id: str
    name: str
    claims: Sequence[ClaimInput] = field(default_factory=list)
    hotspots: Sequence[HotspotInput] = field(default_factory=list)  # best first
    missing_stack: Sequence[str] = field(default_factory=list)  # listed, but not found in the code


def topic_count(time_limit_s: int) -> int:
    return max(MIN_TOPICS, min(MAX_TOPICS, time_limit_s // SECONDS_PER_TOPIC))


def plan_topics(projects: Sequence[ProjectInput], time_limit_s: int) -> list[Topic]:
    """Take topics from each project in turn, so that every project gets covered."""
    per_project = [_project_topics(project) for project in projects]
    in_turn = [topic for row in zip_longest(*per_project) for topic in row if topic is not None]
    chosen = in_turn[: topic_count(time_limit_s)]
    names = {project.project_id: project.name for project in projects}
    for number, topic in enumerate(chosen, start=1):
        topic["id"] = f"t{number}"
        if len(projects) > 1:
            topic["title"] = f"{names[topic['project_id']]}: {topic['title']}"
    return chosen


def interview_order(hotspots: Sequence[HotspotInput]) -> list[HotspotInput]:
    """Logic first; pages, sample data and settings only once there is nothing else.

    Within each of the two groups, no file comes up twice before all have come up once.
    """
    used: Counter[tuple[bool, str]] = Counter()
    keys = []
    for rank, hotspot in enumerate(hotspots):
        role = role_of(hotspot.path)
        last = role == "support" or is_markup(hotspot.path, hotspot.name)
        keys.append((last, used[last, hotspot.path], role != "logic", role == "support", rank))
        used[last, hotspot.path] += 1
    return [hotspots[key[-1]] for key in sorted(keys)]


def _project_topics(project: ProjectInput) -> list[Topic]:
    """What the resume claims, then the code, then technologies the code does not show."""

    def topic(
        title: str,
        kind: Literal["claim", "hotspot", "stack_gap"],
        chunk_ids: list[str],
        claim: str | None = None,
    ) -> Topic:
        return Topic(
            id="",
            project_id=project.project_id,
            repo_id=project.repo_id,
            title=title,
            kind=kind,
            claim=claim,
            chunk_ids=chunk_ids,
        )

    supported = [claim for claim in project.claims if claim.supported and claim.chunk_ids]
    unverified = [claim for claim in project.claims if claim not in supported]
    # A hotspot that already backs a claim would be asked about twice
    used = {chunk_id for claim in supported for chunk_id in claim.chunk_ids}
    code = [
        topic(_code_title(hotspot), "hotspot", [hotspot.chunk_id])
        for hotspot in interview_order([h for h in project.hotspots if h.chunk_id not in used])
    ]
    claims = [
        topic(_claim_title(claim.text), "claim", claim.chunk_ids, claim.text)
        for claim in [*supported, *unverified]
    ]
    gaps = [
        topic(f"How {name} is used", "stack_gap", [], f"The resume lists {name} for this project")
        for name in project.missing_stack
    ]
    in_turn = zip_longest(code, claims[CLAIMS_FIRST:])
    mixed = [item for pair in in_turn for item in pair if item is not None]
    return claims[:CLAIMS_FIRST] + mixed + gaps


def _claim_title(text: str) -> str:
    title = shorten(text, MAX_TITLE, placeholder="…")
    if title.endswith("…"):
        return title.rstrip(" ,;:.…-") + "…"
    return title.rstrip(".")


def _code_title(hotspot: HotspotInput) -> str:
    """`Cache.get in cache.py`. The function around a nested one is left out."""
    file = PurePosixPath(hotspot.path)
    outer, _, name = hotspot.name.rpartition(".")
    owner = outer.rpartition(".")[2]
    if owner[:1].isupper() and owner != file.stem:
        name = f"{owner}.{name}"
    return f"{name} in {file.name}"
