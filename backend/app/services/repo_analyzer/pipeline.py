"""Clone, read, parse, attribute, rank, embed, summarise, match claims, store."""

import asyncio
import hashlib
import tempfile
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from itertools import batched
from pathlib import Path
from typing import Any
from uuid import UUID

from sqlalchemy import delete, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import Base, uuid7
from app.db.models import CodeChunk, CodeEdge, CodeNode, Project, Repo, User
from app.llm.provider import CallContext
from app.llm.schemas import RepoSummary
from app.runtime import Runtime
from app.services.injection import scan, scan_path, to_signal
from app.services.repo_analyzer.authorship import (
    authored_share,
    authorship_signals,
    commit_history,
    contributors,
    line_authors,
)
from app.services.repo_analyzer.chunker import make_chunks
from app.services.repo_analyzer.claims import match_claims
from app.services.repo_analyzer.clone import CloneError, clone
from app.services.repo_analyzer.files import MAX_TOTAL_CHARS, load_source_files
from app.services.repo_analyzer.hotspots import Hotspot, centrality, rank_hotspots
from app.services.repo_analyzer.parser import build_graph
from app.services.repo_analyzer.summaries import Summariser
from app.services.repo_analyzer.types import Chunk, CodeGraph, Signal, SourceFile

# Bounds what one analysis can cost: $0.77 of embeddings, and ten minutes of the 100 texts a
# minute that Gemini's free tier allows. The candidate's own code is kept first.
MAX_CHUNKS = 1_000
INSERT_BATCH = 1_000


@dataclass(frozen=True)
class Checkout:
    """Everything that needs the working copy, read before the copy is deleted."""

    commit_sha: str
    commit_count: int
    files: list[SourceFile]
    authors: dict[str, list[str]]
    contributor_count: int
    signals: list[Signal]


@dataclass(frozen=True)
class Target:
    repo_id: UUID
    project_id: UUID
    user_id: UUID
    url: str
    emails: list[str]


async def analyze(runtime: Runtime, repo_id: UUID) -> None:
    target = await _load_target(runtime, repo_id)

    await _set_stage(runtime, repo_id, "Cloning the repository")
    checkout = await _read_checkout(runtime, target)

    await _set_stage(runtime, repo_id, "Parsing code")
    graph = await asyncio.to_thread(build_graph, checkout.files)
    chunks = await asyncio.to_thread(make_chunks, checkout.files, graph)

    def share(path: str, start_line: int, end_line: int) -> float:
        return authored_share(checkout.authors.get(path, []), start_line, end_line, target.emails)

    node_shares = {n.key: share(n.path, n.start_line, n.end_line) for n in graph.nodes}
    chunk_shares = {c: share(c.path, c.start_line, c.end_line) for c in chunks}
    hotspots = rank_hotspots(graph, node_shares)
    total_chunks = len(chunks)
    chunks = sorted(chunks, key=lambda c: -chunk_shares[c])[:MAX_CHUNKS]

    await _set_stage(runtime, repo_id, "Indexing code for search")
    vectors = await _embed(runtime, repo_id, chunks)

    await _set_stage(runtime, repo_id, "Summarising the important parts")
    by_node = {chunk.node_key: chunk for chunk in reversed(chunks) if chunk.node_key}
    to_summarise = [by_node[h.node_key] for h in hotspots if h.node_key in by_node]
    summariser = Summariser(
        runtime.llm,
        runtime.session_factory,
        CallContext(repo_id=repo_id),
        model=f"{runtime.settings.llm_provider}:{runtime.settings.llm_model_fast}",
        owner=target.user_id,
    )
    summaries, overview = await summariser.summarise(to_summarise, checkout.files)

    await _set_stage(runtime, repo_id, "Matching resume claims to code")
    async with runtime.session_factory() as session:
        await _store_code(
            session,
            repo_id,
            graph,
            node_shares,
            hotspots,
            chunks,
            chunk_shares,
            vectors,
            summaries,
            _embed_model(runtime),
        )
        await match_claims(session, runtime.embeddings, target.project_id, repo_id)
        repo = await session.get_one(Repo, repo_id)
        repo.commit_sha = checkout.commit_sha
        repo.summary = overview.summary
        repo.signals = [
            {"kind": s.kind, "title": s.title, "explanation": s.explanation}
            for s in checkout.signals
        ]
        lines = sum(len(authors) for authors in checkout.authors.values())
        mine = sum(
            len(a) * authored_share(a, 1, len(a), target.emails) for a in checkout.authors.values()
        )
        repo.stats = {
            "files": len(checkout.files),
            "functions": sum(node.kind == "function" for node in graph.nodes),
            "classes": sum(node.kind == "class" for node in graph.nodes),
            "commits": checkout.commit_count,
            "contributors": checkout.contributor_count,
            "authored_share": round(mine / lines, 3) if lines else 0.0,
            "chunks_indexed": len(chunks),
            "chunks_total": total_chunks,
        }
        await session.commit()


async def _load_target(runtime: Runtime, repo_id: UUID) -> Target:
    async with runtime.session_factory() as session:
        row = await session.execute(
            select(Repo.url, Project.id, User.id, User.git_emails, User.email)
            .join(Project, Repo.project_id == Project.id)
            .join(User, Project.user_id == User.id)
            .where(Repo.id == repo_id)
        )
        url, project_id, user_id, git_emails, account_email = row.one()
    # Until the candidate confirms their git emails, the account email is the best guess
    return Target(repo_id, project_id, user_id, url, git_emails or [account_email])


async def _set_stage(runtime: Runtime, repo_id: UUID, stage: str) -> None:
    async with runtime.session_factory() as session:
        repo = await session.get_one(Repo, repo_id)
        repo.stage = stage
        await session.commit()


async def _read_checkout(runtime: Runtime, target: Target) -> Checkout:
    with tempfile.TemporaryDirectory(prefix="repo-", ignore_cleanup_errors=True) as tmp:
        root = Path(tmp) / "checkout"
        cloned = await clone(target.url, root)
        await _set_stage(runtime, target.repo_id, "Reading files and history")
        files = await asyncio.to_thread(load_source_files, root)
        if sum(len(file.text) for file in files) > MAX_TOTAL_CHARS:
            raise CloneError(
                "This repository is too large to analyse: "
                f"it has more than {MAX_TOTAL_CHARS // 1_000_000} MB of source code."
            )
        if not any(file.language != "other" for file in files):
            raise CloneError("No Python, JavaScript or TypeScript code was found in this repo.")
        authors = await line_authors(root, [file.path for file in files])
        commits = await commit_history(root)
    planted = await asyncio.to_thread(_planted_instructions, files)
    readme = next((f.text for f in files if f.path.lower().startswith("readme")), None)
    return Checkout(
        commit_sha=cloned.commit_sha,
        commit_count=cloned.commit_count,
        files=files,
        authors=authors,
        contributor_count=len(contributors(commits)),
        signals=[*authorship_signals(commits, target.emails, readme), *planted],
    )


def _planted_instructions(files: Sequence[SourceFile]) -> list[Signal]:
    signal = to_signal(
        finding
        for file in files
        for finding in (*scan_path(file.path), *scan(file.text, file.path))
    )
    return [signal] if signal else []


def content_hash(chunk: Chunk, model: str) -> str:
    """Includes the model: another model's vectors are not comparable with this one's."""
    return hashlib.sha256(f"{model}\n{embedding_text(chunk)}".encode()).hexdigest()


def embedding_text(chunk: Chunk) -> str:
    """The path and symbol name carry meaning that the code alone may lack."""
    symbol = chunk.node_key.partition("::")[2] if chunk.node_key else ""
    return f"{chunk.path} {symbol}\n{chunk.content}"


async def _embed(
    runtime: Runtime, repo_id: UUID, chunks: Sequence[Chunk]
) -> dict[Chunk, Sequence[float]]:
    """Embed the chunks, reusing vectors from the previous analysis where the code is the same."""
    model = _embed_model(runtime)
    async with runtime.session_factory() as session:
        rows = await session.execute(
            select(CodeChunk.content_hash, CodeChunk.embedding).where(CodeChunk.repo_id == repo_id)
        )
        known: dict[str, Sequence[float]] = {digest: vector for digest, vector in rows}
    hashes = {chunk: content_hash(chunk, model) for chunk in chunks}
    new = {hashes[c]: embedding_text(c) for c in chunks if hashes[c] not in known}
    if new:
        vectors = await runtime.embeddings.embed(list(new.values()), "document")
        known |= dict(zip(new, vectors, strict=True))
    return {chunk: known[hashes[chunk]] for chunk in chunks}


def _embed_model(runtime: Runtime) -> str:
    """Whose vectors these are. Every real chat provider shares the one embedding model."""
    settings = runtime.settings
    return "fake" if settings.llm_provider == "fake" else settings.embed_model


async def _store_code(
    session: AsyncSession,
    repo_id: UUID,
    graph: CodeGraph,
    node_shares: dict[str, float],
    hotspots: Sequence[Hotspot],
    chunks: Sequence[Chunk],
    chunk_shares: dict[Chunk, float],
    vectors: dict[Chunk, Sequence[float]],
    summaries: dict[Chunk, RepoSummary],
    embed_model: str,
) -> None:
    """Replace the previous analysis in one transaction."""
    for table in (CodeChunk, CodeEdge, CodeNode):
        await session.execute(delete(table).where(table.repo_id == repo_id))

    ids = {node.key: uuid7() for node in graph.nodes}
    central = centrality(graph)
    ranks = {hotspot.node_key: rank for rank, hotspot in enumerate(hotspots, start=1)}
    nodes = [
        {
            "id": ids[node.key],
            "repo_id": repo_id,
            "kind": node.kind,
            "path": node.path,
            "name": node.name,
            "start_line": node.start_line,
            "end_line": node.end_line,
            "language": node.language,
            "authored_share": node_shares[node.key],
            "centrality": central.get(node.key, 0.0),
            "hotspot_rank": ranks.get(node.key),
        }
        for node in graph.nodes
    ]
    edges = (  # there can be 400,000, so their rows are made one batch at a time
        {
            "repo_id": repo_id,
            "src_node_id": ids[edge.src_key],
            "dst_node_id": ids[edge.dst_key],
            "kind": edge.kind,
        }
        for edge in graph.edges
    )
    rows = [
        {
            "repo_id": repo_id,
            "node_id": ids[chunk.node_key] if chunk.node_key else None,
            "path": chunk.path,
            "start_line": chunk.start_line,
            "end_line": chunk.end_line,
            "content": chunk.content,
            "content_hash": content_hash(chunk, embed_model),
            "authored_share": chunk_shares[chunk],
            "summary": summaries[chunk].summary if chunk in summaries else None,
            "embedding": vectors[chunk],
        }
        for chunk in chunks
    ]
    tables: list[tuple[type[Base], Iterable[dict[str, Any]]]]
    tables = [(CodeNode, nodes), (CodeEdge, edges), (CodeChunk, rows)]
    for model, values in tables:
        for batch in batched(values, INSERT_BATCH):
            await session.execute(insert(model), list(batch))
