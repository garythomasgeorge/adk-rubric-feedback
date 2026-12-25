"""Configuration loader backed by shared/rubric_spec.json and environment variables."""

from __future__ import annotations

import json
import os
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field

REPO_ROOT = Path(__file__).resolve().parent.parent
SPEC_PATH = REPO_ROOT / "shared" / "rubric_spec.json"
BENCHMARKS_DIR = REPO_ROOT / "benchmarks"

ReviewerMode = Literal["off", "selective", "always"]
_VALID_REVIEWER_MODES = {"off", "selective", "always"}


@lru_cache(maxsize=1)
def load_spec() -> dict[str, Any]:
    """Load and cache the shared prompt/schema/pricing specification."""
    with SPEC_PATH.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def get_prompt(name: str) -> str:
    """Return a named system prompt or template from shared/rubric_spec.json."""
    prompts = load_spec()["prompts"]
    if name not in prompts:
        raise KeyError(f"Unknown prompt key '{name}' in {SPEC_PATH}")
    return str(prompts[name])


def get_model_pricing(model_id: str) -> dict[str, float]:
    """Return USD per 1M input/output token pricing for a model ID."""
    pricing_map: dict[str, dict[str, float]] = load_spec()["models"]["pricing_usd_per_1m_tokens"]
    if model_id not in pricing_map:
        raise KeyError(f"Pricing not defined for model '{model_id}' in {SPEC_PATH}")
    return dict(pricing_map[model_id])


def get_safety_invariants() -> dict[str, Any]:
    """Return safety invariant flags from shared/rubric_spec.json."""
    return dict(load_spec()["safety_invariants"])


class Settings(BaseModel):
    """Runtime configuration resolved from env vars with defaults from rubric_spec.json."""

    grader_model: str
    reviewer_model: str
    digest_model: str
    reviewer_mode: ReviewerMode = "selective"
    selective_confidence_threshold: float = Field(default=0.80, ge=0.0, le=1.0)


def load_settings() -> Settings:
    """Build Settings from environment variables and shared/rubric_spec.json defaults."""
    defaults = load_spec()["models"]["defaults"]
    raw_mode = os.getenv("REVIEWER_MODE", "selective").strip().lower()
    if raw_mode not in _VALID_REVIEWER_MODES:
        raise ValueError(
            f"Invalid REVIEWER_MODE='{raw_mode}'. Expected one of {sorted(_VALID_REVIEWER_MODES)}."
        )
    raw_threshold = float(os.getenv("SELECTIVE_CONFIDENCE_THRESHOLD", "0.80"))
    return Settings(
        grader_model=os.getenv("GRADER_MODEL") or os.getenv("MODEL_NAME") or defaults["grader"],
        reviewer_model=os.getenv("REVIEWER_MODEL") or defaults["reviewer"],
        digest_model=os.getenv("DIGEST_MODEL") or defaults["digest"],
        reviewer_mode=raw_mode,  # type: ignore[arg-type]
        selective_confidence_threshold=raw_threshold,
    )
