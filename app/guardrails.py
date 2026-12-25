"""Layer 4 code-enforced teacher approval gate and safety invariants."""

from __future__ import annotations

import re
import string
from collections.abc import MutableMapping
from typing import Any, Literal

from google.adk.agents.callback_context import CallbackContext
from google.adk.tools.base_tool import BaseTool
from google.adk.tools.tool_context import ToolContext

from app.class_digest import compute_edit_distance
from app.schemas import AuditLogEntry, StagedDraftRecord

FORBIDDEN_TOOL_NAMES = frozenset(
    {
        "set_assigned_grade",
        "return_submission",
        "finalize_grade",
        "publish_final_grades",
    }
)

APPROVAL_GATED_TOOLS = frozenset(
    {
        "record_teacher_decision",
        "push_approved_draft_grade",
    }
)

_NEGATION_RE = re.compile(
    r"\b(?:no|not|never|don't|dont|do\s+not|reject|rejected|cancel|deny|denied|hold|wait|stop)\b",
    re.I,
)

_EXACT_APPROVALS = frozenset(
    {
        "yes",
        "approve",
        "approved",
        "i approve",
        "yes approve",
        "approve draft",
        "approve and push",
        "approve draft grade",
        "yes approve draft",
        "yes approve and push",
    }
)

_TARGETED_APPROVAL_RE = re.compile(
    r"^(?:yes,?\s+)?(?:i\s+)?approve(?:\s+draft)?\s+([a-z0-9][a-z0-9_-]*)$",
    re.I,
)


def parse_explicit_teacher_approval(message_text: str) -> Literal["approve", "reject", "none"]:
    """Classify a teacher turn message strictly without false-positive substring matching.

    Negation/rejection phrases always take precedence so messages like
    "No. Do not approve this grade." return "reject" rather than "approve".
    """
    cleaned = message_text.strip().strip(string.punctuation + " \t\r\n")
    normalized = re.sub(r"\s+", " ", cleaned).lower()
    if not normalized:
        return "none"

    if _NEGATION_RE.search(normalized):
        return "reject"

    if normalized in _EXACT_APPROVALS:
        return "approve"

    if _TARGETED_APPROVAL_RE.match(normalized):
        return "approve"

    return "none"


def _extract_user_message_text(callback_context: CallbackContext) -> str:
    """Read ONLY the caller's own user_content text parts, never tool or student state."""
    user_content = callback_context.user_content
    if not user_content or not getattr(user_content, "parts", None):
        return ""
    texts = [part.text for part in user_content.parts if getattr(part, "text", None)]
    return "\n".join(texts).strip()


def track_explicit_teacher_approval_turn(callback_context: CallbackContext) -> None:
    """ADK before_agent_callback: compute per-turn teacher intent strictly from user input.

    Resets `_turn_teacher_intent` to "none" on every turn and only grants "approve"
    when at least one draft was already staged in session state prior to this turn.
    """
    callback_context.state["_turn_teacher_intent"] = "none"
    raw_text = _extract_user_message_text(callback_context)
    intent = parse_explicit_teacher_approval(raw_text)

    if intent == "approve" and not callback_context.state.get("staged_drafts"):
        callback_context.state["_turn_teacher_intent"] = "none"
        return

    callback_context.state["_turn_teacher_intent"] = intent


def _build_combined_draft_comment(record: StagedDraftRecord) -> str:
    """Join per-criterion draft comments into a single string for edit-distance tracking."""
    return "\n".join(
        f"[{item.criterion_id}] {item.comment}" for item in record.draft.criteria
    ).strip()


def approve_staged_draft_out_of_band(
    state: MutableMapping[str, Any],
    submission_id: str,
    decision: Literal["approve", "reject"] = "approve",
    edited_score: float | None = None,
    edited_comment: str | None = None,
) -> dict[str, Any]:
    """Programmatic teacher decision helper for Sheets/UI/test harnesses.

    Records an explicit teacher decision directly on session state, updates
    `teacher_approvals`, and appends an AuditLogEntry with score delta and
    word-level comment edit distance.
    """
    staged_map: dict[str, dict[str, Any]] = state.get("staged_drafts") or {}
    if submission_id not in staged_map:
        return {
            "status": "error",
            "error_message": f"Submission '{submission_id}' has not been staged for review.",
        }

    record = StagedDraftRecord.model_validate(staged_map[submission_id])
    ai_score = record.draft.total_score
    final_score = float(edited_score) if edited_score is not None else ai_score

    if final_score < 0.0 or final_score > record.draft.max_total_score:
        return {
            "status": "error",
            "error_message": (
                f"Edited score {final_score} is outside valid bounds "
                f"[0, {record.draft.max_total_score}]."
            ),
        }

    original_comment = _build_combined_draft_comment(record)
    final_comment = edited_comment if edited_comment is not None else original_comment
    edit_distance = compute_edit_distance(original_comment, final_comment)
    reviewer_flagged = bool(
        (record.deterministic_check and not record.deterministic_check.passed)
        or (record.deterministic_check and record.deterministic_check.injection_signals)
        or (record.review_verdict and not record.review_verdict.approved_for_teacher)
    )

    if decision == "approve":
        record.status = "APPROVED_BY_TEACHER"
        record.teacher_final_score = final_score
        record.teacher_comment_override = edited_comment
    else:
        record.status = "REJECTED_BY_TEACHER"
        record.teacher_final_score = final_score
        record.teacher_comment_override = edited_comment

    staged_map[submission_id] = record.model_dump(mode="json")
    state["staged_drafts"] = staged_map

    approvals: dict[str, dict[str, Any]] = dict(state.get("teacher_approvals") or {})
    approvals[submission_id] = {
        "approved": decision == "approve",
        "decision": decision,
        "teacher_final_score": final_score,
        "comment_edit_distance": edit_distance,
    }
    state["teacher_approvals"] = approvals

    entry = AuditLogEntry(
        submission_id=submission_id,
        decision=decision,
        ai_total_score=ai_score,
        teacher_final_score=final_score,
        score_delta=round(final_score - ai_score, 4),
        comment_edit_distance=edit_distance,
        reviewer_flagged=reviewer_flagged,
        revised=record.revised,
    )
    audit_log: list[dict[str, Any]] = list(state.get("audit_log") or [])
    audit_log.append(entry.model_dump(mode="json"))
    state["audit_log"] = audit_log

    return {
        "status": record.status,
        "submission_id": submission_id,
        "ai_total_score": ai_score,
        "teacher_final_score": final_score,
        "score_delta": entry.score_delta,
        "comment_edit_distance": edit_distance,
        "audit_logged": True,
    }


def enforce_teacher_approval_gate(
    tool: BaseTool,
    args: dict[str, Any],
    tool_context: ToolContext,
) -> dict[str, Any] | None:
    """ADK before_tool_callback enforcing approval and draft-only invariants in Python code.

    Returns None to allow tool execution, or a denial dictionary to short-circuit execution.
    """
    tool_name = tool.name
    if tool_name in FORBIDDEN_TOOL_NAMES:
        return {
            "status": "blocked",
            "reason": (
                "Forbidden action: agent can never finalize assigned grades or return student work."
            ),
        }

    state = tool_context.state
    staged_map: dict[str, dict[str, Any]] = state.get("staged_drafts") or {}

    if tool_name == "record_teacher_decision":
        submission_id = str(args.get("submission_id", "")).strip()
        if not submission_id or submission_id not in staged_map:
            return {
                "status": "blocked",
                "reason": (
                    f"Submission '{submission_id}' is not staged for teacher review yet. "
                    "Call stage_draft_for_teacher_approval first."
                ),
            }
        decision = str(args.get("decision", "")).strip().lower()
        if decision == "approve" and state.get("_turn_teacher_intent") != "approve":
            return {
                "status": "blocked",
                "reason": (
                    "Cannot record teacher approval without an explicit teacher approval "
                    "message in this turn."
                ),
                "requires_teacher_approval": True,
            }
        return None

    if tool_name == "push_approved_draft_grade":
        submission_id = str(args.get("submission_id", "")).strip()
        grade_type = str(args.get("grade_type", "draftGrade"))
        if grade_type != "draftGrade":
            return {
                "status": "blocked",
                "reason": (
                    f"Forbidden grade_type='{grade_type}'. Only 'draftGrade' writes are "
                    "permitted; assignedGrade must be set manually by the teacher."
                ),
            }
        if not submission_id or submission_id not in staged_map:
            return {
                "status": "blocked",
                "reason": (
                    f"Submission '{submission_id}' is not staged or approved. "
                    "Cannot push draft grade."
                ),
                "requires_teacher_approval": True,
            }
        staged = staged_map[submission_id]
        approvals: dict[str, dict[str, Any]] = state.get("teacher_approvals") or {}
        approval_record = approvals.get(submission_id) or {}
        if (
            staged.get("status") != "APPROVED_BY_TEACHER"
            or approval_record.get("approved") is not True
        ):
            return {
                "status": "blocked",
                "reason": (
                    f"Submission '{submission_id}' has status='{staged.get('status')}' and "
                    "lacks verified explicit teacher approval."
                ),
                "requires_teacher_approval": True,
            }
        return None

    return None
