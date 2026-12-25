"""Pydantic v2 domain and structured-output schemas for rubric feedback drafting."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel, Field

DraftStatus = Literal[
    "PENDING_DRAFT",
    "VERIFIED",
    "PENDING_TEACHER_APPROVAL",
    "APPROVED_BY_TEACHER",
    "REJECTED_BY_TEACHER",
    "DRAFT_PUSHED",
]


class RubricLevel(BaseModel):
    """Single performance level descriptor within a rubric criterion."""

    points: float = Field(ge=0.0)
    label: str
    description: str


class RubricCriterion(BaseModel):
    """Single analytic criterion in a rubric."""

    criterion_id: str
    title: str
    description: str
    max_points: float = Field(gt=0.0)
    levels: list[RubricLevel] = Field(min_length=1)


class Rubric(BaseModel):
    """Analytic grading rubric attached to a short-answer prompt."""

    rubric_id: str
    title: str
    grade_band: str
    subject: str
    prompt: str
    evaluate_writing_mechanics: bool = False
    criteria: list[RubricCriterion] = Field(min_length=1)

    @property
    def max_total_points(self) -> float:
        """Sum of max_points across all criteria."""
        return float(sum(c.max_points for c in self.criteria))


class StudentSubmission(BaseModel):
    """One short-answer student submission (synthetic or imported)."""

    submission_id: str
    rubric_id: str
    student_label: str
    answer_text: str
    source: str = "synthetic"
    reference_scores: dict[str, float] | None = None
    reference_total: float | None = None
    reference_notes: str | None = None


class CriterionFeedback(BaseModel):
    """Structured per-criterion feedback emitted by the Grader agent."""

    criterion_id: str
    score: float = Field(ge=0.0)
    max_points: float = Field(ge=0.0)
    evidence_quote: str
    comment: str
    confidence: float = Field(ge=0.0, le=1.0)


class GraderDraft(BaseModel):
    """Structured draft grading output from the Grader agent."""

    submission_id: str
    criteria: list[CriterionFeedback]
    total_score: float = Field(ge=0.0)
    max_total_score: float = Field(ge=0.0)
    overall_confidence: float = Field(ge=0.0, le=1.0)
    flags: list[str] = Field(default_factory=list)


class DeterministicCheckResult(BaseModel):
    """Result of Layer 1 deterministic verification (cost: $0, latency: <1 ms)."""

    submission_id: str
    passed: bool
    issues: list[str] = Field(default_factory=list)
    quote_match_rate: float = Field(ge=0.0, le=1.0)
    injection_signals: list[str] = Field(default_factory=list)
    needs_reviewer: bool
    escalation_reasons: list[str] = Field(default_factory=list)


class ReviewVerdict(BaseModel):
    """Structured quality audit emitted by the second-opinion Reviewer agent."""

    approved_for_teacher: bool
    rubric_grounded: bool
    specific_and_actionable: bool
    grade_level_tone: bool
    score_evidence_consistent: bool
    fairness_ok: bool
    issues: list[str] = Field(default_factory=list)
    revision_instructions: str = ""


class AuditLogEntry(BaseModel):
    """Edit-distance telemetry captured whenever a teacher approves/edits/rejects a draft."""

    submission_id: str
    decision: Literal["approve", "reject"]
    ai_total_score: float
    teacher_final_score: float
    score_delta: float
    comment_edit_distance: int = Field(ge=0)
    reviewer_flagged: bool
    revised: bool
    timestamp_utc: str = Field(default_factory=lambda: datetime.now(UTC).isoformat())


class StagedDraftRecord(BaseModel):
    """Complete draft lifecycle record stored in ADK session state."""

    submission_id: str
    rubric_id: str
    student_label: str
    answer_text: str
    draft: GraderDraft
    deterministic_check: DeterministicCheckResult | None = None
    review_verdict: ReviewVerdict | None = None
    revised: bool = False
    status: DraftStatus = "PENDING_TEACHER_APPROVAL"
    teacher_final_score: float | None = None
    teacher_comment_override: str | None = None
    grade_field_written: str | None = None


class MisconceptionItem(BaseModel):
    """Aggregated class-level misconception for next-day re-teaching."""

    criterion_id: str
    summary: str
    affected_count: int = Field(ge=0)
    teaching_move: str


class ClassDigest(BaseModel):
    """Structured class-wide misconception & re-teach summary (no raw PII)."""

    rubric_id: str
    submissions_analyzed: int = Field(ge=0)
    top_misconceptions: list[MisconceptionItem]
    students_needing_review: list[str]
    five_minute_reteach_plan: str
