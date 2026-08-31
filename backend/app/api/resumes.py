import asyncio
from collections.abc import Coroutine, Sequence
from typing import Annotated, Any, cast
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile, status
from sqlalchemy import select

from app.api.deps import CurrentUser, QueueDep, RuntimeDep, SessionDep, limit_by_user
from app.api.schemas import ResumeOut
from app.db.models import Resume
from app.services.pdf import UnreadablePdfError, read_pdf

router = APIRouter(prefix="/resumes", tags=["resumes"])

MAX_BYTES = 5 * 1024 * 1024
MAX_BODY_BYTES = 6 * 1024 * 1024  # leaves room for the form around the file
PDF_START = b"%PDF-"
CLIENT_LEFT = 499  # what nginx logs for this; nobody receives it


async def get_pdf_turn(request: Request) -> asyncio.Lock:
    """One lock for the whole app. Async, so that two first requests cannot both create it."""
    state = request.app.state
    if not hasattr(state, "pdf_turn"):
        state.pdf_turn = asyncio.Lock()
    return cast(asyncio.Lock, state.pdf_turn)


PdfTurnDep = Annotated[asyncio.Lock, Depends(get_pdf_turn)]


@router.post(
    "",
    status_code=status.HTTP_201_CREATED,
    response_model=ResumeOut,
    max_body_size=MAX_BODY_BYTES,
    dependencies=[Depends(limit_by_user("resumes", 10, 3600))],
)
async def upload_resume(
    request: Request,
    file: UploadFile,
    user: CurrentUser,
    session: SessionDep,
    queue: QueueDep,
    runtime: RuntimeDep,
    turn: PdfTurnDep,
) -> Resume:
    if (file.size or 0) > MAX_BYTES:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "The file is larger than 5 MB")
    if await file.read(len(PDF_START)) != PDF_START:
        raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "Upload a PDF file")
    await file.seek(0)
    await session.commit()  # do not keep a connection while waiting for a turn
    try:
        text = await _while_connected(request, _read_in_turn(file, turn))
    except UnreadablePdfError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)) from exc

    resume = Resume(
        user_id=user.id,
        filename=(file.filename or "resume.pdf")[-255:],
        text_encrypted=runtime.cipher.encrypt(text),
    )
    session.add(resume)
    await session.commit()
    await queue.parse_resume(resume.id)
    return resume


async def _read_in_turn(file: UploadFile, turn: asyncio.Lock) -> str:
    """One at a time, because each may take 250 MB. Until then the file waits on disk."""
    async with turn:
        return await read_pdf(await file.read())


async def _while_connected(request: Request, work: Coroutine[Any, Any, str]) -> str:
    """The result of `work`, which is cancelled if the client leaves."""
    working = asyncio.create_task(work)
    leaving = asyncio.create_task(_client_left(request))
    try:
        await asyncio.wait({working, leaving}, return_when=asyncio.FIRST_COMPLETED)
        if not working.done():
            raise HTTPException(CLIENT_LEFT, "The upload was cancelled")
        return working.result()
    finally:
        working.cancel()
        leaving.cancel()
        await asyncio.gather(working, leaving, return_exceptions=True)


async def _client_left(request: Request) -> None:
    while (await request.receive())["type"] != "http.disconnect":
        pass


@router.get("", response_model=list[ResumeOut])
async def list_resumes(user: CurrentUser, session: SessionDep) -> Sequence[Resume]:
    query = select(Resume).where(Resume.user_id == user.id).order_by(Resume.id.desc())
    return (await session.scalars(query)).all()


@router.get("/{resume_id}", response_model=ResumeOut)
async def get_resume(resume_id: UUID, user: CurrentUser, session: SessionDep) -> Resume:
    resume = await session.get(Resume, resume_id)
    if resume is None or resume.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Resume not found")
    return resume
