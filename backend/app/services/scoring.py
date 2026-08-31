"""Rubric scoring. Every score must point at words the candidate said and at code that exists."""

import logging
import re
import textwrap
from collections.abc import Collection, Mapping, Sequence
from itertools import zip_longest
from typing import Any, get_args
from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import CodeChunk, Interview, LLMCall, Project, Report, Resume, Score, Turn
from app.llm.prompting import load_prompt, untrusted
from app.llm.provider import CallContext, LLMError, LLMProvider
from app.llm.schemas import AnswerFinding, Dimension, DimensionScore, RubricResult
from app.runtime import Runtime
from app.services.injection import Finding, scan, to_signal

LOW_STT_CONFIDENCE = 0.7
MAX_FINDINGS = 3  # of each kind: strengths, improvements and questions to ask next
DIMENSIONS: tuple[str, ...] = get_args(Dimension)
AREAS = {
    "code_understanding": "how the code works",
    "design_reasoning": "design decisions",
    "tradeoffs_and_limitations": "trade-offs and limitations",
    "debugging_and_testing": "debugging and testing",
    "claim_substantiation": "the resume claims",
}
# What the engine did with a candidate's turn that was not an answer (`action_taken`)
CLARIFY, SKIP = "clarify", "skip"
NOT_ANSWERS = (CLARIFY, SKIP)
logger = logging.getLogger(__name__)
# Models retype punctuation: a quote with a different kind of hyphen is still the same words
_LOOKALIKES = str.maketrans(
    dict.fromkeys("\u2010\u2011\u2012\u2013\u2014\u2212", "-")
    | dict.fromkeys("\u2018\u2019", "'")
    | dict.fromkeys("\u201c\u201d", '"')
)
_CODE_REF = re.compile(r"(?P<path>.+):(?P<start>\d+)-(?P<end>\d+)")
NO_EVIDENCE_HEADLINE = "No question was answered."
NO_EVIDENCE_SUMMARY = (
    "The interview ended before any question was answered, so there is nothing to assess."
)
ONLY_SKIPPED_SUMMARY = (
    "Every question was skipped or left without an answer, so there is nothing to assess."
)
# A score taken over from the interview was not weighed against the other answers
JUDGED_CONFIDENCE = 0.5
MAX_JUDGED_QUOTE = 300
JUDGED_NOTE = "This score comes from how each answer was judged during the interview."
NO_SCORE = "no score, although a question asked for this dimension was answered"
# The rubric prompt asks the model to say whether the transcript tried to steer it
INSTRUCTIONS_SEEN_BY_MODEL = {
    "kind": "instructions_seen_by_model",
    "title": "The scoring model saw text aimed at it",
    "explanation": (
        "While grading, the AI reported text in the transcript that tried to direct it. It is told "
        "to treat such text as data, and every score still had to quote the answers and cite real "
        "code. Read the transcript to judge it yourself."
    ),
}


async def score_interview(runtime: Runtime, interview_id: UUID) -> None:
    """Write the report for a finished interview. Running it again replaces the AI's part."""
    async with runtime.session_factory() as session:
        interview = await session.get_one(Interview, interview_id)
        turns = (
            await session.scalars(
                select(Turn).where(Turn.interview_id == interview_id).order_by(Turn.idx)
            )
        ).all()
        answer_ids = {str(turn.id) for turn in answers(turns)}
        if answer_ids:
            result, problems = await grade(session, runtime.llm, interview, turns)
        else:
            result, problems = _nothing_to_grade(turns), {}

        await session.execute(
            delete(Score).where(Score.interview_id == interview_id, Score.source == "ai")
        )
        scores = _one_per_dimension(result.scores)
        for item in scores:
            unverified = item.dimension in problems
            session.add(
                Score(
                    interview_id=interview_id,
                    dimension=item.dimension,
                    score=item.score,
                    confidence=0.0 if unverified else item.confidence,
                    quote=item.quote,
                    turn_id=UUID(item.turn_id) if item.turn_id in answer_ids else None,
                    code_ref=item.code_ref.translate(_LOOKALIKES) or None,
                    rationale=item.rationale,
                    flagged=unverified,
                )
            )

        report = await session.scalar(select(Report).where(Report.interview_id == interview_id))
        if report is None:
            report = Report(interview_id=interview_id)
            session.add(report)
        report.recommendation = result.recommendation
        report.headline = result.headline.strip() or None
        report.summary = result.summary
        report.strengths = _findings(result.strengths, answer_ids)
        report.improvements = _findings(result.improvements, answer_ids)
        report.next_questions = [q for q in result.next_questions if q.strip()][:MAX_FINDINGS]
        report.not_assessed = reasons_not_assessed(
            {item.dimension: item.reason for item in result.not_assessed},
            {item.dimension for item in scores},
            turns,
        )
        report.signals = await _signals(session, runtime, interview, turns)
        if result.injection_detected:
            report.signals = [*report.signals, INSTRUCTIONS_SEEN_BY_MODEL]
        report.models, report.prompt_versions = await _provenance(session, interview_id)
        interview.status, interview.error = "done", None
        await session.commit()


def action_taken(turn: Turn | None) -> str | None:
    """What the engine did after a candidate's turn. None before it was judged."""
    return (turn.followup_json or {}).get("action_taken") if turn else None


def answers(turns: Sequence[Turn]) -> list[Turn]:
    """The candidate's turns that answer a question, instead of skipping it or asking about it."""
    return [t for t in turns if t.role == "candidate" and action_taken(t) not in NOT_ANSWERS]


def exchanges(turns: Sequence[Turn]) -> list[tuple[Turn, Turn | None]]:
    """Each question with the candidate's turn after it. The last question may have none."""
    return [
        (turn, after if after and after.role == "candidate" else None)
        for turn, after in zip_longest(turns, turns[1:])
        if turn.role == "interviewer"
    ]


def reasons_not_assessed(
    given: Mapping[str, str], scored: Collection[str], turns: Sequence[Turn]
) -> list[dict[str, Any]]:
    """Why each dimension without a score has none: the given reason, or one from the turns."""
    return [
        {
            "dimension": name,
            "reason": given.get(name, "").strip() or _why_not_assessed(name, turns),
        }
        for name in DIMENSIONS
        if name not in scored
    ]


def _why_not_assessed(dimension: str, turns: Sequence[Turn]) -> str:
    area = AREAS[dimension]
    replies = [reply for question, reply in exchanges(turns) if question.focus == dimension]
    if answers([reply for reply in replies if reply]):
        return f"The answers about {area} did not give enough evidence for a score."
    if any(action_taken(reply) == SKIP for reply in replies):
        return f"The question about {area} was skipped."
    if replies:
        return f"A question about {area} was asked but not answered."
    if answers(turns) and not any(turn.focus for turn in turns):
        # An older interview: its questions did not record what they were for
        return f"None of the answers gave evidence about {area}."
    return f"No question about {area} was reached."


def _nothing_to_grade(turns: Sequence[Turn]) -> RubricResult:
    responded = any(turn.role == "candidate" for turn in turns)
    return RubricResult(
        scores=[],
        recommendation="insufficient_evidence",
        headline=NO_EVIDENCE_HEADLINE,
        summary=ONLY_SKIPPED_SUMMARY if responded else NO_EVIDENCE_SUMMARY,
        injection_detected=False,
    )


def _findings(found: Sequence[AnswerFinding], answer_ids: Collection[str]) -> list[dict[str, Any]]:
    """An id that is not an answer's is dropped: the text can stand without a link."""
    return [
        {"text": item.text, "turn_id": item.turn_id if item.turn_id in answer_ids else None}
        for item in found
        if item.text.strip()
    ][:MAX_FINDINGS]


async def grade(
    session: AsyncSession, llm: LLMProvider, interview: Interview, turns: Sequence[Turn]
) -> tuple[RubricResult, dict[str, list[str]]]:
    """Returns the result and, per dimension, what is wrong with its evidence."""
    prompt = load_prompt("rubric_score")
    transcript = _render(turns)
    request = transcript
    kept: dict[str, DimensionScore] = {}
    problems: dict[str, list[str]] = {}
    repo_ids = await _repo_ids(session, interview)
    for attempt in range(2):
        try:
            reply = await llm.generate_json(
                prompt_id=prompt.id,
                system=prompt.system,
                user=request,
                schema=RubricResult,
                model_tier="strong",
                temperature=0,
                context=CallContext(interview_id=interview.id),
            )
        except LLMError:
            if attempt == 0:
                raise
            logger.warning("the second scoring attempt failed, so the first one is kept")
            break
        # Only the scores that will be kept: a discarded duplicate must not flag them
        scores = _one_per_dimension(reply.data.scores)
        found = await evidence_problems(session, repo_ids, turns, scores)
        for item in scores:
            # The second attempt may lose what the first one had right
            if item.dimension in kept and item.dimension in found:
                continue
            kept[item.dimension] = item
            problems.pop(item.dimension, None)
            if item.dimension in found:
                problems[item.dimension] = found[item.dimension]
        complaints = problems | {name: [NO_SCORE] for name in _left_out(turns, kept)}
        if complaints:
            logger.warning("scoring problems, attempt %d: %s", attempt + 1, complaints)
        if not complaints or attempt == 1:
            break
        listed = "\n".join(f"- {name}: {'; '.join(what)}" for name, what in complaints.items())
        request = (
            f"{transcript}\n\nYour previous scores had evidence that could not be verified, or "
            f"left out a dimension:\n{untrusted('problems', listed)}\n"
            "Return the whole result again, with exact quotes and code references, and with a "
            "score for every dimension that an answered question was asked for."
        )
    for name in _left_out(turns, kept):
        judged = _score_from_judgements(name, turns)
        if judged:
            kept[name] = judged
    return reply.data.model_copy(update={"scores": list(kept.values())}), problems


def _score_from_judgements(dimension: str, turns: Sequence[Turn]) -> DimensionScore | None:
    """A score from how the answers were judged during the interview, on the same scale.

    For a dimension the model leaves out although it was asked about, which it mostly does when the
    answers failed at it. Leaving it out would raise the average of the others.
    """
    judged = [
        (question, reply, int(depth))
        for question, reply in exchanges(turns)
        if question.focus == dimension and question.citations and reply and answers([reply])
        if (depth := (reply.followup_json or {}).get("depth"))
    ]
    if not judged:
        return None
    score = int(sum(depth for *_, depth in judged) / len(judged) + 0.5)
    question, reply, _ = min(judged, key=lambda item: abs(item[2] - score))
    cited = question.citations[0]
    comment = str((reply.followup_json or {}).get("reason") or "").strip()
    return DimensionScore.model_validate(
        {
            "dimension": dimension,
            "score": score,
            "confidence": JUDGED_CONFIDENCE,
            "quote": textwrap.shorten(reply.text, MAX_JUDGED_QUOTE, placeholder=""),
            "turn_id": str(reply.id),
            "code_ref": f"{cited['path']}:{cited['start_line']}-{cited['end_line']}",
            "rationale": f"{comment} {JUDGED_NOTE}".strip(),
        }
    )


def _left_out(turns: Sequence[Turn], scored: Collection[str]) -> list[str]:
    """Dimensions without a score although a question asked for them was answered."""
    asked = {question.focus for question, reply in exchanges(turns) if reply and answers([reply])}
    return [name for name in DIMENSIONS if name in asked and name not in scored]


async def evidence_problems(
    session: AsyncSession,
    repo_ids: Sequence[UUID],
    turns: Sequence[Turn],
    scores: Sequence[DimensionScore],
) -> dict[str, list[str]]:
    said = {str(turn.id): turn.text for turn in answers(turns)}
    problems: dict[str, list[str]] = {}
    for item in scores:
        found = []
        if item.turn_id not in said:
            found.append("turn_id is not one of the candidate's answers")
        elif not is_verbatim(item.quote, said[item.turn_id]):
            found.append("the quote does not appear word for word in that turn")
        if not await _code_exists(session, repo_ids, item.code_ref):
            found.append(f"code_ref {item.code_ref!r} does not match any analysed code")
        if found:
            problems.setdefault(item.dimension, []).extend(found)
    return problems


def is_verbatim(quote: str, text: str) -> bool:
    """Exact match, except for runs of whitespace and look-alike punctuation."""

    def normalise(value: str) -> str:
        return " ".join(value.translate(_LOOKALIKES).split())

    return bool(normalise(quote)) and normalise(quote) in normalise(text)


async def _code_exists(session: AsyncSession, repo_ids: Sequence[UUID], ref: str) -> bool:
    match = _CODE_REF.fullmatch(ref.translate(_LOOKALIKES).strip())
    if match is None:
        return False
    start, end = int(match["start"]), int(match["end"])
    found = await session.scalar(
        select(CodeChunk.id)
        .where(
            CodeChunk.repo_id.in_(repo_ids),
            CodeChunk.path == match["path"],
            CodeChunk.start_line <= start,
            CodeChunk.end_line >= end,
        )
        .limit(1)
    )
    return start <= end and found is not None


def _one_per_dimension(scores: Sequence[DimensionScore]) -> list[DimensionScore]:
    """If a dimension comes back twice, the lower-confidence duplicate is dropped."""
    best: dict[str, DimensionScore] = {}
    for item in scores:
        kept = best.get(item.dimension)
        if kept is None or item.confidence > kept.confidence:
            best[item.dimension] = item
    return list(best.values())


def _render(turns: Sequence[Turn]) -> str:
    """The transcript to grade. Questions are wrapped too: they name files, and the candidate
    chose those names.

    An exchange in which the candidate asked what the question meant is left out. The question
    after it asks the same thing in simpler words.
    """
    parts = []
    for question, reply in exchanges(turns):
        action = action_taken(reply)
        if action == CLARIFY:
            continue
        parts.append(untrusted("question", _render_question(question)))
        if reply is None:
            parts.append("The interview ended before this question was answered.")
        elif action == SKIP:
            parts.append("The candidate skipped this question.")
        else:
            parts.append(untrusted("answer", reply.text, turn_id=reply.id))
    return "\n\n".join(parts)


def _render_question(turn: Turn) -> str:
    cited = ", ".join(f"{c['path']}:{c['start_line']}-{c['end_line']}" for c in turn.citations)
    purpose = f"asked for {turn.focus}, " if turn.focus else ""
    points = "\n".join(f"- {point}" for point in turn.expected_points)
    return (
        f"Question ({turn.difficulty}, {purpose}about {cited}): {turn.text}\n"
        f"Expected points:\n{points}"
    )


async def _repo_ids(session: AsyncSession, interview: Interview) -> list[UUID]:
    projects = await session.scalars(select(Project).where(Project.id.in_(interview.project_ids)))
    return [project.repo.id for project in projects if project.repo]


async def _signals(
    session: AsyncSession, runtime: Runtime, interview: Interview, turns: Sequence[Turn]
) -> list[dict[str, Any]]:
    """Gathered after grading, and never shown to the grading prompt."""
    projects = (
        await session.scalars(select(Project).where(Project.id.in_(interview.project_ids)))
    ).all()
    signals = [signal for project in projects if project.repo for signal in project.repo.signals]

    resume_ids = {project.resume_id for project in projects if project.resume_id}
    resumes = await session.scalars(select(Resume).where(Resume.id.in_(resume_ids)))
    findings = [
        finding
        for resume in resumes
        for finding in scan(runtime.cipher.decrypt(resume.text_encrypted))
    ]
    findings += [
        Finding(f"answer {number}")
        for number, turn in enumerate((t for t in turns if t.role == "candidate"), start=1)
        if scan(turn.text)
    ]
    planted = to_signal(findings)
    if planted:
        signals.append(vars(planted))

    unclear = [
        turn
        for turn in turns
        if turn.stt_confidence is not None and turn.stt_confidence < LOW_STT_CONFIDENCE
    ]
    if unclear:
        signals.append(
            {
                "kind": "low_stt_confidence",
                "title": "Some speech was hard to transcribe",
                "explanation": (
                    f"{len(unclear)} spoken answer(s) were transcribed with low confidence. "
                    "Odd wording there may come from the transcription, not the candidate."
                ),
            }
        )
    return signals


async def _provenance(
    session: AsyncSession, interview_id: UUID
) -> tuple[dict[str, str], dict[str, int]]:
    """Which model and prompt version produced this interview, per prompt."""
    rows = await session.execute(
        select(LLMCall.prompt_id, LLMCall.model, LLMCall.prompt_version)
        .where(LLMCall.interview_id == interview_id, LLMCall.ok)
        .order_by(LLMCall.created_at)
    )
    models: dict[str, str] = {}
    versions: dict[str, int] = {}
    for prompt_id, model, version in rows:
        models[prompt_id], versions[prompt_id] = model, version
    return models, versions
