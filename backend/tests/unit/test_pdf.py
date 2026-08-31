import asyncio
import sys
import zlib
from asyncio.subprocess import Process
from pathlib import Path

import pytest

from app.services.pdf import PdfLimits, UnreadablePdfError, extract_text, read_pdf
from tests.support.pdf import make_pdf


def test_text_and_hidden_link_targets_are_extracted() -> None:
    url = "https://github.com/asha/docchat"
    text = extract_text(make_pdf("Asha Rao", "Built DocChat", link=("Source code", url)))
    assert "Built DocChat" in text
    assert url in text


def test_pdf_without_text_is_refused() -> None:
    with pytest.raises(UnreadablePdfError, match="no text"):
        extract_text(make_pdf())


def test_damaged_pdf_is_refused() -> None:
    with pytest.raises(UnreadablePdfError, match="could not be read"):
        extract_text(b"%PDF-1.7 this is not really a pdf")


# --- In a process of its own ----------------------------------------------------------------------


def pdf_drawing(content: bytes) -> bytes:
    """A one-page PDF with this compressed content. Repetition makes it very small."""
    stream = zlib.compress(content)
    return b"\n".join(
        [
            b"%PDF-1.4",
            b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
            b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
            b"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R",
            b"/Resources << /Font << /F1 5 0 R >> >> >> endobj",
            b"4 0 obj << /Filter /FlateDecode /Length %d >> stream" % len(stream),
            stream,
            b"endstream endobj",
            b"5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
            b"trailer",
            b"<< /Root 1 0 R /Size 6 >>",
            b"startxref",
            b"0",
            b"%%EOF",
        ]
    )


SLOW = pdf_drawing(b"q Q\n" * 5_000_000)  # half a minute of work, but little memory


@pytest.fixture
def started(monkeypatch: pytest.MonkeyPatch) -> list[Process]:
    """The processes that the test starts."""
    processes: list[Process] = []
    start = asyncio.create_subprocess_exec

    async def remember(*args: object, **kwargs: object) -> Process:
        processes.append(await start(*args, **kwargs))  # type: ignore[arg-type]
        return processes[-1]

    monkeypatch.setattr(asyncio, "create_subprocess_exec", remember)
    return processes


async def test_the_process_gives_the_same_text() -> None:
    pdf = make_pdf("Asha Rao, Zürich", link=("Source code", "https://github.com/asha/docchat"))
    assert await read_pdf(pdf) == extract_text(pdf)


@pytest.mark.parametrize(
    ("pdf", "message"),
    [(make_pdf(), "no text"), (b"%PDF-1.7 not really a pdf", "could not be read")],
)
async def test_the_process_says_what_is_wrong(pdf: bytes, message: str) -> None:
    with pytest.raises(UnreadablePdfError, match=message):
        await read_pdf(pdf)


async def test_a_small_file_that_needs_much_memory_is_refused(started: list[Process]) -> None:
    def letters(lines: int) -> bytes:
        return pdf_drawing(
            b"BT /F1 1 Tf 10 700 Td" + b" (aaaaaaaaaaaaaaaaaaaa) Tj" * lines + b" ET"
        )

    assert await read_pdf(letters(5)) == "a" * 100
    assert len(letters(50_000)) < 10_000
    with pytest.raises(UnreadablePdfError, match="could not be read"):
        await read_pdf(letters(50_000), PdfLimits(cpu_s=60))
    assert started[1].returncode != 0


@pytest.mark.parametrize("limits", [PdfLimits(cpu_s=1), PdfLimits(timeout_s=0.5)])
async def test_a_file_that_takes_too_long_is_refused(
    limits: PdfLimits, started: list[Process]
) -> None:
    with pytest.raises(UnreadablePdfError, match="could not be read"):
        await read_pdf(SLOW, limits)
    assert started[0].returncode == -9


async def test_cancelling_kills_the_process(started: list[Process]) -> None:
    reading = asyncio.create_task(read_pdf(SLOW))
    await asyncio.sleep(0.5)
    assert started[0].returncode is None
    reading.cancel()
    with pytest.raises(asyncio.CancelledError):
        await reading
    assert started[0].returncode == -9


async def test_the_process_does_not_get_our_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    python = tmp_path / "python"
    python.write_text("#!/bin/sh\nenv\n")
    python.chmod(0o755)
    monkeypatch.setattr(sys, "executable", str(python))
    monkeypatch.setenv("GEMINI_API_KEY", "do-not-share")
    environment = await read_pdf(b"%PDF-")
    assert "PWD=" in environment
    assert "do-not-share" not in environment
