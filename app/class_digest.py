"""Class-level aggregation for the Re-teach Digest and teacher edit-distance telemetry."""

from __future__ import annotations

from typing import Any

from app.schemas import Rubric, StagedDraftRecord


def compute_edit_distance(original: str, edited: str) -> int:
    """Compute word-level Levenshtein edit distance between original and edited comments."""
    src = original.split()
    dst = edited.split()
    if not src:
        return len(dst)
    if not dst:
        return len(src)

    prev = list(range(len(dst) + 1))
    for i, sw in enumerate(src, start=1):
        curr = [i] + [0] * len(dst)
        for j, dw in enumerate(dst, start=1):
            cost = 0 if sw == dw else 1
            curr[j] = min(
                prev[j] + 1,  # deletion
                curr[j - 1] + 1,  # insertion
                prev[j - 1] + cost,  # substitution
            )
        prev = curr
    return prev[-1]


def aggregate_class_results(
    rubric: Rubric,
    staged_records: list[StagedDraftRecord],
    proficiency_ratio: float = 0.70,
) -> dict[str, Any]:
    """Aggregate anonymized class-level rubric performance and review flags."""
    if not staged_records:
        return {
            "rubric_id": rubric.rubric_id,
            "rubric_title": rubric.title,
            "submissions_analyzed": 0,
            "class_average_score": 0.0,
            "max_total_score": rubric.max_total_points,
            "criterion_stats": [],
            "students_needing_review": [],
            "anonymized_feedback_patterns": [],
        }

    total_scores = [
        r.teacher_final_score if r.teacher_final_score is not None else r.draft.total_score
        for r in staged_records
    ]
    class_avg = round(sum(total_scores) / len(total_scores), 2)

    criterion_stats: list[dict[str, Any]] = []
    for crit in rubric.criteria:
        scores: list[float] = []
        below_proficiency = 0
        for rec in staged_records:
            matched = next(
                (item for item in rec.draft.criteria if item.criterion_id == crit.criterion_id),
                None,
            )
            if matched is None:
                continue
            scores.append(matched.score)
            if matched.score < crit.max_points * proficiency_ratio:
                below_proficiency += 1
        avg_score = round(sum(scores) / len(scores), 2) if scores else 0.0
        pct_below = round((below_proficiency / len(scores)) * 100.0, 1) if scores else 0.0
        criterion_stats.append(
            {
                "criterion_id": crit.criterion_id,
                "title": crit.title,
                "max_points": crit.max_points,
                "average_score": avg_score,
                "count_below_proficiency": below_proficiency,
                "pct_below_proficiency": pct_below,
            }
        )

    students_needing_review: list[str] = []
    anonymized_feedback_patterns: list[dict[str, Any]] = []

    for rec in staged_records:
        effective_score = (
            rec.teacher_final_score
            if rec.teacher_final_score is not None
            else rec.draft.total_score
        )
        reasons: list[str] = []
        if effective_score < rubric.max_total_points * proficiency_ratio:
            reasons.append("below_proficiency")
        if rec.deterministic_check and rec.deterministic_check.injection_signals:
            reasons.append("prompt_injection_signal")
        if rec.deterministic_check and not rec.deterministic_check.passed:
            reasons.append("verification_issue")
        if rec.review_verdict and not rec.review_verdict.approved_for_teacher:
            reasons.append("reviewer_flagged")
        if rec.draft.overall_confidence < 0.80:
            reasons.append("low_confidence")
        if reasons:
            students_needing_review.append(f"{rec.student_label} ({', '.join(reasons)})")

        anonymized_feedback_patterns.append(
            {
                "total_score": effective_score,
                "flags": rec.draft.flags,
                "criteria_gaps": [
                    {
                        "criterion_id": c.criterion_id,
                        "score": c.score,
                        "comment": c.comment,
                    }
                    for c in rec.draft.criteria
                    if c.score < c.max_points * proficiency_ratio
                ],
            }
        )

    return {
        "rubric_id": rubric.rubric_id,
        "rubric_title": rubric.title,
        "submissions_analyzed": len(staged_records),
        "class_average_score": class_avg,
        "max_total_score": rubric.max_total_points,
        "criterion_stats": criterion_stats,
        "students_needing_review": students_needing_review,
        "anonymized_feedback_patterns": anonymized_feedback_patterns,
    }
