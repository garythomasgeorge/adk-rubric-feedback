"""Runnability smoke test matching google/adk-recipes requirements (no API key needed)."""

from __future__ import annotations


def test_agent_runnability() -> None:
    """Verify app.agent imports cleanly without credentials and exposes expected agents."""
    import app.agent as agent_mod

    assert agent_mod.root_agent is not None
    assert agent_mod.app is not None
    assert agent_mod.root_agent.name == "rubric_feedback_coordinator"
    assert agent_mod.root_agent.before_agent_callback is not None
    assert agent_mod.root_agent.before_tool_callback is not None

    from google.adk.flows.llm_flows.basic import _has_function_tools

    sub_agent_names = {sub.name for sub in agent_mod.root_agent.sub_agents}
    assert sub_agent_names == {"grader_agent", "reviewer_agent", "class_digest_agent"}
    for sub in agent_mod.root_agent.sub_agents:
        assert sub.disallow_transfer_to_parent is True
        assert sub.disallow_transfer_to_peers is True
        assert _has_function_tools(sub) is False

    tool_names = {getattr(t, "__name__", "") for t in agent_mod.root_agent.tools}
    # Physically verify forbidden final-grade/return tools are NOT registered.
    assert "set_assigned_grade" not in tool_names
    assert "return_submission" not in tool_names
    assert "finalize_grade" not in tool_names
    assert "publish_final_grades" not in tool_names
    assert {
        "load_sample_rubric_and_submissions",
        "run_deterministic_verification",
        "stage_draft_for_teacher_approval",
        "record_teacher_decision",
        "push_approved_draft_grade",
        "build_class_reteach_digest",
    }.issubset(tool_names)
