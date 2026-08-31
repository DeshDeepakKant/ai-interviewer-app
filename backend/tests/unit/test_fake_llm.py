import json
from pathlib import Path

import pytest

from app.llm.demo import repo_summarize, resume_parse
from app.llm.fake import FakeEmbeddingProvider, FakeLLMProvider, words
from app.llm.prompting import load_prompt, untrusted
from app.llm.provider import LLMOutputError
from app.llm.schemas import ResumeParse

FIXTURE = json.loads(
    (Path(__file__).parents[1] / "fixtures" / "llm" / "resume_parse.json").read_text()
)


async def parse(llm: FakeLLMProvider) -> ResumeParse:
    prompt = load_prompt("resume_parse")
    result = await llm.generate_json(
        prompt_id=prompt.id, system=prompt.system, user="...", schema=ResumeParse, model_tier="fast"
    )
    return result.data


async def test_fixture_comes_back_as_a_validated_object() -> None:
    parsed = await parse(FakeLLMProvider({"resume_parse": [FIXTURE]}))
    assert parsed.projects[0].claims[0].kind == "metric"


async def test_invalid_fixture_fails_loudly() -> None:
    with pytest.raises(LLMOutputError):
        await parse(FakeLLMProvider({"resume_parse": [{"projects": "none"}]}))


async def test_fake_embeddings_put_related_texts_closer() -> None:
    embeddings = FakeEmbeddingProvider(dim=768)
    query, related, unrelated = await embeddings.embed(
        ["retry failed request", "def retryFailedRequest():", "class InvoicePrinter:"], "query"
    )

    def similarity(a: list[float], b: list[float]) -> float:
        return sum(x * y for x, y in zip(a, b, strict=True))

    assert len(query) == 768
    assert similarity(query, query) == pytest.approx(1)
    assert similarity(query, related) > similarity(query, unrelated)


def test_words_splits_identifiers() -> None:
    assert words("parse_HTTPRequest v2") == ["parse", "http", "request", "v", "2"]


def test_demo_repository_summary_names_the_main_files() -> None:
    summaries = "src/cache.py: Demo summary of src/cache.py.\nsrc/store.py: Demo summary."
    prompt = "Unit: repository\n" + untrusted("code", summaries)
    assert repo_summarize(prompt)["summary"] == (
        "Demo summary of this repository. Its main code is in src/cache.py, src/store.py."
    )


def test_demo_claims_are_sentences_not_a_name_beside_a_link() -> None:
    text = (
        "notes-app https://github.com/asha/notes-app\n"
        "Built notes-app, which cut startup time by 40 percent"
    )
    [project] = resume_parse(untrusted("resume", text))["projects"]
    assert [claim["text"] for claim in project["claims"]] == [
        "Built notes-app, which cut startup time by 40 percent"
    ]
