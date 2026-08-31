import re
from collections.abc import Iterable
from difflib import SequenceMatcher
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crypto import TextCipher
from app.db.models import Claim, Project, Repo, Resume
from app.llm.prompting import load_prompt, untrusted
from app.llm.provider import EmbeddingProvider, LLMProvider
from app.llm.schemas import ParsedProject, ResumeParse
from app.services.projects import room_for_projects
from app.services.repo_analyzer.claims import match_claims
from app.services.repo_analyzer.clone import GitHubRepo, InvalidRepoUrlError, parse_github_url

MAX_PROJECTS = 10
NAME_MATCH_RATIO = 0.75


async def parse_resume(
    session: AsyncSession,
    resume_id: UUID,
    llm: LLMProvider,
    embeddings: EmbeddingProvider,
    cipher: TextCipher,
) -> None:
    """Turn a resume into projects, claims and suggested repos for the candidate to confirm."""
    resume = await session.get_one(Resume, resume_id)
    prompt = load_prompt("resume_parse")
    result = await llm.generate_json(
        prompt_id=prompt.id,
        system=prompt.system,
        user=untrusted("resume", cipher.decrypt(resume.text_encrypted)),
        schema=ResumeParse,
        model_tier="fast",
        temperature=0,
    )
    parsed = result.data
    resume.parsed_json = parsed.model_dump()
    resume.prompt_version = result.prompt_version

    # Uploading a newer resume must not duplicate projects the candidate already has
    owned = (await session.scalars(select(Project).where(Project.user_id == resume.user_id))).all()
    by_name = {project.name.lower(): project for project in owned}
    by_url = {project.repo.url: project for project in owned if project.repo}
    used_urls = set(by_url)
    candidates = _repos(link.url for link in parsed.links)
    new: list[Project] = []

    for item in parsed.projects[:MAX_PROJECTS]:
        name = item.name.strip()[:200]
        if not name:
            continue
        repo = match_repo(item, candidates)
        claims = [Claim(text=claim.text, kind=claim.kind) for claim in item.claims]
        existing = by_name.get(name.lower()) or (by_url.pop(repo.url, None) if repo else None)
        if existing:
            # Added by URL before the resume arrived: it still needs the resume's claims
            if claims and not existing.claims:
                existing.claims = claims
                if existing.repo and existing.repo.status == "done":
                    await session.flush()
                    await match_claims(session, embeddings, existing.id, existing.repo.id)
            continue
        project = Project(
            user_id=resume.user_id,
            resume_id=resume.id,
            name=name,
            description=item.description,
            stack=item.stack,
            claims=claims,
            repo=None,  # set now, so reading it later never has to query
        )
        if repo and repo.url not in used_urls:
            used_urls.add(repo.url)
            project.repo = Repo(url=repo.url)
        by_name[name.lower()] = project
        new.append(project)
    resume.status = "parsed"
    # Only now, because this locks the account, and matching claims above may take a while
    room = await room_for_projects(session, resume.user_id)
    session.add_all(new[:room])
    await session.commit()


def match_repo(project: ParsedProject, candidates: list[GitHubRepo]) -> GitHubRepo | None:
    """The project's own URL if it has one, else the linked repo with the most similar name."""
    own = _repos(project.repo_urls)
    if own:
        return own[0]
    best = max(candidates, key=lambda repo: _similarity(repo.name, project.name), default=None)
    if best and _similarity(best.name, project.name) >= NAME_MATCH_RATIO:
        return best
    return None


def _repos(urls: Iterable[str]) -> list[GitHubRepo]:
    repos = []
    for url in urls:
        try:
            repos.append(parse_github_url(url))
        except InvalidRepoUrlError:
            continue  # profile pages, portfolios, other hosts
    return repos


def _similarity(a: str, b: str) -> float:
    def normalise(text: str) -> str:
        return re.sub(r"[^a-z0-9]", "", text.lower())

    return SequenceMatcher(None, normalise(a), normalise(b)).ratio()
