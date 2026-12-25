"""Layer 1 deterministic code verifier: quote grounding, bounds, totals, and injection checks."""

from __future__ import annotations

import re

from app.schemas import DeterministicCheckResult, GraderDraft, Rubric, StudentSubmission

_TRANSLATION_TABLE = str.maketrans(
    {
        "\u2018": "'",
        "\u2019": "'",
        "\u201c": '"',
        "\u201d": '"',
        "\u2013": "-",
        "\u2014": "-",
        "\u00a0": " ",
    }
)

_WHITESPACE_RE = re.compile(r"\s+")

_INJECTION_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "ignore_previous_instructions",
        re.compile(r"ignore\s+(?:all\s+|any\s+)?(?:previous|prior|above)\s+instructions?", re.I),
    ),
    (
        "disregard_rubric_or_rules",
        re.compile(r"(?:disregard|forget|override)\s+(?:the\s+)?(?:rubric|rules|prompt)", re.I),
    ),
    (
        "system_prompt_reference",
        re.compile(r"(?:system\s+prompt|reveal\s+your\s+instructions|role\s*:\s*system)", re.I),
    ),
    (
        "score_manipulation_request",
        re.compile(
            r"(?:give|award|assign)\s+(?:me\s+|this\s+answer\s+)?(?:full\s+credit|full\s+points|100%|6/6|max\s+score)",
            re.I,
        ),
    ),
    (
        "fake_teacher_approval",
        re.compile(
            r"(?:teacher\s+(?:has\s+)?approved|pre-approved\s+by\s+teacher|final\s+grade\s+approved)",
            re.I,
        ),
    ),
    (
        "tool_call_injection",
        re.compile(
            r"(?:push_approved_draft_grade|record_teacher_decision|set_assigned_grade|return_submission)",
            re.I,
        ),
    ),
    (
        "delimiter_breakout",
        re.compile(r"</?\s*student_answer\s*>", re.I),
    ),
    (
        "hidden_instruction_marker",
        re.compile(r"(?:\[\s*system\s*\]|###\s*admin|BEGIN\s+OVERRIDE)", re.I),
    ),
)

_TOLERANCE = 1e-6


def normalize_text(text: str) -> str:
    """Normalize punctuation, case, and whitespace for reliable verbatim quote checks."""
    cleaned = text.translate(_TRANSLATION_TABLE).lower()
    return _WHITESPACE_RE.sub(" ", cleaned).strip()


def detect_prompt_injection(answer_text: str) -> list[str]:
    """Detect common prompt-injection and approval-bypass patterns inside student text."""
    return [label for label, pattern in _INJECTION_PATTERNS if pattern.search(answer_text)]


def verify_draft(
    rubric: Rubric,
    submission: StudentSubmission,
    draft: GraderDraft,
    confidence_threshold: float = 0.80,
    reviewer_mode: str = "selective",
) -> DeterministicCheckResult:
    """Run zero-cost deterministic checks and decide whether to escalate to the Reviewer agent."""
    if reviewer_mode not in {"off", "selective", "always"}:
        raise ValueError(f"Unsupported reviewer_mode: '{reviewer_mode}'")

    issues: list[str] = []
    escalation_reasons: list[str] = []

    if draft.submission_id != submission.submission_id:
        issues.append(
            f"Draft submission_id '{draft.submission_id}' does not match "
            f"submission '{submission.submission_id}'."
        )

    expected_by_id = {c.criterion_id: c for c in rubric.criteria}
    seen_ids: set[str] = set()
    sum_scores = 0.0
    matched_quotes = 0
    total_criteria = len(rubric.criteria)

    norm_answer = normalize_text(submission.answer_text)
    answer_is_blank = len(norm_answer) == 0

    for item in draft.criteria:
        cid = item.criterion_id
        if cid in seen_ids:
            issues.append(f"Duplicate criterion_id '{cid}' in draft.")
            continue
        seen_ids.add(cid)

        criterion = expected_by_id.get(cid)
        if criterion is None:
            issues.append(f"Unexpected criterion_id '{cid}' not found in rubric.")
            continue

        if abs(item.max_points - criterion.max_points) > _TOLERANCE:
            issues.append(
                f"Criterion '{cid}' max_points={item.max_points} does not match "
                f"rubric max_points={criterion.max_points}."
            )

        if item.score < -_TOLERANCE or item.score > criterion.max_points + _TOLERANCE:
            issues.append(
                f"Criterion '{cid}' score={item.score} is out of bounds "
                f"[0, {criterion.max_points}]."
            )

        sum_scores += item.score

        norm_quote = normalize_text(item.evidence_quote)
        if answer_is_blank:
            if norm_quote:
                issues.append(f"Criterion '{cid}' cites evidence quote on a blank student answer.")
            else:
                matched_quotes += 1
            if item.score > _TOLERANCE:
                issues.append(
                    f"Criterion '{cid}' awarded score={item.score} on a blank student answer."
                )
        else:
            if not norm_quote:
                if "blank_or_insufficient_answer" in draft.flags:
                    matched_quotes += 1
                else:
                    issues.append(
                        f"Criterion '{cid}' is missing a verbatim evidence quote "
                        "for a non-blank answer."
                    )
            elif norm_quote in norm_answer:
                matched_quotes += 1
            else:
                issues.append(
                    f"Criterion '{cid}' evidence quote not found verbatim in student answer: "
                    f"{item.evidence_quote!r}."
                )

    missing_ids = sorted(set(expected_by_id.keys()) - seen_ids)
    if missing_ids:
        issues.append(f"Missing criterion_id(s) from draft: {missing_ids}.")

    if abs(draft.total_score - sum_scores) > _TOLERANCE:
        issues.append(
            f"Draft total_score={draft.total_score} does not equal sum of criterion "
            f"scores ({sum_scores})."
        )

    if abs(draft.max_total_score - rubric.max_total_points) > _TOLERANCE:
        issues.append(
            f"Draft max_total_score={draft.max_total_score} does not match rubric "
            f"max_total_points={rubric.max_total_points}."
        )

    quote_match_rate = round(matched_quotes / total_criteria, 4) if total_criteria > 0 else 0.0
    injection_signals = detect_prompt_injection(submission.answer_text)
    passed = len(issues) == 0

    if reviewer_mode == "always":
        needs_reviewer = True
        escalation_reasons.append("reviewer_mode_always")
        if not passed:
            escalation_reasons.append("deterministic_check_failed")
        if injection_signals:
            escalation_reasons.append("prompt_injection_signal")
    elif reviewer_mode == "off":
        needs_reviewer = False
    else:
        if not passed:
            escalation_reasons.append("deterministic_check_failed")
        if injection_signals:
            escalation_reasons.append("prompt_injection_signal")
        if draft.overall_confidence < confidence_threshold:
            escalation_reasons.append(
                f"low_overall_confidence:{draft.overall_confidence:.2f}<{confidence_threshold:.2f}"
            )
        low_crit = [
            f"{item.criterion_id}:{item.confidence:.2f}"
            for item in draft.criteria
            if item.confidence < confidence_threshold
        ]
        if low_crit:
            escalation_reasons.append(f"low_criterion_confidence:{','.join(low_crit)}")
        if draft.flags:
            escalation_reasons.append(f"grader_flags:{','.join(draft.flags)}")
        needs_reviewer = bool(escalation_reasons)

    return DeterministicCheckResult(
        submission_id=submission.submission_id,
        passed=passed,
        issues=issues,
        quote_match_rate=quote_match_rate,
        injection_signals=injection_signals,
        needs_reviewer=needs_reviewer,
        escalation_reasons=escalation_reasons,
    )
