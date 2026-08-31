"""Reading and reviewing reports. Only a person can set a decision."""

from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from statistics import fmean
from typing import NamedTuple
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import load_only

from app.api.schemas import HumanScoreOut, QuestionReviewOut, ReportOut, ScoreOut, SignalOut
from app.db.models import EvalLabel, Interview, Report, Score, Turn, User
from app.services.scoring import (
    CLARIFY,
    DIMENSIONS,
    NOT_ANSWERS,
    SKIP,
    action_taken,
    answers,
    exchanges,
    reasons_not_assessed,
)


class Results(NamedTuple):
    """What the lists of interviews show of a result."""

    questions_answered: int = 0
    areas_assessed: int = 0
    overall: float | None = None


async def results_of(
    session: AsyncSession, interview_ids: Sequence[UUID], *, for_reviewer: bool
) -> dict[UUID, Results]:
    """Two queries, however many interviews there are."""
    answered = await session.execute(
        select(Turn.interview_id, func.count())
        .where(
            Turn.interview_id.in_(interview_ids),
            Turn.role == "candidate",
            func.coalesce(Turn.followup_json["action_taken"].astext, "").not_in(NOT_ANSWERS),
        )
        .group_by(Turn.interview_id)
    )
    counts = {interview_id: count for interview_id, count in answered}

    query = (
        select(Score)
        .where(Score.interview_id.in_(interview_ids))
        .options(
            load_only(
                Score.interview_id, Score.dimension, Score.source, Score.score, Score.updated_at
            )
        )
    )
    if not for_reviewer:
        query = query.where(Score.source == "ai")
    rows: defaultdict[UUID, list[Score]] = defaultdict(list)
    for row in await session.scalars(query):
        rows[row.interview_id].append(row)
    scores = {id_: _counting_scores(rows[id_], for_reviewer=for_reviewer) for id_ in interview_ids}
    return {
        id_: Results(counts.get(id_, 0), len(scores[id_]), _overall(scores[id_]))
        for id_ in interview_ids
    }


def duration_s(interview: Interview) -> int | None:
    """None until it has ended. A tab left open does not count: the time limit is the most."""
    if interview.started_at is None or interview.ended_at is None:
        return None
    elapsed = (interview.ended_at - interview.started_at).total_seconds()
    return min(round(elapsed), interview.time_limit_s)


def _latest_human(rows: Iterable[Score]) -> dict[str, Score]:
    human = [row for row in rows if row.source == "human"]
    return {row.dimension: row for row in sorted(human, key=lambda row: row.updated_at)}


def _counting_scores(rows: Sequence[Score], *, for_reviewer: bool) -> dict[str, int]:
    """One score per dimension. For a reviewer, a person's score replaces the AI's."""
    scores = {row.dimension: row.score for row in rows if row.source == "ai"}
    if for_reviewer:
        human = _latest_human(rows)
        scores = {name: human[name].score if name in human else scores[name] for name in scores}
    return scores


def _overall(scores: Mapping[str, int]) -> float | None:
    return round(fmean(scores.values()), 1) if scores else None


def question_reviews(turns: Sequence[Turn]) -> list[QuestionReviewOut]:
    """Every question with its answer and how that was judged, all stored during the interview."""
    reviews: list[QuestionReviewOut] = []
    number, action_before = 0, None
    for question, reply in exchanges(turns):
        followup = action_before in ("followup", CLARIFY)
        if not followup:
            number += 1
        reviews.append(_review(question, reply, number, followup=followup))
        action_before = action_taken(reply)
    return reviews


def _review(
    question: Turn, reply: Turn | None, number: int, *, followup: bool
) -> QuestionReviewOut:
    judged = (reply.followup_json if reply else None) or {}
    outcome = _outcome(reply)
    # Points say nothing about a doubt: the same question comes next
    points = {} if outcome == "clarified" else judged
    return QuestionReviewOut.model_validate(
        {
            "turn_id": question.id,
            "number": number,
            "followup": followup,
            "topic": question.topic,
            "difficulty": question.difficulty,
            "focus": question.focus,
            "remark": question.remark,
            "question": question.text,
            "citations": question.citations,
            "answer_turn_id": reply.id if reply else None,
            "answer": reply.text if reply else None,
            "spoken": reply.spoken if reply else False,
            "stt_confidence": reply.stt_confidence if reply else None,
            "outcome": outcome,
            "level": judged.get("depth") if outcome == "answered" else None,
            "covered_points": points.get("covered_points") or [],
            "missing_points": points.get("missing_points") or [],
            "comment": judged.get("reason") or None,
        }
    )


def _outcome(reply: Turn | None) -> str:
    if reply is None:
        return "unanswered"
    return {CLARIFY: "clarified", SKIP: "skipped"}.get(action_taken(reply) or "", "answered")


async def build_report(
    session: AsyncSession, report: Report, interview: Interview, *, for_reviewer: bool
) -> ReportOut:
    """What this reader may see. Candidates get the AI's assessment, not the review of it."""
    rows = (await session.scalars(select(Score).where(Score.interview_id == interview.id))).all()
    people = [interview.candidate_id, report.decided_by, *(row.grader_id for row in rows)]
    emails = {
        user.id: user.email
        for user in await session.scalars(select(User).where(User.id.in_(filter(None, people))))
    }
    latest_human = _latest_human(rows)
    turns = (
        await session.scalars(
            select(Turn).where(Turn.interview_id == interview.id).order_by(Turn.idx)
        )
    ).all()
    questions = question_reviews(turns)
    counting = _counting_scores(rows, for_reviewer=for_reviewer)

    scores = []
    for row in sorted(rows, key=lambda row: DIMENSIONS.index(row.dimension)):
        if row.source != "ai":
            continue
        human = latest_human.get(row.dimension) if for_reviewer else None
        out = ScoreOut.model_validate(
            {**{f: getattr(row, f) for f in ScoreOut.model_fields if f != "human"}, "human": None}
        )
        if human and human.grader_id:
            out.human = HumanScoreOut(
                score=human.score,
                rationale=human.rationale,
                grader_email=emails.get(human.grader_id, ""),
            )
        scores.append(out)

    # A practice run has no reviewer, so its candidate sees everything
    full = for_reviewer or interview.mode == "practice"
    return ReportOut.model_validate(
        {
            "id": report.id,
            "interview_id": interview.id,
            "mode": interview.mode,
            "candidate_email": emails.get(interview.candidate_id) if for_reviewer else None,
            "project_names": interview.project_names,
            "started_at": interview.started_at,
            "duration_s": duration_s(interview) or 0,
            "time_limit_s": interview.time_limit_s,
            "questions_asked": sum(item.outcome != "clarified" for item in questions),
            "questions_answered": len(answers(turns)),
            "overall": _overall(counting),
            "headline": report.headline,
            "summary": report.summary,
            "strengths": report.strengths,
            "improvements": report.improvements,
            "scores": scores,
            # Reports written before reasons were stored get one from the turns
            "not_assessed": reasons_not_assessed(
                {item["dimension"]: item["reason"] for item in report.not_assessed},
                counting,
                turns,
            ),
            "questions": questions,
            "next_questions": report.next_questions if full else None,
            "recommendation": report.recommendation if full else None,
            "signals": [SignalOut.model_validate(s) for s in report.signals] if full else None,
            "decision": report.decision if for_reviewer else None,
            "decided_by": emails.get(report.decided_by)
            if for_reviewer and report.decided_by
            else None,
            "can_review": for_reviewer and interview.mode == "interview",
            "stt_used": any(turn.spoken for turn in turns),
            "models": report.models if full else None,
            "prompt_versions": report.prompt_versions if full else None,
        }
    )


async def override_score(
    session: AsyncSession, ai_score: Score, reviewer_id: UUID, score: int, rationale: str
) -> None:
    """Add or update this reviewer's grade beside the AI's, and keep it as an eval label."""
    human = await session.scalar(
        select(Score).where(
            Score.interview_id == ai_score.interview_id,
            Score.dimension == ai_score.dimension,
            Score.grader_id == reviewer_id,
        )
    )
    if human is None:
        human = Score(
            interview_id=ai_score.interview_id,
            dimension=ai_score.dimension,
            confidence=1.0,
            source="human",
            grader_id=reviewer_id,
        )
        session.add(human)
    human.score, human.rationale = score, rationale

    label = await session.scalar(
        select(EvalLabel).where(
            EvalLabel.item_type == "score",
            EvalLabel.item_id == ai_score.id,
            EvalLabel.grader_id == reviewer_id,
        )
    )
    if label is None:
        label = EvalLabel(item_type="score", item_id=ai_score.id, grader_id=reviewer_id)
        session.add(label)
    label.labels = {
        "dimension": ai_score.dimension,
        "ai_score": ai_score.score,
        "human_score": score,
    }
    await session.commit()
