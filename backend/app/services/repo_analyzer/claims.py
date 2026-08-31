"""Deciding how much of a resume claim the code shows.

"Supported" means "the code contains what the claim talks about", not "the claim is true".
`partial` means some of it, and `unverified` nothing that counts. The last two only make a claim a
good thing to ask about.

The technologies, identifiers and figures of a claim decide. Ordinary words only confirm them,
because "candidate" or "session" can be found in any repository.
"""

import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from typing import Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.db.models import Claim, CodeChunk
from app.llm.provider import EmbeddingProvider
from app.services.repo_analyzer.hotspots import role_of
from app.services.retrieval import search_chunks

NEAREST = 8  # chunks looked at for a claim's ordinary words, besides those with its technologies
MAX_EVIDENCE = 3
NAME_WEIGHT = 3  # against 1 for an ordinary word
# Share of the ordinary words that the evidence must contain
WORDS_BESIDE_NAMES = 0.5
WORDS_ALONE = 0.75  # for a claim that names no technology
WORDS_ALONE_PARTIAL = 0.5
MIN_WORDS_PARTIAL = 3  # two ordinary words meet by accident
MAX_LISTED = 5  # in a note

_CODE = re.compile(r"\.(?:py|[cm]?[jt]s|[jt]sx|sql|prisma|graphql)$")
_STOPWORDS = frozenset(
    "a an and as at by for from in into is it of on or our over than that the their this to up use"
    " used using via was were which while with within across all also application app based build"
    " built code create created design designed develop developed feature features implement"
    " implemented improve improved including integrated made project reduce reduced support"
    " supports system tool user users work worked"
    # What resumes say about any kind of work
    " achieve achieved adaptive architect architected backend cutting containerised"
    " containerized deliver delivered deploy deployed drive driving enable enabled enabling"
    " engineer engineered ensure ensuring frontend"
    " full high led maintained modern optimize optimized optimised production robust scalable"
    " seamless solution spearheaded sustain sustained sustaining technical through various write"
    " wrote written".split()
)
# Languages say little about a claim, and files in most of them are not analysed at all
_LANGUAGES = frozenset(
    "python javascript typescript java go golang rust kotlin swift php ruby scala sql html css"
    " c++ c#".split()
)
# Written like a technology, but in no way distinctive
_COMMON_NAMES = frozenset(
    "ai api apis crud git github http https id llm llms ml mvp pdf rest saas ui url urls ux".split()
)
# Technologies that are often written in lower case, or that start a sentence
_KNOWN_NAMES = frozenset(
    "airflow alembic angular ansible aws azure celery django docker elasticsearch express firebase"
    " flask gcp gemini grafana graphql groq grpc helm jenkins jest jwt kafka keras kubernetes"
    " langchain langgraph mongo mongodb mysql neo4j nginx numpy oauth openai pandas pgvector"
    " postgres postgresql prometheus pydantic pytest pytorch rabbitmq react redis redux sklearn"
    " socketio spark sqlalchemy sqlite supabase svelte tailwind tensorflow terraform vue webrtc"
    " websocket websockets".split()
)
_LIBRARY = re.compile(r"(?:python|node)-[a-z0-9-]+|[a-z0-9]+\.(?:js|io|py|net)", re.IGNORECASE)
# Names that code spells in another way. The patterns ignore case.
_SPELLINGS = {
    "docker": r"\bdocker",
    "kubernetes": r"\bkubernetes|\bk8s|\bkubectl",
    "multi-tenancy": r"tenan(?:t|cy)",
    "multi-tenant": r"tenan(?:t|cy)",
    "next.js": r"\bfrom ['\"]next\b|\"next\":",
    "node.js": r"\bnode\b|\bprocess\.env\b|\brequire\(",
    "postgres": r"\bpostgres|\bpsycopg|\basyncpg",
    "postgresql": r"\bpostgres|\bpsycopg|\basyncpg",
    # Nobody writes "RBAC" in code. Deciding by comparing somebody's role is what it means.
    "rbac": r"\brbac|\brole\b\W{0,3}\s*(?:[!=]==?|(?:not )?in\b)|\b(?:require|check|has)_?roles?\b",
}
_TOKEN = re.compile(
    r"(?P<figure>\d[\d,]*(?:\.\d+)?)\s?(?P<unit>%|(?:percent|ms|milliseconds?|seconds?|s|x|k|m)\b)?"
    r"|(?P<word>[A-Za-z][A-Za-z0-9]*(?:[+#]+|(?:[.-][A-Za-z0-9]+)*))"
)
_SENTENCE_END = re.compile(r"(?:^|[.:;•]\s)\W*$")

Status = Literal["supported", "partial", "unverified"]


@dataclass(frozen=True)
class Name:
    """A technology or an identifier, as the claim writes it."""

    text: str
    pattern: re.Pattern[str]
    hint: str  # lower-case text that every match contains, for skipping most chunks quickly


@dataclass(frozen=True)
class Figure:
    number: str
    text: str  # with its unit: "40%"


@dataclass(frozen=True)
class Parts:
    names: list[Name]
    figures: list[Figure]
    words: set[str]  # stems


@dataclass(frozen=True)
class Match:
    status: Status
    note: str
    evidence: list[CodeChunk] = field(default_factory=list)


@dataclass(frozen=True)
class Searchable:
    """A chunk with the text to search in, which is prepared once for all claims."""

    chunk: CodeChunk
    text: str
    lower: str


@dataclass(frozen=True)
class _Source:
    chunk: CodeChunk
    names: frozenset[str]
    words: frozenset[str]


def stem(word: str) -> str:
    for suffix in ("ing", "ies", "ers", "er", "ed", "es", "e", "s"):
        if word.endswith(suffix) and len(word) - len(suffix) >= 3:
            return word[: -len(suffix)]
    return word


def terms(text: str) -> set[str]:
    spaced = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", text)
    found = re.findall(r"[a-z][a-z0-9+#]*", spaced.lower())
    return {stem(word) for word in found if len(word) > 2 and word not in _STOPWORDS}


def numbers(text: str) -> set[str]:
    return {number.replace(",", "") for number in re.findall(r"\d[\d,]*(?:\.\d+)?", text)}


def parts_of(claim: str, kind: str) -> Parts:
    if claim.isupper():
        claim = claim.lower()
    names: dict[str, Name] = {}
    figures: list[Figure] = []
    words: set[str] = set()
    title_case = _is_title_case(claim)
    after_name = False
    for match in _TOKEN.finditer(claim):
        if match["figure"]:
            unit = match["unit"] or ""
            # "OAuth 2.0" is a version. Without a unit, only a metric is about its numbers.
            if unit or (kind == "metric" and not after_name):
                space = " " if unit.isalpha() and len(unit) > 1 else ""
                number = match["figure"]
                figures.append(Figure(number.replace(",", ""), f"{number}{space}{unit}"))
            after_name = False
            continue
        starts = title_case or bool(_SENTENCE_END.search(claim[: match.start()]))
        after_name = False
        for word in _split(match["word"]):
            if _is_name(word, starts_sentence=starts):
                names.setdefault(word.lower(), _name(word))
            elif word.lower() not in _LANGUAGES:
                words |= terms(word)
                continue
            after_name = True
    return Parts(list(names.values()), figures, words)


def _split(word: str) -> list[str]:
    """ "Redis-backed" is two words, "python-socketio" is one."""
    whole = _LIBRARY.fullmatch(word) or word.lower() in _SPELLINGS
    return [word] if whole else word.split("-")


def _is_title_case(claim: str) -> bool:
    """Then a capital letter says nothing about a word. A few technologies do not make a title."""
    words = [word for word in re.findall(r"[A-Za-z]{4,}", claim)[1:] if not _is_known(word)]
    return len(words) >= 4 and sum(word[0].isupper() for word in words) > len(words) / 2


def _is_known(word: str) -> bool:
    lower = word.lower()
    return lower in _KNOWN_NAMES or lower in _SPELLINGS or bool(_LIBRARY.fullmatch(word))


def _is_name(word: str, *, starts_sentence: bool) -> bool:
    lower = word.lower()
    if lower in _LANGUAGES or lower in _COMMON_NAMES or len(word) < 2:
        return False
    if _is_known(word):
        return True
    if any(letter.isupper() for letter in word[1:]):  # LangGraph, JWT
        return True
    return word[0].isupper() and not starts_sentence and lower not in _STOPWORDS


def _name(word: str) -> Name:
    """Matches the word in prose and in identifiers: WebSocket, web_socket, useWebSocket."""
    lower = word.lower()
    if lower in _SPELLINGS:
        return Name(word, re.compile(_SPELLINGS[lower], re.IGNORECASE), "")
    base = re.sub(r"^(?:python|node)-", "", word)
    base = base[:-3] if lower.endswith(".js") and lower[:-3] in _KNOWN_NAMES else base
    base = base[:-1] if len(base) > 3 and base.endswith("s") else base
    pieces = re.findall(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+", base)
    joined = r"[\W_]?".join(pieces)
    pattern = rf"(?:(?<![A-Za-z])|(?<=[a-z])(?=[A-Z]))(?i:{joined}s?)(?![a-z])"
    return Name(word, re.compile(pattern), pieces[0].lower())


def searchable(chunks: Iterable[CodeChunk]) -> list[Searchable]:
    texts = ((chunk, f"{chunk.path}\n{_without_texts(chunk)}") for chunk in chunks)
    return [Searchable(chunk, text, text.lower()) for chunk, text in texts]


def missing_names(names: Iterable[str], repo: Sequence[Searchable]) -> list[str]:
    """The technologies in a list that no chunk uses. Languages and the like are left out."""
    missing = []
    for name in names:
        words = re.findall(r"[A-Za-z][A-Za-z0-9]*[+#]*", name.lower())
        if all(word in _LANGUAGES or word in _COMMON_NAMES for word in words):
            continue
        if not any(_uses(item, _name(name)) for item in repo):
            missing.append(name)
    return missing


def _uses(item: Searchable, name: Name) -> bool:
    return name.hint in item.lower and bool(name.pattern.search(item.text))


def match_claim(
    claim: str, kind: str, nearest: Sequence[UUID], repo: Sequence[Searchable]
) -> Match:
    """Compare a claim with all the chunks of a repository.

    `nearest` are the ids of those closest in meaning. Only they are searched for ordinary words,
    but whether the repository uses a technology must not depend on what a search returns.
    """
    parts = parts_of(claim, kind)
    sources = _sources(parts, kind, nearest, repo)
    chosen = _choose(parts, sources)
    found = {name for source in sources for name in source.names}
    words = {word for source in chosen for word in source.words}
    missing_figures = [f for f in parts.figures if not _shows_figure(f, parts, sources)]
    status = _status(parts, found, words, missing_figures)
    note = _note(status, parts, found, missing_figures)
    if status == "unverified":
        return Match(status, note)
    # Functions first, then the lines between them, which are mostly imports
    chosen.sort(key=lambda source: source.chunk.node_id is None)
    return Match(status, note, [source.chunk for source in chosen])


def _sources(
    parts: Parts, kind: str, nearest: Sequence[UUID], repo: Sequence[Searchable]
) -> list[_Source]:
    """The nearest chunks, and every other one that uses a technology of the claim."""
    rank = {chunk_id: position for position, chunk_id in enumerate(nearest)}
    sources = []
    for item in sorted(repo, key=lambda item: rank.get(item.chunk.id, len(rank))):
        chunk = item.chunk
        names = frozenset(name.text for name in parts.names if _uses(item, name))
        if not names and chunk.id not in rank:
            continue
        # A manifest shows which technologies are used, but its description only repeats claims
        counts = kind == "tech" or _CODE.search(chunk.path)
        words = parts.words & terms(item.text) if counts else set()
        sources.append(_Source(chunk, names, frozenset(words)))
    return sources


_QUOTED = re.compile(r"\"[^\"\n]*\"|'[^'\n]*'|`[^`]*`")
_TAG_TEXT = re.compile(r">[^<>{}=;()]*<")
_PROSE_LINE = re.compile(r"[\w\s,.'\u2019&!?:-]*")
_IMPORT = re.compile(r"\s*(?:import\b|export .* from\b|from\b)|.*\brequire\(")


def _without_texts(chunk: CodeChunk) -> str:
    """A page that says "Kubernetes", or a sample user who knows it, does not use it."""
    content: str = chunk.content
    if role_of(chunk.path) == "logic" or not _CODE.search(chunk.path):
        return content
    kept = []
    for line in content.split("\n"):
        if _IMPORT.match(line):
            kept.append(line)
        elif not _PROSE_LINE.fullmatch(line):
            kept.append(_TAG_TEXT.sub("><", _QUOTED.sub("''", line)))
    return "\n".join(kept)


def _choose(parts: Parts, sources: Sequence[_Source]) -> list[_Source]:
    """The few chunks that together show most of the claim, each adding something to the rest."""
    chosen: list[_Source] = []
    names: set[str] = set()
    words: set[str] = set()
    enough = min(2, NAME_WEIGHT * len(parts.names) + len(parts.words))

    def gain(source: _Source) -> int:
        return NAME_WEIGHT * len(source.names - names) + len(source.words - words)

    # Code first: a manifest names everything at once, and there is little to ask about it
    for group in (
        [source for source in sources if _is_code(source.chunk)],
        [source for source in sources if not _is_code(source.chunk)],
    ):
        while group and len(chosen) < MAX_EVIDENCE:
            best = max(group, key=lambda s: (gain(s), role_of(s.chunk.path) == "logic"))
            if gain(best) < max(enough, 1):
                break
            chosen.append(best)
            names |= best.names
            words |= best.words
    return chosen


def _is_code(chunk: CodeChunk) -> bool:
    return bool(_CODE.search(chunk.path)) and role_of(chunk.path) != "support"


def _shows_figure(figure: Figure, parts: Parts, sources: Sequence[_Source]) -> bool:
    """Code can show that a system exists, not how well it did, and any number occurs somewhere.

    So the figure has to appear in a chunk that shows half of the claim by itself.
    """
    whole = NAME_WEIGHT * len(parts.names) + len(parts.words)
    return any(
        figure.number in numbers(source.chunk.content)
        and NAME_WEIGHT * len(source.names) + len(source.words) >= max(whole / 2, 1)
        for source in sources
    )


def _status(
    parts: Parts, found: set[str], words: set[str], missing_figures: Sequence[Figure]
) -> Status:
    share = len(words) / len(parts.words) if parts.words else 1.0
    if not parts.names:
        if words and share >= WORDS_ALONE:
            return "partial" if missing_figures else "supported"
        some = share >= WORDS_ALONE_PARTIAL and len(words) >= MIN_WORDS_PARTIAL
        return "partial" if some else "unverified"
    if not found:
        return "unverified"
    complete = len(found) == len(parts.names) and not missing_figures
    return "supported" if complete and share >= WORDS_BESIDE_NAMES else "partial"


def _note(status: Status, parts: Parts, found: set[str], missing_figures: Sequence[Figure]) -> str:
    present = [name.text for name in parts.names if name.text in found]
    absent = [name.text for name in parts.names if name.text not in found]
    if status == "unverified":
        if absent:
            return f"Nothing in the code shows {_listed(absent, 'or')}."
        return "Nothing in the code clearly matches this claim."
    if present:
        note = f"Found {_listed(present, 'and')} in the code."
    elif status == "supported":
        return "The code contains what this claim describes."
    else:
        note = "The code contains part of what this claim describes."
    if status == "supported":
        return note
    if missing_figures:
        figures = _listed([figure.text for figure in missing_figures], "and")
        absent.append(f"the {figures} figure{'s' if len(missing_figures) > 1 else ''}")
    if absent:
        return f"{note} Nothing shows {_listed(absent, 'or')}."
    return f"{note} The rest of the claim is not clear from it." if present else note


def _listed(items: Sequence[str], joint: str) -> str:
    shown = list(items[:MAX_LISTED])
    if len(items) > MAX_LISTED:
        shown[-1] = "more" if joint == "and" else "others"
    return f"{', '.join(shown[:-1])} {joint} {shown[-1]}" if len(shown) > 1 else shown[0]


async def match_claims(
    session: AsyncSession, embeddings: EmbeddingProvider, project_id: UUID, repo_id: UUID
) -> None:
    """Look in an analysed repo for the code behind each of the project's claims."""
    claims = (await session.scalars(select(Claim).where(Claim.project_id == project_id))).all()
    if not claims:
        return
    queries = await embeddings.embed([claim.text for claim in claims], "query")
    chunks = (
        await session.scalars(
            select(CodeChunk)
            .where(CodeChunk.repo_id == repo_id)
            .options(defer(CodeChunk.embedding))
            .order_by(CodeChunk.path, CodeChunk.start_line)
        )
    ).all()
    repo = searchable(chunks)
    for claim, query in zip(claims, queries, strict=True):
        hits = await search_chunks(session, [repo_id], query, limit=NEAREST)
        match = match_claim(claim.text, claim.kind, [hit.chunk.id for hit in hits], repo)
        claim.status = match.status
        claim.note = match.note
        claim.evidence_chunk_ids = [chunk.id for chunk in match.evidence]
        claim.evidence = [
            {"path": chunk.path, "start_line": chunk.start_line, "end_line": chunk.end_line}
            for chunk in match.evidence
        ]
