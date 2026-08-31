"""Structured outputs. Models are shown these as JSON Schema; Pydantic validates the reply."""

from typing import Any, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator


class ParsedClaim(BaseModel):
    text: str
    kind: Literal["metric", "feature", "tech"]


class ParsedProject(BaseModel):
    name: str
    description: str
    stack: list[str]
    repo_urls: list[str]
    claims: list[ParsedClaim]


class ParsedLink(BaseModel):
    url: str
    kind: Literal["github", "portfolio", "linkedin", "other"]


class ResumeParse(BaseModel):
    projects: list[ParsedProject]
    skills: list[str]
    links: list[ParsedLink]
    injection_detected: bool


class NotableDecision(BaseModel):
    text: str
    path: str
    start_line: int
    end_line: int


class RepoSummary(BaseModel):
    summary: str
    key_responsibilities: list[str]
    notable_decisions: list[NotableDecision]
    complexity: Literal["low", "medium", "high"]
    injection_detected: bool


Difficulty = Literal["L1", "L2", "L3", "L4"]


class Citation(BaseModel):
    path: str
    start_line: int
    end_line: int


class GeneratedQuestion(BaseModel):
    question: str = Field(min_length=1)
    citations: list[Citation]
    difficulty: Difficulty
    intent: str
    expected_points: list[str]


# Not every model is held to the schema, and some leave out a field. That must not fail a step, so
# whatever it can do without has a default, which the models are not told about.
def _ask_for_every_field(schema: dict[str, Any]) -> None:
    schema["required"] = list(schema["properties"])
    for field in schema["properties"].values():
        field.pop("default", None)


class FollowupDecision(BaseModel):
    model_config = ConfigDict(json_schema_extra=_ask_for_every_field)

    depth: int = Field(ge=1, le=4)
    specificity: Literal["vague", "partial", "specific"]
    claim_supported: Literal["yes", "no", "unclear", "na"]
    covered_points: list[str]
    missing_points: list[str]
    next_action: Literal["followup", "harder", "next_topic", "clarify", "skip"]
    # For clarify: the same question in simpler words, or null if it can stay as it is
    followup_question: str | None
    reason: str
    # What the interviewer says before the next question, such as the answer to a doubt. Last, so
    # that a model has listed the missing points by the time it has to keep them to itself.
    reply: str = ""

    @model_validator(mode="after")
    def says_what_comes_next(self) -> Self:
        question, reply = (self.followup_question or "").strip(), self.reply.strip()
        if self.next_action == "followup" and not question:
            raise ValueError("followup_question is required when next_action is followup")
        if self.next_action == "clarify" and not question and not reply:
            raise ValueError("reply is required when next_action is clarify")
        return self


class DoubtReply(BaseModel):
    reply: str = Field(min_length=1)


Dimension = Literal[
    "code_understanding",
    "design_reasoning",
    "tradeoffs_and_limitations",
    "debugging_and_testing",
    "claim_substantiation",
]


class DimensionScore(BaseModel):
    dimension: Dimension
    score: int = Field(ge=1, le=4)
    confidence: float = Field(ge=0, le=1)
    quote: str
    turn_id: str
    code_ref: str
    rationale: str


class AnswerFinding(BaseModel):
    model_config = ConfigDict(json_schema_extra=_ask_for_every_field)

    text: str
    turn_id: str | None = None


class UnassessedDimension(BaseModel):
    dimension: Dimension
    reason: str


class RubricResult(BaseModel):
    model_config = ConfigDict(json_schema_extra=_ask_for_every_field)

    scores: list[DimensionScore]
    not_assessed: list[UnassessedDimension] = []
    strengths: list[AnswerFinding] = []
    improvements: list[AnswerFinding] = []
    next_questions: list[str] = []
    recommendation: Literal["strong", "mixed", "weak", "insufficient_evidence"]
    headline: str = ""
    summary: str
    injection_detected: bool
