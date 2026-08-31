"""Question generation, and the check that keeps every question grounded in real code."""

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.db.models import CodeChunk
from app.llm.prompting import load_prompt, untrusted
from app.llm.provider import CallContext, EmbeddingProvider, LLMOutputError, LLMProvider
from app.llm.schemas import Citation, Dimension, GeneratedQuestion
from app.services.interview.planner import MIN_AUTHORED_SHARE, Topic
from app.services.repo_analyzer.hotspots import role_of
from app.services.retrieval import search_chunks

MAX_ATTEMPTS = 3  # the first try and two regenerations
MAX_CHUNKS = 4
MAX_CITED_CHARS = 2000  # of code shown to whoever judges the answer


@dataclass(frozen=True)
class AskedQuestion:
    question: GeneratedQuestion
    tokens: int


async def relevant_chunks(
    session: AsyncSession, embeddings: EmbeddingProvider, topic: Topic
) -> list[CodeChunk]:
    """The topic's own evidence first, then the nearest code the candidate wrote."""
    ids = [UUID(chunk_id) for chunk_id in topic["chunk_ids"]]
    own = (
        await session.scalars(
            select(CodeChunk).where(
                CodeChunk.id.in_(ids), CodeChunk.authored_share >= MIN_AUTHORED_SHARE
            )
        )
    ).all()
    chunks = sorted(own, key=lambda chunk: ids.index(chunk.id))[:MAX_CHUNKS]
    if len(chunks) < MAX_CHUNKS:
        await session.commit()  # do not keep a connection while waiting for the embedding service
        [query] = await embeddings.embed([topic["claim"] or topic["title"]], "query")
        hits = await search_chunks(
            session,
            [UUID(topic["repo_id"])],
            query,
            limit=MAX_CHUNKS * 2,
            min_authored_share=MIN_AUTHORED_SHARE,
        )
        seen = {chunk.id for chunk in chunks}
        # A page can be the nearest by praising what other code does
        hits.sort(key=lambda hit: role_of(hit.chunk.path) != "logic")
        chunks += [hit.chunk for hit in hits if hit.chunk.id not in seen]
    return chunks[:MAX_CHUNKS]


async def cited_code(
    session: AsyncSession, repo_id: UUID, citations: Sequence[Mapping[str, Any]]
) -> str:
    """The lines a question is about, so that a doubt about them can be answered."""
    blocks, left = [], MAX_CITED_CHARS
    for cited in citations:
        path, start, end = cited["path"], cited["start_line"], cited["end_line"]
        chunk = await session.scalar(
            select(CodeChunk)
            .where(
                CodeChunk.repo_id == repo_id,
                CodeChunk.path == path,
                CodeChunk.start_line <= start,
                CodeChunk.end_line >= end,
            )
            .options(defer(CodeChunk.embedding))
            .limit(1)
        )
        if chunk is None or left <= 0:
            continue
        lines = chunk.content.split("\n")[start - chunk.start_line : end - chunk.start_line + 1]
        text = number_lines("\n".join(lines), start)[:left]
        left -= len(text)
        blocks.append(untrusted("code", text, path=path, lines=f"{start}-{end}"))
    return "\n\n".join(blocks)


def citation_problems(citations: Sequence[Citation], chunks: Sequence[CodeChunk]) -> list[str]:
    """Why these citations cannot be trusted; empty when all of them are fine."""
    if not citations:
        return ["no citation: cite at least one line range from the excerpts"]
    problems = []
    for citation in citations:
        where = f"{citation.path}:{citation.start_line}-{citation.end_line}"
        in_file = [chunk for chunk in chunks if chunk.path == citation.path]
        if not in_file:
            problems.append(f"{where}: this file is not in the excerpts")
            continue
        inside = [
            chunk
            for chunk in in_file
            if chunk.start_line <= citation.start_line <= citation.end_line <= chunk.end_line
        ]
        if not inside:
            problems.append(f"{where}: these lines are not in the excerpts")
        elif all(chunk.authored_share < MIN_AUTHORED_SHARE for chunk in inside):
            problems.append(f"{where}: the candidate did not write most of these lines")
    return problems


def spoken(text: str) -> str:
    """Questions are read aloud, and shown as plain text, so they carry no Markdown."""
    return re.sub(r"\*\*(\S(?:.*?\S)?)\*\*", r"\1", text.replace("`", "")).strip()


async def generate_question(
    llm: LLMProvider,
    topic: Topic,
    focus: Dimension,
    difficulty: str,
    chunks: Sequence[CodeChunk],
    previous: Sequence[str],
    context: CallContext,
) -> AskedQuestion | None:
    """A question whose citations check out, or None when the model cannot produce one."""
    if not chunks:
        return None
    prompt = load_prompt("question_gen")
    request = _render(topic, focus, difficulty, chunks, previous)
    feedback = ""
    tokens = 0
    for _ in range(MAX_ATTEMPTS):
        try:
            result = await llm.generate_json(
                prompt_id=prompt.id,
                system=prompt.system,
                user=request + feedback,
                schema=GeneratedQuestion,
                model_tier="strong",
                temperature=0.4,
                context=context,
            )
        except LLMOutputError:
            continue
        tokens += result.tokens_in + result.tokens_out
        problems = citation_problems(result.data.citations, chunks)
        if _key(result.data.question) in {_key(question) for question in previous}:
            problems.append("this question was already asked")
        text = spoken(result.data.question)
        if not text:
            problems.append("the question is empty")
        if not problems:
            return AskedQuestion(result.data.model_copy(update={"question": text}), tokens)
        listed = "\n".join(f"- {problem}" for problem in problems)
        feedback = "\n\nYour previous question was rejected:\n" + untrusted("problems", listed)
    return None


def number_lines(content: str, start_line: int) -> str:
    lines = content.split("\n")
    return "\n".join(f"{number}| {line}" for number, line in enumerate(lines, start=start_line))


def _render(
    topic: Topic,
    focus: Dimension,
    difficulty: str,
    chunks: Sequence[CodeChunk],
    previous: Sequence[str],
) -> str:
    parts = [f"Focus: {focus}\nDifficulty: {difficulty}", untrusted("topic", topic["title"])]
    if topic["claim"]:
        parts.append(untrusted("claim", topic["claim"]))
    parts += [
        untrusted(
            "code",
            number_lines(chunk.content, chunk.start_line),
            path=chunk.path,
            lines=f"{chunk.start_line}-{chunk.end_line}",
            authored_share=f"{chunk.authored_share:.2f}",
        )
        for chunk in chunks
    ]
    if previous:
        asked = "\n".join(f"- {question}" for question in previous)
        parts.append("Questions already asked:\n" + untrusted("questions", asked))
    return "\n\n".join(parts)


def _key(question: str) -> str:
    return re.sub(r"\W+", " ", question.lower()).strip()
