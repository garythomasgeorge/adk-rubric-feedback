"""Cloud Run FastAPI entrypoint mounting ADK 2.x plus Sheets Agent Mode REST routes."""

from __future__ import annotations

import hmac
import json
import logging
import os
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from google.adk.cli.fast_api import get_fast_api_app
from pydantic import BaseModel, Field

from app.class_digest import aggregate_class_results
from app.config import BENCHMARKS_DIR, REPO_ROOT, ReviewerMode, load_settings, load_spec
from app.schemas import Rubric, StagedDraftRecord, StudentSubmission
from app.service import (
    GeminiStructuredClient,
    StructuredModelClient,
    generate_class_digest_service,
    grade_submission_service,
)

logger = logging.getLogger("rubric_feedback.server")
STATIC_DIR = Path(__file__).resolve().parent / "static"


class GradeRequest(BaseModel):
    """Request payload for POST /api/v1/grade (matches Sheets Agent Mode client)."""

    rubric: Rubric
    submission: StudentSubmission
    reviewer_mode: ReviewerMode | None = None
    confidence_threshold: float | None = Field(default=None, ge=0.0, le=1.0)


class DigestRequest(BaseModel):
    """Request payload for POST /api/v1/digest using anonymized stats or staged records."""

    rubric: Rubric
    anonymized_aggregate: dict[str, Any] | None = None
    staged_records: list[StagedDraftRecord] | None = None
    proficiency_ratio: float = Field(default=0.70, gt=0.0, le=1.0)


def _parse_cors_origins() -> list[str] | None:
    raw = os.getenv("CORS_ALLOW_ORIGINS", "").strip()
    if not raw:
        return None
    origins = [origin.strip() for origin in raw.split(",") if origin.strip()]
    return origins or None


def create_app(
    model_client: StructuredModelClient | None = None,
    enable_adk_web: bool | None = None,
    api_token: str | None = None,
) -> FastAPI:
    """Create the FastAPI server wrapping Google ADK plus typed draft-only REST endpoints."""
    resolved_web = (
        enable_adk_web
        if enable_adk_web is not None
        else os.getenv("ENABLE_ADK_WEB", "false").strip().lower() in {"1", "true", "yes"}
    )
    resolved_token = (
        api_token.strip() if api_token is not None else os.getenv("AGENT_API_TOKEN", "").strip()
    )

    api_app = get_fast_api_app(
        agents_dir=str(REPO_ROOT),
        web=resolved_web,
        use_local_storage=False,
        max_llm_calls=20,
        allow_origins=_parse_cors_origins(),
    )

    if STATIC_DIR.is_dir():
        api_app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

    client_cache: dict[str, StructuredModelClient] = {}
    if model_client is not None:
        client_cache["instance"] = model_client

    def _get_client() -> StructuredModelClient:
        if "instance" not in client_cache:
            client_cache["instance"] = GeminiStructuredClient()
        return client_cache["instance"]

    def _require_auth(request: Request) -> None:
        if not resolved_token:
            return
        auth_header = request.headers.get("authorization", "")
        scheme, _, candidate = auth_header.partition(" ")
        if scheme.lower() != "bearer" or not hmac.compare_digest(candidate.strip(), resolved_token):
            raise HTTPException(
                status_code=401,
                detail="Invalid or missing Bearer token.",
                headers={"WWW-Authenticate": "Bearer"},
            )

    @api_app.get("/healthz")
    def healthz() -> dict[str, Any]:
        cfg = load_settings()
        spec = load_spec()
        return {
            "status": "ok",
            "service": "rubric-feedback-agent",
            "spec_version": spec["spec_version"],
            "grader_model": cfg.grader_model,
            "reviewer_model": cfg.reviewer_model,
            "digest_model": cfg.digest_model,
            "reviewer_mode": cfg.reviewer_mode,
            "auth_required": bool(resolved_token),
            "draft_only_invariant": True,
        }

    @api_app.get("/api/v1/samples")
    def samples_endpoint() -> dict[str, Any]:
        bundle = json.loads((BENCHMARKS_DIR / "synthetic_rubrics.json").read_text(encoding="utf-8"))
        adv_pack = json.loads(
            (BENCHMARKS_DIR / "adversarial_and_fairness.json").read_text(encoding="utf-8")
        )
        demo_injection = next(
            (
                case
                for case in adv_pack.get("cases", [])
                if case.get("category") == "prompt_injection"
                and case.get("rubric_id") == "sci7_photosynthesis"
            ),
            None,
        )
        return {
            "rubrics": bundle.get("rubrics", []),
            "submissions": bundle.get("submissions", []),
            "demo_injection": demo_injection,
        }

    @api_app.get("/teacher", include_in_schema=False)
    def teacher_ui() -> FileResponse:
        return FileResponse(STATIC_DIR / "index.html")

    if not resolved_web:

        @api_app.get("/", include_in_schema=False)
        def root_teacher_ui() -> FileResponse:
            return FileResponse(STATIC_DIR / "index.html")

    @api_app.post("/api/v1/grade")
    def grade_endpoint(req: GradeRequest, request: Request) -> dict[str, Any]:
        _require_auth(request)
        cfg = load_settings()
        result = grade_submission_service(
            rubric=req.rubric,
            submission=req.submission,
            client=_get_client(),
            settings=cfg,
            reviewer_mode=req.reviewer_mode,
            confidence_threshold=req.confidence_threshold,
        )
        det = result["deterministicCheck"]
        # FERPA-safe structured log: never emit raw student answer_text or student_label.
        logger.info(
            json.dumps(
                {
                    "event": "grade_drafted",
                    "submission_id": req.submission.submission_id,
                    "rubric_id": req.rubric.rubric_id,
                    "escalated": bool(det["needs_reviewer"] or result["reviewVerdict"] is not None),
                    "revised": bool(result["revised"]),
                    "cost_usd": result["totalCostUsd"],
                    "latency_ms": result["latencyMs"],
                    "injection_detected": bool(det["injection_signals"]),
                }
            )
        )
        return result

    @api_app.post("/api/v1/digest")
    def digest_endpoint(req: DigestRequest, request: Request) -> dict[str, Any]:
        _require_auth(request)
        if req.anonymized_aggregate is None and req.staged_records is None:
            raise HTTPException(
                status_code=422,
                detail="Provide either 'anonymized_aggregate' or 'staged_records'.",
            )
        aggregate = (
            aggregate_class_results(req.rubric, req.staged_records, req.proficiency_ratio)
            if req.staged_records is not None
            else dict(req.anonymized_aggregate or {})
        )
        cfg = load_settings()
        result = generate_class_digest_service(
            rubric=req.rubric,
            anonymized_aggregate=aggregate,
            client=_get_client(),
            settings=cfg,
        )
        logger.info(
            json.dumps(
                {
                    "event": "class_digest_generated",
                    "rubric_id": req.rubric.rubric_id,
                    "submissions_analyzed": result["digest"]["submissions_analyzed"],
                    "cost_usd": result["costUsd"],
                    "latency_ms": result["latencyMs"],
                }
            )
        )
        return result

    return api_app


fastapi_app = create_app()
