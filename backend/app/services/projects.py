from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Project, Repo, RepoJob, User
from app.services.jobs import JobQueue
from app.services.repo_analyzer.clone import parse_github_url
from app.services.repo_analyzer.summaries import delete_cached_summaries

MAX_PROJECTS_PER_ACCOUNT = 30
# Longer than the worker's own job timeout (45 minutes): if nothing has been heard of an analysis
# for this long, the worker died or the queue was lost, and it must not block the account for ever
STALE_AFTER = timedelta(minutes=50)
UNDER_WAY = ("queued", "running")


class DuplicateRepoError(Exception):
    pass


class RepoBusyError(Exception):
    pass


class AccountBusyError(Exception):
    """Another project of the same account is being analysed."""


async def lock_account(session: AsyncSession, user_id: UUID) -> None:
    """Requests that lock the same account wait here until this transaction ends.

    So whatever is counted next is still true when it commits. Do not call a slow service before
    that: every request that waits keeps a database connection.
    """
    # key_share: rows that merely refer to the user, such as a new session, can still be added
    await session.execute(select(User.id).where(User.id == user_id).with_for_update(key_share=True))


async def room_for_projects(session: AsyncSession, user_id: UUID) -> int:
    """How many projects may still be added. Locks the account until the transaction ends."""
    await lock_account(session, user_id)
    owned = await session.scalar(
        select(func.count()).select_from(Project).where(Project.user_id == user_id)
    )
    return max(0, MAX_PROJECTS_PER_ACCOUNT - (owned or 0))


class ProjectService:
    def __init__(self, session: AsyncSession, queue: JobQueue) -> None:
        self._session = session
        self._queue = queue

    async def link_repo(self, project: Project, url: str) -> Repo:
        """Raises InvalidRepoUrlError, DuplicateRepoError or RepoBusyError."""
        canonical = parse_github_url(url).url
        if project.repo and project.repo.url == canonical:
            return project.repo
        if project.repo and project.repo.id in await self._being_analysed(project.user_id):
            raise RepoBusyError
        taken = await self._session.scalar(
            select(Repo.id)
            .join(Project)
            .where(Project.user_id == project.user_id, Repo.url == canonical)
        )
        if taken:
            raise DuplicateRepoError
        if project.repo:
            project.repo = None  # drops the old analysis with it
            await self._session.flush()
            await delete_cached_summaries(self._session, project.user_id)
        project.repo = Repo(url=canonical)
        for claim in project.claims:
            claim.status, claim.evidence, claim.evidence_chunk_ids = "unverified", [], []
        await self._session.commit()
        await self._session.refresh(project.repo)
        return project.repo

    async def start_analysis(self, repo: Repo, user_id: UUID) -> None:
        """Queue an analysis, unless it is already under way. Raises AccountBusyError.

        An account gets one at a time: they take minutes, and everybody shares two worker slots.
        """
        # Lock both rows, so that neither another request nor the worker changes them meanwhile.
        # The account comes last, as when all data is deleted: two orders could end in a deadlock.
        await self._session.refresh(repo, with_for_update={"key_share": True})
        await lock_account(self._session, user_id)
        under_way = await self._being_analysed(user_id)
        if under_way:
            await self._session.commit()
            if repo.id not in under_way:
                raise AccountBusyError
            return
        job = RepoJob(repo_id=repo.id, arq_job_id=uuid4().hex)
        self._session.add(job)
        repo.status, repo.stage, repo.error = "queued", None, None
        await self._session.commit()
        try:
            await self._queue.analyze_repo(repo.id, job.arq_job_id)
        except Exception:
            repo.status, repo.error = "failed", "The analysis could not be queued. Try again."
            job.status = "failed"
            await self._session.commit()
            raise

    async def _being_analysed(self, user_id: UUID) -> set[UUID]:
        """The account's repos with an analysis that is waiting or running."""
        rows = await self._session.scalars(
            select(Repo.id)
            .join(Project)
            .join(RepoJob, RepoJob.repo_id == Repo.id)
            .where(
                Project.user_id == user_id,
                Repo.status.in_(UNDER_WAY),
                RepoJob.status.in_(UNDER_WAY),
                RepoJob.updated_at > datetime.now(UTC) - STALE_AFTER,
            )
        )
        return set(rows)
