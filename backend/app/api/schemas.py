"""Request and response bodies. The frontend's types are generated from these."""

from datetime import datetime
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

Dimension = Literal[
    "code_understanding",
    "design_reasoning",
    "tradeoffs_and_limitations",
    "debugging_and_testing",
    "claim_substantiation",
]


class ORMModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class ConfigOut(BaseModel):
    demo_mode: bool  # true when the fake LLM is answering
    voice_enabled: bool
    data_sent_to: list[str]  # the outside services that process what candidates provide


class CodeRef(ORMModel):
    path: str
    start_line: int
    end_line: int


class SignalOut(ORMModel):
    """A soft observation with its explanation. Signals never affect scores."""

    kind: str
    title: str
    explanation: str


# --- resumes, projects, repos


class ClaimOut(ORMModel):
    id: UUID
    text: str
    kind: Literal["metric", "feature", "tech"]
    # partial: the code shows some of what the claim says
    status: Literal["supported", "partial", "unverified"]
    note: str | None  # what was and was not found, in a sentence
    evidence: list[CodeRef] = []


class RepoOut(ORMModel):
    id: UUID
    project_id: UUID
    url: str
    commit_sha: str | None
    status: Literal["pending", "queued", "running", "done", "failed"]
    stage: str | None  # what a running analysis is doing, e.g. "Parsing code"
    error: str | None
    stats: dict[str, int | float | str]
    summary: str | None
    signals: list[SignalOut]


class ProjectOut(ORMModel):
    id: UUID
    name: str
    description: str
    stack: list[str]
    confirmed: bool
    claims: list[ClaimOut]
    repo: RepoOut | None


class ProjectCreateIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=2000)
    repo_url: str | None = Field(default=None, max_length=300)


class ProjectUpdateIn(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    stack: list[Annotated[str, Field(min_length=1, max_length=60)]] | None = Field(
        default=None, max_length=30
    )
    confirmed: bool | None = None


class RepoLinkIn(BaseModel):
    url: str = Field(max_length=300)


class ResumeOut(ORMModel):
    id: UUID
    filename: str
    status: Literal["uploaded", "parsing", "parsed", "failed"]
    error: str | None
    skills: list[str]
    created_at: datetime


# --- interviews and reports


class InterviewCreateIn(BaseModel):
    project_ids: list[UUID] = Field(min_length=1, max_length=5)
    mode: Literal["interview", "practice"] = "interview"
    time_limit_s: int = Field(default=1800, ge=300, le=3600)


class TurnOut(ORMModel):
    id: UUID
    idx: int
    role: Literal["interviewer", "candidate"]
    text: str
    remark: str | None  # what the interviewer said before this question
    topic: str | None
    difficulty: Literal["L1", "L2", "L3", "L4"] | None
    focus: Dimension | None  # the rubric dimension the question is for
    citations: list[CodeRef]
    spoken: bool  # transcribed from speech, then checked and sent by the candidate
    stt_confidence: float | None


class InterviewOut(ORMModel):
    id: UUID
    mode: Literal["interview", "practice"]
    status: Literal["created", "active", "scoring", "done", "failed"]
    error: str | None
    time_limit_s: int
    time_left_s: int
    project_names: list[str]
    topics_covered: int
    topics_total: int
    questions_answered: int
    overall: float | None  # mean AI score from 1 to 4, once there is a report with scores
    areas_assessed: int  # how many of the rubric's five dimensions have a score
    started_at: datetime | None
    ended_at: datetime | None
    created_at: datetime


class InterviewDetailOut(InterviewOut):
    turns: list[TurnOut]


class HumanScoreOut(ORMModel):
    score: int
    rationale: str
    grader_email: str


class ScoreOut(ORMModel):
    id: UUID
    dimension: Dimension
    score: int
    confidence: float
    quote: str
    turn_id: UUID | None
    code_ref: str | None  # "path:start-end"
    rationale: str
    flagged: bool  # the quote or code reference could not be verified
    human: HumanScoreOut | None  # reviewers only


class FindingOut(ORMModel):
    """One strength or one thing to improve, tied to the answer that showed it."""

    text: str
    turn_id: UUID | None


class NotAssessedOut(ORMModel):
    dimension: Dimension
    reason: str


class QuestionReviewOut(BaseModel):
    """One question of a finished interview, its answer, and what the answer covered."""

    turn_id: UUID  # the question's
    number: int  # from 1. A follow-up has the number of the question it follows
    followup: bool
    topic: str
    difficulty: Literal["L1", "L2", "L3", "L4"]
    focus: Dimension | None
    remark: str | None  # what the interviewer said before it, such as the answer to a doubt
    question: str
    citations: list[CodeRef]
    answer_turn_id: UUID | None
    answer: str | None
    spoken: bool
    stt_confidence: float | None
    # skipped: moved on without answering. clarified: asked something about the question
    outcome: Literal["answered", "skipped", "clarified", "unanswered"]
    level: int | None  # 1 to 4 on the same scale as the scores; null unless answered
    covered_points: list[str]
    missing_points: list[str]
    comment: str | None


class ReportOut(BaseModel):
    """Reviewer-only fields are null for the candidate, except their own practice results.

    `scores` leaves out any dimension the interview did not cover.
    """

    id: UUID
    interview_id: UUID
    mode: Literal["interview", "practice"]
    candidate_email: str | None
    project_names: list[str]
    started_at: datetime | None
    duration_s: int
    time_limit_s: int
    questions_asked: int  # follow-ups included, clarifications not
    questions_answered: int
    # Mean of the scores from 1 to 4. For a reviewer, their own scores replace the AI's
    overall: float | None
    headline: str | None
    summary: str
    strengths: list[FindingOut]
    improvements: list[FindingOut]
    scores: list[ScoreOut]
    not_assessed: list[NotAssessedOut]
    questions: list[QuestionReviewOut]
    next_questions: list[str] | None  # what a person should ask next
    recommendation: Literal["strong", "mixed", "weak", "insufficient_evidence"] | None
    signals: list[SignalOut] | None
    decision: Literal["advance", "hold", "reject"] | None
    decided_by: str | None
    can_review: bool  # false on one's own interview, whatever the role
    stt_used: bool  # some answers were transcribed from speech
    models: dict[str, str] | None
    prompt_versions: dict[str, int] | None


class ScoreOverrideIn(BaseModel):
    score: int = Field(ge=1, le=4)
    rationale: str = Field(min_length=3, max_length=2000)


class DecisionIn(BaseModel):
    decision: Literal["advance", "hold", "reject"]


class ReviewerInterviewOut(BaseModel):
    id: UUID
    candidate_email: str
    mode: Literal["interview", "practice"]
    status: Literal["created", "active", "scoring", "done", "failed"]
    project_names: list[str]
    recommendation: Literal["strong", "mixed", "weak", "insufficient_evidence"] | None
    decision: Literal["advance", "hold", "reject"] | None
    overall: float | None  # reviewers' scores replace the AI's
    areas_assessed: int
    questions_answered: int
    duration_s: int | None  # null until it has ended
    created_at: datetime


# --- voice


class TranscriptOut(BaseModel):
    text: str
    confidence: float | None  # None when the provider does not report one


class SynthesizeIn(BaseModel):
    text: str = Field(min_length=1, max_length=2000)


# --- WebSocket /interviews/{id}/ws


class AuthMessage(BaseModel):
    type: Literal["auth"]
    token: str = Field(max_length=1000)


class AnswerMessage(BaseModel):
    type: Literal["answer"]
    turn_id: UUID  # the question being answered; a late duplicate is ignored
    text: str = Field(max_length=8000)
    stt_confidence: float | None = None
    spoken: bool = False
    out_of_time: bool = False  # the time for the question ran out, so the interview moves on

    @model_validator(mode="after")
    def says_something_unless_out_of_time(self) -> Self:
        if not self.text and not self.out_of_time:
            raise ValueError("text may only be empty when out_of_time is true")
        return self


class EndMessage(BaseModel):
    type: Literal["end"]


class RemarkMessage(BaseModel):
    """What the interviewer says at once, while the next question is still being written."""

    type: Literal["remark"] = "remark"
    text: str


class QuestionMessage(BaseModel):
    type: Literal["question"] = "question"
    turn_id: UUID
    text: str
    citations: list[CodeRef]
    topic: str
    difficulty: Literal["L1", "L2", "L3", "L4"]
    focus: Dimension | None
    followup: bool  # asked about the same lines as the question before it
    remark: str | None  # said before the question; repeats the RemarkMessage if there was one
    time_s: int  # how long this question is meant to take


class StatusMessage(BaseModel):
    type: Literal["status"] = "status"
    time_left_s: int
    topics_covered: int
    topics_total: int


class FeedbackMessage(BaseModel):
    """Practice mode only."""

    type: Literal["feedback"] = "feedback"
    turn_id: UUID
    covered_points: list[str]
    missing_points: list[str]


class EndedMessage(BaseModel):
    type: Literal["ended"] = "ended"
    report_url: str
    remark: str | None  # the closing words; null if the interview had ended before


class ErrorMessage(BaseModel):
    type: Literal["error"] = "error"
    code: str
    message: str
