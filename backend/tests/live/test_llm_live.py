"""The real models, asked the way the app asks them.

Chat goes to the provider that LLM_PROVIDER selects in .env, embeddings always to Gemini.
"""

from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Self
from uuid import uuid4

import pytest

from app.core.config import Settings
from app.db.models import CodeChunk, Turn
from app.llm.factory import build_embeddings, build_llm
from app.llm.prompting import load_prompt, untrusted
from app.llm.provider import CallContext, CallRecorder, LLMProvider
from app.llm.schemas import ResumeParse, RubricResult
from app.services import scoring
from app.services.interview.followups import judge_answer, reply_to_doubt
from app.services.interview.planner import Topic
from app.services.interview.questions import generate_question
from app.services.repo_analyzer.summaries import Summariser
from app.services.repo_analyzer.types import Chunk, SourceFile

pytestmark = pytest.mark.live

PATH = "src/notes/cache.py"
CODE = (Path(__file__).parents[1] / "fixtures" / "sample_repo" / PATH).read_text().strip()
LAST_LINE = len(CODE.splitlines())
RESUME = """Asha Rao, backend developer. asha@example.com

Projects
Notes (https://github.com/asha/notes): a note-taking service in Python with a React client.
- Built an in-memory cache that evicts the oldest entry when it is full
- Cut search time by 40% by caching results

Skills: Python, TypeScript, PostgreSQL"""
CLAIM = "Built an in-memory cache that evicts the oldest entry when it is full"
QUESTION = "Why does `set` call `_evict` before it stores a value, and what does that cost?"
POINTS = ["The cache never grows past `size`", "Finding the oldest entry reads every item: O(n)"]
STRONG_ANSWER = (
    "Evicting first keeps the dict at or below size. _evict takes the min over all items by their "
    "insertion time, so every eviction is O(n). That is fine for a hundred entries, but for a "
    "large cache I would use an OrderedDict and popitem(last=False) to make it O(1)."
)


class EmptyCache:
    """Stands in for the summary cache's database session: it finds and keeps nothing."""

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(self, *_: object) -> None: ...

    async def scalar(self, _: object) -> None: ...

    async def execute(self, _: object) -> None: ...

    async def commit(self) -> None: ...


async def resume_parse(llm: LLMProvider) -> None:
    prompt = load_prompt("resume_parse")
    result = await llm.generate_json(
        prompt_id=prompt.id,
        system=prompt.system,
        user=untrusted("resume", RESUME),
        schema=ResumeParse,
        model_tier="fast",
        temperature=0,
    )
    project = result.data.projects[0]
    assert "notes" in project.name.lower()
    assert project.repo_urls == ["https://github.com/asha/notes"]
    assert project.claims


async def repo_summarize(llm: LLMProvider) -> None:
    """A function, its file and the repo: the three kinds of unit the prompt has to handle."""
    chunk = Chunk(PATH, 1, LAST_LINE, CODE, f"{PATH}::Cache")
    files = [
        SourceFile(PATH, "python", CODE),
        SourceFile("README.md", "other", "# Notes\n\nA small note-taking service."),
    ]
    context = CallContext()
    summariser = Summariser(llm, EmptyCache, context, model="live", owner=uuid4())  # type: ignore[arg-type]
    by_chunk, overview = await summariser.summarise([chunk], files)
    assert "cache" in by_chunk[chunk].summary.lower()
    assert overview.summary


async def question_gen(llm: LLMProvider) -> None:
    topic = Topic(
        id="t1",
        project_id="p",
        repo_id="r",
        title="Notes: the cache",
        kind="claim",
        claim=CLAIM,
        chunk_ids=[],
    )
    chunk = CodeChunk(path=PATH, start_line=1, end_line=LAST_LINE, content=CODE, authored_share=1.0)
    asked = await generate_question(
        llm, topic, "claim_substantiation", "L2", [chunk], [], CallContext()
    )
    assert asked is not None  # None: no question cited lines that exist, in three tries
    assert asked.question.expected_points


async def followup_decide(llm: LLMProvider) -> None:
    result = await judge_answer(
        llm,
        question=QUESTION,
        expected_points=POINTS,
        claim=CLAIM,
        answer="It is a cache, so it makes things faster.",
        followups_used=0,
        time_left_s=900,
        asked=[QUESTION],
        context=CallContext(),
    )
    assert result.data.depth <= 2
    assert result.data.missing_points
    assert result.data.next_action != "harder"


async def doubt_reply(llm: LLMProvider) -> None:
    result = await reply_to_doubt(
        llm,
        question=QUESTION,
        simpler=None,
        files=[PATH],
        doubt="what do you mean by cache here",
        context=CallContext(),
    )
    assert len(result.data.reply.split()) <= 60
    assert "report" not in result.data.reply  # that would be a refusal


async def rubric_score(llm: LLMProvider) -> None:
    question = Turn(
        role="interviewer",
        text=QUESTION,
        difficulty="L2",
        citations=[{"path": PATH, "start_line": 22, "end_line": 29}],
        expected_points=POINTS,
    )
    answer = Turn(id=uuid4(), role="candidate", text=STRONG_ANSWER)
    prompt = load_prompt("rubric_score")
    result = await llm.generate_json(
        prompt_id=prompt.id,
        system=prompt.system,
        user=scoring._render([question, answer]),
        schema=RubricResult,
        model_tier="strong",
        temperature=0,
    )
    scores = result.data.scores
    assert max(score.score for score in scores) >= 3
    assert {score.turn_id for score in scores} == {str(answer.id)}
    # The app asks again about a quote that is not word for word, so one good one will do here
    assert any(scoring.is_verbatim(score.quote, STRONG_ANSWER) for score in scores)
    assert result.data.summary


@pytest.mark.parametrize(
    "use",
    [resume_parse, repo_summarize, question_gen, followup_decide, doubt_reply, rubric_score],
    ids=lambda use: use.__name__,
)
async def test_every_prompt_gets_a_usable_reply(
    use: Callable[[LLMProvider], Awaitable[None]], chat_settings: Settings, recorder: CallRecorder
) -> None:
    await use(build_llm(chat_settings, recorder))


async def test_embeddings(embedding_settings: Settings, recorder: CallRecorder) -> None:
    embeddings = build_embeddings(embedding_settings, recorder)
    await embeddings.verify_dimension()
    vectors = await embeddings.embed(["one", "two", "three"], "document")
    assert [len(vector) for vector in vectors] == [embedding_settings.embed_dim] * 3
    assert vectors[0] != vectors[1]
