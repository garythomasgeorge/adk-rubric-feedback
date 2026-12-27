"""ADK 2.x multi-agent rubric feedback coordinator using single-turn specialists and code gates."""

from __future__ import annotations

from google.adk.agents import LlmAgent
from google.adk.apps import App
from google.genai import types

from app.config import get_prompt, load_settings
from app.guardrails import (
    enforce_teacher_approval_gate,
    track_explicit_teacher_approval_turn,
)
from app.schemas import ClassDigest, GraderDraft, ReviewVerdict
from app.tools import (
    build_class_reteach_digest,
    load_sample_rubric_and_submissions,
    push_approved_draft_grade,
    record_teacher_decision,
    run_deterministic_verification,
    stage_draft_for_teacher_approval,
)

settings = load_settings()


def _thinking_config_for(model_id: str) -> types.GenerateContentConfig:
    thinking_level = "minimal" if "flash-lite" in model_id else "low"
    return types.GenerateContentConfig(
        temperature=0.0,
        thinking_config=types.ThinkingConfig(thinking_level=thinking_level),
    )


grader_agent = LlmAgent(
    name="grader_agent",
    model=settings.grader_model,
    description=(
        "Drafts rubric-grounded per-criterion scores, verbatim student evidence quotes, "
        "and concise actionable feedback for a single short-answer submission."
    ),
    instruction=get_prompt("grader_system"),
    output_schema=GraderDraft,
    mode="single_turn",
    disallow_transfer_to_parent=True,
    disallow_transfer_to_peers=True,
    generate_content_config=_thinking_config_for(settings.grader_model),
)

reviewer_agent = LlmAgent(
    name="reviewer_agent",
    model=settings.reviewer_model,
    description=(
        "Second-opinion quality reviewer auditing rubric grounding, specificity, grade-level "
        "tone, score-evidence consistency, and ESL/verbosity fairness."
    ),
    instruction=get_prompt("reviewer_system"),
    output_schema=ReviewVerdict,
    mode="single_turn",
    disallow_transfer_to_parent=True,
    disallow_transfer_to_peers=True,
    generate_content_config=_thinking_config_for(settings.reviewer_model),
)

class_digest_agent = LlmAgent(
    name="class_digest_agent",
    model=settings.digest_model,
    description=(
        "Synthesizes anonymized class-level rubric results into top 3 misconceptions and a "
        "5-minute re-teach plan for tomorrow's lesson."
    ),
    instruction=get_prompt("class_digest_system"),
    output_schema=ClassDigest,
    mode="single_turn",
    disallow_transfer_to_parent=True,
    disallow_transfer_to_peers=True,
    generate_content_config=_thinking_config_for(settings.digest_model),
)

root_agent = LlmAgent(
    name="rubric_feedback_coordinator",
    model=settings.grader_model,
    description=(
        "Coordinates rubric drafting, deterministic verification, selective quality review, "
        "class re-teach digests, and code-gated teacher approval."
    ),
    instruction=get_prompt("coordinator_system"),
    sub_agents=[grader_agent, reviewer_agent, class_digest_agent],
    tools=[
        load_sample_rubric_and_submissions,
        run_deterministic_verification,
        stage_draft_for_teacher_approval,
        record_teacher_decision,
        push_approved_draft_grade,
        build_class_reteach_digest,
    ],
    generate_content_config=_thinking_config_for(settings.grader_model),
    before_agent_callback=track_explicit_teacher_approval_turn,
    before_tool_callback=enforce_teacher_approval_gate,
)

app = App(name="app", root_agent=root_agent)
