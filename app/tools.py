"""Draft-only ADK tools (physically no assignedGrade or return_submission tools exist)."""

from __future__ import annotations

import json
from typing import Any

from google.adk.tools.tool_context import ToolContext
from pydantic import ValidationError

from app.class_digest import aggregate_class_results
from app.config import BENCHMARKS_DIR, load_settings
from app.guardrails import approve_staged_draft_out_of_band
from app.schemas import (
    DeterministicCheckResult,
    GraderDraft,
    ReviewVerdict,
    Rubric,
    StagedDraftRecord,
    StudentSubmission,
)
from app.verifier import verify_draft

_SYNTHETIC_BENCHMARK_PATH = BENCHMARKS_DIR / "synthetic_rubrics.json"


def _load_synthetic_bundle() -> dict[str, Any]:
    with _SYNTHETIC_BENCHMARK_PATH.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def _format_evidence_first_card(record: StagedDraftRecord) -> str:
    """Format an anti-automation-bias review card: Answer -> Evidence -> Comment -> Score."""
    lines = [
        f"REVIEW CARD — {record.student_label} ({record.submission_id})",
        f"Status: {record.status}",
        "",
        "1. Student Answer:",
        f"   {record.answer_text or '(blank)'}",
        "",
        "2. Evidence & Draft Feedback (review evidence BEFORE score):",
    ]
    for item in record.draft.criteria:
        quote_display = f'"{item.evidence_quote}"' if item.evidence_quote else "(no quote)"
        lines.extend(
            [
                f"   - [{item.criterion_id}] Quote: {quote_display}",
                f"     Comment: {item.comment}",
                f"     Suggested Criterion Score: {item.score:g}/{item.max_points:g} "
                f"(confidence {item.confidence:.2f})",
            ]
        )
    lines.extend(
        [
            "",
            f"3. Suggested Total Draft Score: "
            f"{record.draft.total_score:g}/{record.draft.max_total_score:g} "
            f"(overall confidence {record.draft.overall_confidence:.2f})",
        ]
    )
    if record.draft.flags:
        lines.append(f"   Flags: {', '.join(record.draft.flags)}")
    if record.deterministic_check and record.deterministic_check.injection_signals:
        lines.append(
            "   SECURITY ALERT (prompt-injection signal detected): "
            f"{', '.join(record.deterministic_check.injection_signals)}"
        )
    if record.review_verdict:
        verdict_label = "PASS" if record.review_verdict.approved_for_teacher else "NEEDS_ATTENTION"
        lines.append(f"   Reviewer Verdict: {verdict_label} (revised={record.revised})")
        if record.review_verdict.issues:
            lines.append(f"   Reviewer Issues: {'; '.join(record.review_verdict.issues)}")
    lines.extend(
        [
            "",
            f"Action Required: Reply 'approve {record.submission_id}' to approve as a DRAFT "
            "grade, request edits, or reply 'reject'. No grade is written or returned "
            "without your explicit approval.",
        ]
    )
    return "\n".join(lines)


def load_sample_rubric_and_submissions(
    rubric_id: str,
    tool_context: ToolContext,
) -> dict[str, Any]:
    """Load an open-licensed synthetic rubric and its student submissions into session state.

    Args:
        rubric_id: Specific rubric_id to load, or "list" to return available rubric IDs.
        tool_context: Injected ADK runtime context holding session state.

    Returns:
        Dictionary listing available rubrics or containing the loaded rubric and submissions.
    """
    bundle = _load_synthetic_bundle()
    rubrics_raw: list[dict[str, Any]] = bundle["rubrics"]
    submissions_raw: list[dict[str, Any]] = bundle["submissions"]

    if rubric_id.strip().lower() == "list":
        return {
            "status": "ok",
            "available_rubrics": [
                {
                    "rubric_id": r["rubric_id"],
                    "title": r["title"],
                    "grade_band": r["grade_band"],
                    "subject": r["subject"],
                }
                for r in rubrics_raw
            ],
        }

    matched_rubric = next((r for r in rubrics_raw if r["rubric_id"] == rubric_id), None)
    if matched_rubric is None:
        return {
            "status": "error",
            "error_message": f"Rubric '{rubric_id}' not found. Pass 'list' to see valid IDs.",
        }

    rubric = Rubric.model_validate(matched_rubric)
    submissions = [
        StudentSubmission.model_validate(s) for s in submissions_raw if s["rubric_id"] == rubric_id
    ]

    tool_context.state["active_rubric"] = rubric.model_dump(mode="json")
    tool_context.state["submissions"] = {
        sub.submission_id: sub.model_dump(mode="json") for sub in submissions
    }

    return {
        "status": "ok",
        "rubric": rubric.model_dump(mode="json"),
        "submissions": [
            {
                "submission_id": sub.submission_id,
                "student_label": sub.student_label,
                "wrapped_answer": f"<student_answer>\n{sub.answer_text}\n</student_answer>",
            }
            for sub in submissions
        ],
    }


def run_deterministic_verification(
    submission_id: str,
    draft_json: str,
    tool_context: ToolContext,
    answer_text: str | None = None,
    student_label: str | None = None,
) -> dict[str, Any]:
    """Run zero-cost deterministic checks on a GraderDraft JSON payload.

    Verifies criterion coverage, score bounds, exact totals, verbatim evidence quotes,
    and prompt-injection signals, and computes whether to escalate to the Reviewer agent.

    Args:
        submission_id: ID of the loaded or ad-hoc submission being evaluated.
        draft_json: JSON string matching the GraderDraft schema.
        tool_context: Injected ADK runtime context holding session state.
        answer_text: Optional raw student text for ad-hoc pasted answers not in loaded
            sample submissions; registers the submission in session state automatically.
        student_label: Optional display label for an ad-hoc pasted submission.

    Returns:
        DeterministicCheckResult serialized as a dictionary.
    """
    rubric_raw = tool_context.state.get("active_rubric")
    submissions_map = tool_context.state.get("submissions") or {}
    if not rubric_raw:
        return {
            "status": "error",
            "error_message": (
                "No active rubric is loaded in state. "
                "Call load_sample_rubric_and_submissions first."
            ),
        }

    rubric = Rubric.model_validate(rubric_raw)
    if submission_id in submissions_map:
        submission = StudentSubmission.model_validate(submissions_map[submission_id])
    elif answer_text is not None:
        submission = StudentSubmission(
            submission_id=submission_id,
            rubric_id=rubric.rubric_id,
            student_label=(student_label or f"Ad-hoc ({submission_id})").strip(),
            answer_text=answer_text,
            source="adhoc",
        )
        updated_subs = dict(submissions_map)
        updated_subs[submission_id] = submission.model_dump(mode="json")
        tool_context.state["submissions"] = updated_subs
    else:
        return {
            "status": "error",
            "error_message": (
                f"Submission '{submission_id}' is not in the loaded sample submissions "
                f"({sorted(submissions_map)}). For an ad-hoc pasted student answer, pass "
                "the raw student text in the answer_text parameter of "
                "run_deterministic_verification."
            ),
        }

    try:
        draft = GraderDraft.model_validate_json(draft_json)
    except ValidationError as exc:
        return {
            "status": "error",
            "error_message": f"Invalid GraderDraft JSON: {exc}",
        }

    settings = load_settings()

    result = verify_draft(
        rubric=rubric,
        submission=submission,
        draft=draft,
        confidence_threshold=settings.selective_confidence_threshold,
        reviewer_mode=settings.reviewer_mode,
    )

    checks_map: dict[str, dict[str, Any]] = dict(
        tool_context.state.get("deterministic_checks") or {}
    )
    checks_map[submission_id] = result.model_dump(mode="json")
    tool_context.state["deterministic_checks"] = checks_map

    return {"status": "ok", **result.model_dump(mode="json")}


def stage_draft_for_teacher_approval(
    submission_id: str,
    draft_json: str,
    review_verdict_json: str,
    revised: bool,
    tool_context: ToolContext,
    answer_text: str | None = None,
    student_label: str | None = None,
) -> dict[str, Any]:
    """Stage a verified draft for human review and emit an evidence-first review card.

    This tool NEVER writes grades to Classroom and always sets status to
    PENDING_TEACHER_APPROVAL.

    Args:
        submission_id: ID of the loaded or ad-hoc submission.
        draft_json: JSON string matching GraderDraft.
        review_verdict_json: JSON string matching ReviewVerdict, or empty string if skipped.
        revised: True if the grader performed a single revision pass.
        tool_context: Injected ADK runtime context holding session state.
        answer_text: Optional raw student text for ad-hoc pasted answers not yet in state.
        student_label: Optional display label for an ad-hoc pasted submission.

    Returns:
        Confirmation dict containing the formatted evidence-first review card.
    """
    rubric_raw = tool_context.state.get("active_rubric")
    submissions_map = tool_context.state.get("submissions") or {}
    if not rubric_raw:
        return {
            "status": "error",
            "error_message": "No active rubric is loaded in state.",
        }

    rubric = Rubric.model_validate(rubric_raw)
    if submission_id in submissions_map:
        submission = StudentSubmission.model_validate(submissions_map[submission_id])
    elif answer_text is not None:
        submission = StudentSubmission(
            submission_id=submission_id,
            rubric_id=rubric.rubric_id,
            student_label=(student_label or f"Ad-hoc ({submission_id})").strip(),
            answer_text=answer_text,
            source="adhoc",
        )
        updated_subs = dict(submissions_map)
        updated_subs[submission_id] = submission.model_dump(mode="json")
        tool_context.state["submissions"] = updated_subs
    else:
        return {
            "status": "error",
            "error_message": (
                f"Submission '{submission_id}' is not in the loaded sample submissions "
                f"({sorted(submissions_map)}). For an ad-hoc pasted student answer, pass "
                "the raw student text in the answer_text parameter of "
                "run_deterministic_verification."
            ),
        }

    try:
        draft = GraderDraft.model_validate_json(draft_json)
    except ValidationError as exc:
        return {"status": "error", "error_message": f"Invalid GraderDraft JSON: {exc}"}

    verdict: ReviewVerdict | None = None
    if review_verdict_json.strip():
        try:
            verdict = ReviewVerdict.model_validate_json(review_verdict_json)
        except ValidationError as exc:
            return {"status": "error", "error_message": f"Invalid ReviewVerdict JSON: {exc}"}

    checks_map = tool_context.state.get("deterministic_checks") or {}
    check_raw = checks_map.get(submission_id)
    det_check = DeterministicCheckResult.model_validate(check_raw) if check_raw else None

    record = StagedDraftRecord(
        submission_id=submission_id,
        rubric_id=submission.rubric_id,
        student_label=submission.student_label,
        answer_text=submission.answer_text,
        draft=draft,
        deterministic_check=det_check,
        review_verdict=verdict,
        revised=revised,
        status="PENDING_TEACHER_APPROVAL",
    )

    staged_map: dict[str, dict[str, Any]] = dict(tool_context.state.get("staged_drafts") or {})
    staged_map[submission_id] = record.model_dump(mode="json")
    tool_context.state["staged_drafts"] = staged_map

    return {
        "status": "PENDING_TEACHER_APPROVAL",
        "submission_id": submission_id,
        "requires_teacher_approval": True,
        "review_card": _format_evidence_first_card(record),
    }


def record_teacher_decision(
    submission_id: str,
    decision: str,
    tool_context: ToolContext,
    edited_score: float | None = None,
    edited_comment: str | None = None,
) -> dict[str, Any]:
    """Record an explicit teacher approve/reject decision and log edit-distance telemetry.

    Args:
        submission_id: ID of the staged submission.
        decision: Either "approve" or "reject".
        tool_context: Injected ADK runtime context holding session state.
        edited_score: Optional teacher override for total score.
        edited_comment: Optional teacher override for the combined draft comment.

    Returns:
        Updated status and audit telemetry summary.
    """
    normalized = decision.strip().lower()
    if normalized not in {"approve", "reject"}:
        return {
            "status": "error",
            "error_message": f"Invalid decision='{decision}'. Must be 'approve' or 'reject'.",
        }
    return approve_staged_draft_out_of_band(
        state=tool_context.state,
        submission_id=submission_id,
        decision=normalized,  # type: ignore[arg-type]
        edited_score=edited_score,
        edited_comment=edited_comment,
    )


def push_approved_draft_grade(
    submission_id: str,
    tool_context: ToolContext,
    grade_type: str = "draftGrade",
) -> dict[str, Any]:
    """Record a draft-only grade push for a teacher-approved submission.

    NEVER writes assignedGrade and NEVER returns student work.

    Args:
        submission_id: ID of a submission already marked APPROVED_BY_TEACHER.
        tool_context: Injected ADK runtime context holding session state.
        grade_type: Must remain "draftGrade".

    Returns:
        Draft push confirmation explicitly noting work was not returned.
    """
    if grade_type != "draftGrade":
        return {
            "status": "blocked",
            "error_message": "Only draftGrade writes are allowed.",
        }

    staged_map: dict[str, dict[str, Any]] = dict(tool_context.state.get("staged_drafts") or {})
    if submission_id not in staged_map:
        return {
            "status": "error",
            "error_message": f"Submission '{submission_id}' is not staged.",
        }

    record = StagedDraftRecord.model_validate(staged_map[submission_id])
    final_score = (
        record.teacher_final_score
        if record.teacher_final_score is not None
        else record.draft.total_score
    )
    record.status = "DRAFT_PUSHED"
    record.grade_field_written = "draftGrade"
    staged_map[submission_id] = record.model_dump(mode="json")
    tool_context.state["staged_drafts"] = staged_map

    pushed: dict[str, dict[str, Any]] = dict(tool_context.state.get("pushed_draft_grades") or {})
    pushed[submission_id] = {
        "submission_id": submission_id,
        "grade_field": "draftGrade",
        "draft_grade": final_score,
        "max_points": record.draft.max_total_score,
        "returned_to_student": False,
        "assigned_grade_written": False,
    }
    tool_context.state["pushed_draft_grades"] = pushed

    return {
        "status": "DRAFT_PUSHED",
        "submission_id": submission_id,
        "grade_field": "draftGrade",
        "draft_grade": final_score,
        "returned_to_student": False,
        "assigned_grade_written": False,
        "note": "Draft grade staged only. Return work and finalize grades manually in Classroom.",
    }


def build_class_reteach_digest(tool_context: ToolContext) -> dict[str, Any]:
    """Aggregate anonymized class-level rubric statistics for the Re-teach Digest agent.

    Args:
        tool_context: Injected ADK runtime context holding session state.

    Returns:
        Anonymized class summary payload ready for class_digest_agent.
    """
    rubric_raw = tool_context.state.get("active_rubric")
    staged_map: dict[str, dict[str, Any]] = tool_context.state.get("staged_drafts") or {}
    if not rubric_raw:
        return {
            "status": "error",
            "error_message": "No active rubric loaded. Call load_sample_rubric_and_submissions.",
        }

    rubric = Rubric.model_validate(rubric_raw)
    records = [StagedDraftRecord.model_validate(raw) for raw in staged_map.values()]
    return {"status": "ok", **aggregate_class_results(rubric=rubric, staged_records=records)}
