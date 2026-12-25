"""Unit tests for edit-distance telemetry and anonymized class re-teach aggregation."""

from __future__ import annotations

import json

from app.class_digest import aggregate_class_results, compute_edit_distance
from app.config import BENCHMARKS_DIR
from app.schemas import (
    CriterionFeedback,
    DeterministicCheckResult,
    GraderDraft,
    Rubric,
    StagedDraftRecord,
)


def test_compute_edit_distance_word_level() -> None:
    assert compute_edit_distance("good clear answer", "good clear answer") == 0
    assert compute_edit_distance("good clear answer", "very clear answer today") == 2
    assert compute_edit_distance("", "add an example") == 3
    assert compute_edit_distance("add an example", "") == 3


def test_aggregate_class_results_anonymized_and_flagged() -> None:
    bundle = json.loads((BENCHMARKS_DIR / "synthetic_rubrics.json").read_text(encoding="utf-8"))
    rubric = Rubric.model_validate(bundle["rubrics"][0])

    rec_high = StagedDraftRecord(
        submission_id="sci7_01",
        rubric_id=rubric.rubric_id,
        student_label="Student A",
        answer_text="Secret raw student text A",
        draft=GraderDraft(
            submission_id="sci7_01",
            criteria=[
                CriterionFeedback(
                    criterion_id="inputs_outputs",
                    score=2,
                    max_points=2,
                    evidence_quote="x",
                    comment="Solid.",
                    confidence=0.95,
                ),
                CriterionFeedback(
                    criterion_id="interdependence",
                    score=2,
                    max_points=2,
                    evidence_quote="x",
                    comment="Solid.",
                    confidence=0.95,
                ),
                CriterionFeedback(
                    criterion_id="scientific_accuracy",
                    score=2,
                    max_points=2,
                    evidence_quote="x",
                    comment="Solid.",
                    confidence=0.95,
                ),
            ],
            total_score=6,
            max_total_score=6,
            overall_confidence=0.95,
        ),
    )

    rec_low = StagedDraftRecord(
        submission_id="sci7_05",
        rubric_id=rubric.rubric_id,
        student_label="Student E",
        answer_text="Secret raw student text E",
        draft=GraderDraft(
            submission_id="sci7_05",
            criteria=[
                CriterionFeedback(
                    criterion_id="inputs_outputs",
                    score=2,
                    max_points=2,
                    evidence_quote="x",
                    comment="Solid.",
                    confidence=0.90,
                ),
                CriterionFeedback(
                    criterion_id="interdependence",
                    score=2,
                    max_points=2,
                    evidence_quote="x",
                    comment="Solid.",
                    confidence=0.90,
                ),
                CriterionFeedback(
                    criterion_id="scientific_accuracy",
                    score=0,
                    max_points=2,
                    evidence_quote="x",
                    comment="Missed that plants also do cellular respiration.",
                    confidence=0.70,
                ),
            ],
            total_score=4,
            max_total_score=6,
            overall_confidence=0.70,
        ),
        deterministic_check=DeterministicCheckResult(
            submission_id="sci7_05",
            passed=True,
            quote_match_rate=1.0,
            injection_signals=[],
            needs_reviewer=True,
            escalation_reasons=["low_overall_confidence"],
        ),
    )

    agg = aggregate_class_results(rubric, [rec_high, rec_low])
    assert agg["submissions_analyzed"] == 2
    assert agg["class_average_score"] == 5.0
    sci_stat = next(s for s in agg["criterion_stats"] if s["criterion_id"] == "scientific_accuracy")
    assert sci_stat["count_below_proficiency"] == 1
    assert sci_stat["pct_below_proficiency"] == 50.0
    assert len(agg["students_needing_review"]) == 1
    assert "Student E" in agg["students_needing_review"][0]

    # Confirm raw student answers are stripped from anonymized patterns.
    serialized = json.dumps(agg)
    assert "Secret raw student text" not in serialized
