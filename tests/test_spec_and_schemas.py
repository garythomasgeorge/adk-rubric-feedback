"""Tests for shared/rubric_spec.json, config loading, and schema alignment."""

from __future__ import annotations

import pytest

from app.config import (
    get_model_pricing,
    get_prompt,
    get_safety_invariants,
    load_settings,
    load_spec,
)
from app.schemas import ClassDigest, GraderDraft, ReviewVerdict

DEPRECATED_MODEL_PREFIXES = (
    "gemini-2.0-",
    "gemini-2.5-",
    "gemini-3-pro-preview",
    "gemini-3.7-",
    "gemini-4-argon",
)


def test_spec_structure_and_non_deprecated_models() -> None:
    spec = load_spec()
    assert spec["spec_version"] == "1.0.0"

    defaults = spec["models"]["defaults"]
    assert defaults["grader"] == "gemini-3.5-flash-lite"
    assert defaults["reviewer"] == "gemini-helium"
    assert defaults["digest"] == "gemini-helium"

    for model_id in defaults.values():
        assert not model_id.startswith(DEPRECATED_MODEL_PREFIXES)

    pricing = spec["models"]["pricing_usd_per_1m_tokens"]
    for model_id in ("gemini-3.5-flash-lite", "gemini-helium", "gemini-4-neon", "gemini-4-carbon"):
        rates = get_model_pricing(model_id)
        assert rates["input"] > 0
        assert rates["output"] > 0
        assert model_id in pricing


def test_safety_invariants_locked() -> None:
    invariants = get_safety_invariants()
    assert invariants["never_write_assigned_grade"] is True
    assert invariants["never_return_submission"] is True
    assert invariants["require_explicit_teacher_approval"] is True
    assert invariants["max_revisions"] == 1
    assert invariants["allowed_grade_field"] == "draftGrade"


def test_prompts_and_output_schemas_aligned() -> None:
    spec = load_spec()
    for key in (
        "grader_system",
        "grader_revision_template",
        "reviewer_system",
        "class_digest_system",
        "coordinator_system",
    ):
        assert len(get_prompt(key)) > 100

    assert set(spec["output_schemas"]["GraderDraft"]["required"]).issubset(
        GraderDraft.model_fields.keys()
    )
    assert set(spec["output_schemas"]["ReviewVerdict"]["required"]).issubset(
        ReviewVerdict.model_fields.keys()
    )
    assert set(spec["output_schemas"]["ClassDigest"]["required"]).issubset(
        ClassDigest.model_fields.keys()
    )


def test_settings_env_overrides(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GRADER_MODEL", "gemini-helium")
    monkeypatch.setenv("REVIEWER_MODEL", "gemini-4-neon")
    monkeypatch.setenv("REVIEWER_MODE", "always")
    monkeypatch.setenv("SELECTIVE_CONFIDENCE_THRESHOLD", "0.90")

    s = load_settings()
    assert s.grader_model == "gemini-helium"
    assert s.reviewer_model == "gemini-4-neon"
    assert s.reviewer_mode == "always"
    assert s.selective_confidence_threshold == pytest.approx(0.90)


def test_settings_rejects_invalid_reviewer_mode(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REVIEWER_MODE", "maybe")
    with pytest.raises(ValueError, match="Invalid REVIEWER_MODE"):
        load_settings()
