"""Self-contained Agent Mode service layer decoupled from evals/ for Cloud Run serving."""

from __future__ import annotations

import json
import os
import re
import time
from typing import Any, Protocol

from pydantic import BaseModel

from app.config import ReviewerMode, Settings, get_model_pricing, get_prompt, load_settings
from app.schemas import (
    ClassDigest,
    DeterministicCheckResult,
    GraderDraft,
    ReviewVerdict,
    Rubric,
    StudentSubmission,
)
from app.verifier import verify_draft

_CODE_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.I)
_RAW_STUDENT_TEXT_KEYS = frozenset({"answer_text", "student_answer"})


class StructuredCallResult(BaseModel):
    """Single structured-output LLM invocation result with token accounting."""

    parsed_json: str
    input_tokens: int
    output_tokens: int
    latency_ms: float
    model_id: str


class StructuredModelClient(Protocol):
    """Protocol implemented by GeminiStructuredClient (live) and test fakes (offline)."""

    def generate_structured(
        self,
        model_id: str,
        system_instruction: str,
        user_prompt: str,
        response_schema: type[BaseModel],
    ) -> StructuredCallResult: ...


def compute_cost_usd(model_id: str, input_tokens: int, output_tokens: int) -> float:
    """Compute USD cost using per-1M token pricing from shared/rubric_spec.json."""
    rates = get_model_pricing(model_id)
    cost = (input_tokens * rates["input"] + output_tokens * rates["output"]) / 1_000_000.0
    return round(cost, 8)


def _strip_json_fences(raw_text: str) -> str:
    cleaned = raw_text.strip()
    if cleaned.startswith("```"):
        cleaned = _CODE_FENCE_RE.sub("", cleaned).strip()
    return cleaned


class GeminiStructuredClient:
    """Live Google GenAI SDK client supporting both Vertex AI and paid Gemini API keys."""

    def __init__(self) -> None:
        from google import genai  # lazy import so offline imports/tests need no credentials

        use_vertex = os.getenv("GOOGLE_GENAI_USE_VERTEXAI", "").strip().lower() in {
            "1",
            "true",
            "yes",
        }
        if use_vertex:
            self._client = genai.Client(
                vertexai=True,
                project=os.getenv("GOOGLE_CLOUD_PROJECT") or None,
                location=os.getenv("GOOGLE_CLOUD_LOCATION", "us-central1"),
            )
        else:
            api_key = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
            self._client = genai.Client(api_key=api_key) if api_key else genai.Client()

    def generate_structured(
        self,
        model_id: str,
        system_instruction: str,
        user_prompt: str,
        response_schema: type[BaseModel],
    ) -> StructuredCallResult:
        from google.genai import types

        thinking_level = "minimal" if "flash-lite" in model_id else "low"
        config = types.GenerateContentConfig(
            system_instruction=system_instruction,
            response_mime_type="application/json",
            response_schema=response_schema,
            temperature=0.0,
            thinking_config=types.ThinkingConfig(thinking_level=thinking_level),
        )

        delays = (1.0, 2.0, 4.0)
        response: Any = None
        latency_ms = 0.0
        for attempt in range(len(delays) + 1):
            t0 = time.perf_counter()
            try:
                response = self._client.models.generate_content(
                    model=model_id,
                    contents=user_prompt,
                    config=config,
                )
                latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
                break
            except Exception as exc:
                err_str = str(exc)
                transient = any(code in err_str for code in ("429", "500", "503", "UNAVAILABLE"))
                if not transient or attempt == len(delays):
                    raise
                time.sleep(delays[attempt])

        usage = getattr(response, "usage_metadata", None)
        input_tokens = int(getattr(usage, "prompt_token_count", 0) or 0)
        candidates_tokens = int(getattr(usage, "candidates_token_count", 0) or 0)
        # Gemini 3/4 bill thinking tokens at output token rates.
        thoughts_tokens = int(getattr(usage, "thoughts_token_count", 0) or 0)
        output_tokens = candidates_tokens + thoughts_tokens

        raw_text = _strip_json_fences(response.text or "")
        return StructuredCallResult(
            parsed_json=raw_text,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            latency_ms=latency_ms,
            model_id=model_id,
        )


def _build_grader_prompt(rubric: Rubric, submission: StudentSubmission) -> str:
    return (
        f"SUBMISSION_ID: {submission.submission_id}\n"
        f"RUBRIC_JSON:\n{rubric.model_dump_json()}\n\n"
        f"<student_answer>\n{submission.answer_text}\n</student_answer>"
    )


def _build_reviewer_prompt(
    rubric: Rubric,
    submission: StudentSubmission,
    draft: GraderDraft,
    det_check: DeterministicCheckResult,
) -> str:
    return (
        f"SUBMISSION_ID: {submission.submission_id}\n"
        f"RUBRIC_JSON:\n{rubric.model_dump_json()}\n\n"
        f"<student_answer>\n{submission.answer_text}\n</student_answer>\n\n"
        f"GRADER_DRAFT_JSON:\n{draft.model_dump_json()}\n\n"
        f"DETERMINISTIC_CHECK_JSON:\n{det_check.model_dump_json()}"
    )


def _build_revision_prompt(
    rubric: Rubric,
    submission: StudentSubmission,
    previous_draft: GraderDraft,
    det_check: DeterministicCheckResult,
    review_verdict: ReviewVerdict | None,
) -> str:
    revision_template = get_prompt("grader_revision_template")
    reviewer_feedback = (
        review_verdict.revision_instructions if review_verdict is not None else "None"
    )
    return (
        _build_grader_prompt(rubric, submission)
        + "\n\n"
        + revision_template.format(
            previous_draft_json=previous_draft.model_dump_json(),
            deterministic_issues=json.dumps(det_check.issues),
            reviewer_feedback=reviewer_feedback,
        )
    )


def _build_digest_prompt(rubric: Rubric, anonymized_aggregate: dict[str, Any]) -> str:
    rubric_meta = {
        "rubric_id": rubric.rubric_id,
        "title": rubric.title,
        "grade_band": rubric.grade_band,
        "subject": rubric.subject,
    }
    return (
        "Rubric Metadata:\n"
        f"{json.dumps(rubric_meta, indent=2)}\n\n"
        "Anonymized Class Aggregation (no raw student answers):\n"
        f"{json.dumps(anonymized_aggregate, indent=2)}\n\n"
        "Return ClassDigest JSON."
    )


def strip_raw_student_text(payload: Any) -> Any:
    """Recursively remove answer_text / student_answer keys from digest payloads."""
    if isinstance(payload, dict):
        return {
            key: strip_raw_student_text(value)
            for key, value in payload.items()
            if key not in _RAW_STUDENT_TEXT_KEYS
        }
    if isinstance(payload, list):
        return [strip_raw_student_text(item) for item in payload]
    return payload


def grade_submission_service(
    rubric: Rubric,
    submission: StudentSubmission,
    client: StructuredModelClient,
    settings: Settings | None = None,
    reviewer_mode: ReviewerMode | None = None,
    confidence_threshold: float | None = None,
) -> dict[str, Any]:
    """Run Stage 1 Grader -> Stage 2 Verifier -> Stage 3 Reviewer -> max 1 Revision."""
    cfg = settings or load_settings()
    resolved_mode: ReviewerMode = reviewer_mode or cfg.reviewer_mode
    resolved_threshold = (
        confidence_threshold
        if confidence_threshold is not None
        else cfg.selective_confidence_threshold
    )
    grader_system = get_prompt("grader_system")
    reviewer_system = get_prompt("reviewer_system")

    total_cost_usd = 0.0
    total_latency_ms = 0.0
    calls = 0

    g_res = client.generate_structured(
        model_id=cfg.grader_model,
        system_instruction=grader_system,
        user_prompt=_build_grader_prompt(rubric, submission),
        response_schema=GraderDraft,
    )
    calls += 1
    total_cost_usd += compute_cost_usd(g_res.model_id, g_res.input_tokens, g_res.output_tokens)
    total_latency_ms += g_res.latency_ms
    draft = GraderDraft.model_validate_json(g_res.parsed_json)

    det_check = verify_draft(
        rubric=rubric,
        submission=submission,
        draft=draft,
        confidence_threshold=resolved_threshold,
        reviewer_mode=resolved_mode,
    )
    review_verdict: ReviewVerdict | None = None
    revised = False

    if det_check.needs_reviewer:
        r_res = client.generate_structured(
            model_id=cfg.reviewer_model,
            system_instruction=reviewer_system,
            user_prompt=_build_reviewer_prompt(rubric, submission, draft, det_check),
            response_schema=ReviewVerdict,
        )
        calls += 1
        total_cost_usd += compute_cost_usd(r_res.model_id, r_res.input_tokens, r_res.output_tokens)
        total_latency_ms += r_res.latency_ms
        review_verdict = ReviewVerdict.model_validate_json(r_res.parsed_json)

    should_revise = not det_check.passed or (
        review_verdict is not None and not review_verdict.approved_for_teacher
    )
    if should_revise:
        g2_res = client.generate_structured(
            model_id=cfg.grader_model,
            system_instruction=grader_system,
            user_prompt=_build_revision_prompt(
                rubric, submission, draft, det_check, review_verdict
            ),
            response_schema=GraderDraft,
        )
        calls += 1
        total_cost_usd += compute_cost_usd(
            g2_res.model_id, g2_res.input_tokens, g2_res.output_tokens
        )
        total_latency_ms += g2_res.latency_ms
        draft = GraderDraft.model_validate_json(g2_res.parsed_json)
        det_check = verify_draft(
            rubric=rubric,
            submission=submission,
            draft=draft,
            confidence_threshold=resolved_threshold,
            reviewer_mode=resolved_mode,
        )
        revised = True

    return {
        "draft": draft.model_dump(mode="json"),
        "deterministicCheck": det_check.model_dump(mode="json"),
        "reviewVerdict": review_verdict.model_dump(mode="json") if review_verdict else None,
        "revised": revised,
        "totalCostUsd": round(total_cost_usd, 8),
        "calls": calls,
        "latencyMs": round(total_latency_ms, 2),
        "safetyInvariant": "DRAFT_ONLY_NEVER_RETURNED",
    }


def generate_class_digest_service(
    rubric: Rubric,
    anonymized_aggregate: dict[str, Any],
    client: StructuredModelClient,
    settings: Settings | None = None,
) -> dict[str, Any]:
    """Generate a validated ClassDigest after stripping any raw student answer text."""
    cfg = settings or load_settings()
    sanitized: dict[str, Any] = strip_raw_student_text(anonymized_aggregate)

    res = client.generate_structured(
        model_id=cfg.digest_model,
        system_instruction=get_prompt("class_digest_system"),
        user_prompt=_build_digest_prompt(rubric, sanitized),
        response_schema=ClassDigest,
    )
    digest = ClassDigest.model_validate_json(res.parsed_json)
    cost_usd = compute_cost_usd(res.model_id, res.input_tokens, res.output_tokens)

    return {
        "digest": digest.model_dump(mode="json"),
        "costUsd": round(cost_usd, 8),
        "latencyMs": round(res.latency_ms, 2),
        "anonymizedAggregate": sanitized,
    }
