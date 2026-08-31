"""The text of an uploaded resume.

A PDF of a few kilobytes can unpack to gigabytes. So `read_pdf` leaves each one to a process of its
own, which has little memory and time: `python -m app.services.pdf`.
"""

import asyncio
import io
import logging
import resource
import sys
from dataclasses import dataclass
from pathlib import Path

import pdfplumber

logger = logging.getLogger(__name__)

MAX_PAGES = 15
MAX_CHARS = 60_000

_IMPORT_ROOT = Path(__file__).resolve().parents[2]
_DAMAGED = "This PDF could not be read. It may be damaged."
_REFUSED = 3  # exit code of a process that prints what is wrong with the file


class UnreadablePdfError(Exception):
    """Message is safe to show to the user."""


@dataclass(frozen=True)
class PdfLimits:
    memory_bytes: int = 250 * 1024 * 1024  # address space; an ordinary resume takes 90 MB
    cpu_s: int = 10
    timeout_s: float = 60  # much longer, because a small host may give us a tenth of a CPU


DEFAULT_LIMITS = PdfLimits()


async def read_pdf(data: bytes, limits: PdfLimits = DEFAULT_LIMITS) -> str:
    """`extract_text` in a process of its own, which is killed if this is cancelled."""
    process = await asyncio.create_subprocess_exec(
        *(sys.executable, "-m", "app.services.pdf", str(limits.memory_bytes), str(limits.cpu_s)),
        cwd=_IMPORT_ROOT,
        env={},  # ours holds API keys
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
    )
    output = b""
    try:
        async with asyncio.timeout(limits.timeout_s):
            output, _ = await process.communicate(data)
    except TimeoutError:
        pass  # it is killed below, which its exit code shows
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()
    if process.returncode == 0:
        return output.decode()
    if process.returncode == _REFUSED:
        raise UnreadablePdfError(output.decode())
    logger.warning("reading a PDF failed with exit code %d", process.returncode)
    raise UnreadablePdfError(_DAMAGED)


def extract_text(data: bytes) -> str:
    """Text of a resume, followed by its link targets: PDF links often hide the URL."""
    texts, urls = [], []
    try:
        with pdfplumber.open(io.BytesIO(data)) as pdf:
            for page in pdf.pages[:MAX_PAGES]:
                texts.append(page.extract_text() or "")
                urls += [str(link["uri"]) for link in page.hyperlinks if link["uri"]]
                page.close()  # frees 2 KB for every character on it
    except Exception as exc:  # pdfplumber and pdfminer raise many unrelated types on bad files
        raise UnreadablePdfError(_DAMAGED) from exc
    text = "\n\n".join(texts).strip()
    if not text:
        raise UnreadablePdfError("This PDF has no text. Scanned resumes are not supported.")
    hidden = [url for url in dict.fromkeys(urls) if url not in text]
    if hidden:
        text += "\n\nLink targets:\n" + "\n".join(hidden)
    # Postgres text cannot hold NUL
    return text.replace("\x00", "")[:MAX_CHARS]


def _main(memory_bytes: int, cpu_s: int) -> None:
    """The process that `read_pdf` starts: a PDF on stdin, its text on stdout."""
    resource.setrlimit(resource.RLIMIT_AS, (memory_bytes, memory_bytes))
    # The same soft and hard limit: the kernel kills at the hard one, without a core dump
    resource.setrlimit(resource.RLIMIT_CPU, (cpu_s, cpu_s))
    try:
        output, code = extract_text(sys.stdin.buffer.read()), 0
    except UnreadablePdfError as exc:
        output, code = str(exc), _REFUSED
    sys.stdout.buffer.write(output.encode("utf-8", "replace"))
    sys.exit(code)


if __name__ == "__main__":
    _main(int(sys.argv[1]), int(sys.argv[2]))
