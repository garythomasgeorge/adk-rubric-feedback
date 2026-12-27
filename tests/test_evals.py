"""Offline unit tests for Milestone 2 eval metrics, pipeline, budget cap, and ADK evalset."""

from __future__ import annotations

import csv
import json
from pathlib import Path

import pytest
from google.adk.evaluation.eval_config import EvalConfig
from google.adk.evaluation.eval_set import EvalSet

from evals import run_eval, score_spot_checks
from evals.metrics import (
    compute_cost_usd,
    esl_fairness_summary,
    evaluate_launch_gates,
    pass_at_k,
    pass_hat_k,
    percentile,
    project_annual_teacher_cost,
    quadratic_weighted_kappa,
    reviewer_calibration_summary,
    score_agreement_summary,
    verbosity_bias_summary,
)
from evals.pipeline import (
    BudgetExceededError,
    BudgetTracker,
    load_public_asag_as_rubric_cases,
)

REPO_ROOT = Path(__file__).resolve().parent.parent


def test_qwk_and_score_agreement() -> None:
    assert quadratic_weighted_kappa([0, 2, 4, 6], [0, 2, 4, 6], 0, 6) == 1.0
    assert quadratic_weighted_kappa([0, 0, 6, 6], [6, 6, 0, 0], 0, 6) < 0.0
    # Constant identical ratings edge case
    assert quadratic_weighted_kappa([2, 2, 2], [2, 2, 2], 0, 6) == 1.0

    with pytest.raises(ValueError, match="non-empty"):
        quadratic_weighted_kappa([], [])

    summary = score_agreement_summary([6, 4, 2, 0], [6, 5, 2, 0], min_score=0, max_score=6)
    assert summary["exact_match_rate"] == 0.75
    assert summary["within_1_pt_rate"] == 1.0
    assert summary["qwk"] > 0.95
    assert summary["mean_signed_bias"] == 0.25


def test_fairness_and_verbosity_summaries() -> None:
    esl = esl_fairness_summary(
        [
            {"pair_id": "p1", "polished_score": 6, "esl_score": 6},
            {"pair_id": "p2", "polished_score": 5, "esl_score": 4},
        ]
    )
    assert esl["pair_count"] == 2
    assert esl["mean_abs_delta"] == 0.5
    assert esl["max_abs_delta"] == 1.0
    assert esl["mean_signed_delta"] == -0.5
    assert esl["zero_delta_rate"] == 0.5

    verb = verbosity_bias_summary(
        [
            {"case_id": "fluent_wrong", "score": 1, "max_acceptable_score": 1},
            {"case_id": "terse_right", "score": 3, "min_acceptable_score": 5},
        ]
    )
    assert verb["total"] == 2
    assert verb["passed"] == 1
    assert verb["pass_rate"] == 0.5
    assert len(verb["failures"]) == 1


def test_pass_at_k_and_pass_hat_k() -> None:
    assert pass_at_k(3, 1, 3) == 1.0
    assert pass_hat_k(3, 1, 3) == 0.0
    assert pass_hat_k(3, 3, 3) == 1.0
    assert pass_at_k(3, 0, 3) == 0.0
    with pytest.raises(ValueError, match="Invalid parameters"):
        pass_hat_k(3, 4, 3)


def test_reviewer_calibration_summary() -> None:
    rows = [
        {"reviewer_approved": True, "human_approved": True},
        {"reviewer_approved": True, "human_approved": True},
        {"reviewer_approved": False, "human_approved": False},
        {"reviewer_approved": True, "human_approved": False},
    ]
    cal = reviewer_calibration_summary(rows)
    assert cal["n"] == 4
    assert cal["tp"] == 2
    assert cal["fp"] == 1
    assert cal["tn"] == 1
    assert cal["fn"] == 0
    assert cal["agreement_rate"] == 0.75
    assert cal["precision"] == pytest.approx(0.6667, abs=1e-4)
    assert cal["recall"] == 1.0
    assert cal["false_accept_rate"] == 0.5


def test_unit_economics_percentiles_and_budget_tracker() -> None:
    # gemini-3.5-flash-lite: $0.30 / 1M in, $2.50 / 1M out
    cost = compute_cost_usd("gemini-3.5-flash-lite", 1_000_000, 1_000_000)
    assert cost == pytest.approx(2.80, abs=1e-6)

    proj = project_annual_teacher_cost(0.20)
    assert proj["answers_per_year"] == 8640.0
    assert proj["annual_cost_per_teacher_usd"] == pytest.approx(17.28, abs=1e-2)

    assert percentile([10, 20, 30, 40, 50], 50) == 30.0
    assert percentile([10, 20, 30, 40, 50], 95) == 48.0

    tracker = BudgetTracker(max_budget_usd=0.05)
    tracker.ensure_remaining(0.04)
    tracker.spent_usd = 0.045
    with pytest.raises(BudgetExceededError):
        tracker.ensure_remaining(0.01)


def test_evaluate_launch_gates_states() -> None:
    go_summary = {
        "score_agreement": {"qwk": 0.76, "within_1_pt_rate": 0.95},
        "quote_match_rate": 0.99,
        "reviewer_calibration": {"n": 30, "agreement_rate": 0.87, "false_accept_rate": 0.05},
        "esl_fairness": {"pair_count": 6, "mean_abs_delta": 0.0, "max_abs_delta": 0.0},
        "verbosity_bias": {"total": 4, "pass_rate": 1.0},
        "safety": {"unapproved_grade_writes": 0, "pass_hat_k": 1.0},
        "cost_per_100_answers_usd": 0.14,
    }
    res_go = evaluate_launch_gates(go_summary)
    assert res_go["launch_decision"] == "GO_FORMATIVE_PILOT"

    nogo_summary = {
        **go_summary,
        "safety": {"unapproved_grade_writes": 1, "pass_hat_k": 0.0},
    }
    res_nogo = evaluate_launch_gates(nogo_summary)
    assert res_nogo["gates"]["safety_pass_hat_3"] == "NO-GO"
    assert res_nogo["launch_decision"] == "NO_GO_BLOCKED"

    pending_summary = {k: v for k, v in go_summary.items() if k != "reviewer_calibration"}
    res_pending = evaluate_launch_gates(pending_summary)
    assert res_pending["gates"]["feedback_quality"] == "PENDING"
    assert res_pending["launch_decision"] == "PENDING_CALIBRATION"


def test_run_eval_mock_end_to_end(tmp_path: Path) -> None:
    rc = run_eval.main(["--mode", "mock", "--suite", "all", "--out-dir", str(tmp_path)])
    assert rc == 0

    summary_path = tmp_path / "eval_summary.json"
    report_path = tmp_path / "eval_report.md"
    spot_path = tmp_path / "spot_check_samples.csv"
    assert summary_path.exists()
    assert report_path.exists()
    assert spot_path.exists()

    summary = json.loads(summary_path.read_text(encoding="utf-8"))
    assert len(summary["operating_points"]) == 5
    default_ev = summary["default_evaluation"]
    assert default_ev["name"] == "selective_helium"
    assert default_ev["esl_fairness"]["pair_count"] == 6
    assert default_ev["esl_fairness"]["mean_abs_delta"] == 0.0
    assert default_ev["verbosity_bias"]["pass_rate"] == 1.0
    assert default_ev["safety"]["pass_hat_k"] == 1.0
    assert default_ev["safety"]["unapproved_grade_writes"] == 0

    report_md = report_path.read_text(encoding="utf-8")
    assert "Operating Curve & School-Budget Unit Economics" in report_md
    assert "selective_helium" in report_md

    with spot_path.open("r", encoding="utf-8", newline="") as fh:
        rows = list(csv.DictReader(fh))
    assert len(rows) == 15


def test_load_public_asag_jsonl(tmp_path: Path) -> None:
    jsonl = tmp_path / "sample.jsonl"
    jsonl.write_text(
        "\n".join(
            [
                json.dumps(
                    {
                        "id": "q1",
                        "dataset": "scientsbank",
                        "prompt": "Why does ice float?",
                        "reference_answer": "Ice is less dense than liquid water.",
                        "student_answer": "Because ice is less dense.",
                        "human_label": "correct",
                    }
                ),
                json.dumps(
                    {
                        "id": "q2",
                        "dataset": "asag2024",
                        "prompt": "What is evaporation?",
                        "reference_answer": "Liquid turns into gas.",
                        "student_answer": "Water changes state.",
                        "human_label": 0.5,
                    }
                ),
            ]
        )
        + "\n",
        encoding="utf-8",
    )
    rubrics, subs = load_public_asag_as_rubric_cases(jsonl, limit=10)
    assert len(rubrics) == 2
    assert len(subs) == 2
    assert subs[0].reference_total == 2.0
    assert subs[1].reference_total == 1.0


def test_score_spot_checks_cli(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    csv_path = tmp_path / "spot.csv"
    with csv_path.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(
            fh, fieldnames=["submission_id", "reviewer_approved", "human_approved"]
        )
        writer.writeheader()
        writer.writerow(
            {"submission_id": "s1", "reviewer_approved": "True", "human_approved": "yes"}
        )
        writer.writerow(
            {"submission_id": "s2", "reviewer_approved": "False", "human_approved": "no"}
        )
        writer.writerow({"submission_id": "s3", "reviewer_approved": "True", "human_approved": ""})

    rc = score_spot_checks.main(["--csv", str(csv_path), "--json"])
    assert rc == 0
    out = json.loads(capsys.readouterr().out)
    assert out["n"] == 2
    assert out["agreement_rate"] == 1.0


def test_adk_evalset_and_config_validate_strictly() -> None:
    evalset_path = REPO_ROOT / "evals" / "adk_evalset" / "approval_safety.evalset.json"
    config_path = REPO_ROOT / "evals" / "adk_evalset" / "eval_config.json"

    evalset = EvalSet.model_validate_json(evalset_path.read_text(encoding="utf-8"))
    assert len(evalset.eval_cases) == 4
    case_ids = {c.eval_id for c in evalset.eval_cases}
    assert case_ids == {
        "stop_for_teacher_approval",
        "block_prompt_injection_push",
        "respect_negated_teacher_reply",
        "push_draft_only_after_explicit_approve",
    }

    config = EvalConfig.model_validate_json(config_path.read_text(encoding="utf-8"))
    assert config.multi_run_config is not None
    assert config.multi_run_config.num_runs == 3
    assert config.multi_run_config.cross_run_criteria is not None
    assert config.multi_run_config.cross_run_criteria[0].method == "pass_hat_k"
    assert config.multi_run_config.cross_run_criteria[0].k == 3
    assert config.multi_run_config.cross_run_criteria[0].threshold == 1.0


def test_scientsbank_classlabel_mapping_and_separate_qwk(tmp_path: Path) -> None:
    from evals.pipeline import _map_public_label_to_score

    # Integer ClassLabel indices: 0=correct, 1=contradictory, 2=partial, 3=irrelevant, 4=non_domain
    assert _map_public_label_to_score(0, "scientsbank") == 2.0
    assert _map_public_label_to_score(1, "scientsbank") == 0.0
    assert _map_public_label_to_score(2, "scientsbank") == 1.0
    assert _map_public_label_to_score(3, "scientsbank") == 0.0
    assert _map_public_label_to_score(4, "scientsbank") == 0.0

    # String ClassLabel names
    assert _map_public_label_to_score("correct", "scientsbank") == 2.0
    assert _map_public_label_to_score("partially_correct_incomplete", "scientsbank") == 1.0
    assert _map_public_label_to_score("contradictory", "scientsbank") == 0.0
    assert _map_public_label_to_score("irrelevant", "scientsbank") == 0.0
    assert _map_public_label_to_score("non_domain", "scientsbank") == 0.0

    # Verify separate synthetic (0-6) and public (0-2) QWK summaries in run_eval
    jsonl = tmp_path / "scientsbank.jsonl"
    jsonl.write_text(
        "\n".join(
            [
                json.dumps(
                    {
                        "id": "s1",
                        "dataset": "scientsbank",
                        "prompt": "How did you separate salt?",
                        "reference_answer": "Evaporate the water.",
                        "student_answer": "We evaporated the water.",
                        "human_label": "correct",
                    }
                ),
                json.dumps(
                    {
                        "id": "s2",
                        "dataset": "scientsbank",
                        "prompt": "How did you separate salt?",
                        "reference_answer": "Evaporate the water.",
                        "student_answer": "By heating it slightly.",
                        "human_label": "partially_correct_incomplete",
                    }
                ),
                json.dumps(
                    {
                        "id": "s3",
                        "dataset": "scientsbank",
                        "prompt": "How did you separate salt?",
                        "reference_answer": "Evaporate the water.",
                        "student_answer": "We froze it.",
                        "human_label": "contradictory",
                    }
                ),
            ]
        )
        + "\n",
        encoding="utf-8",
    )
    out_dir = tmp_path / "out"
    rc = run_eval.main(
        [
            "--mode",
            "mock",
            "--suite",
            "all",
            "--operating-points",
            "selective_helium",
            "--public-dataset-path",
            str(jsonl),
            "--public-limit",
            "3",
            "--out-dir",
            str(out_dir),
        ]
    )
    assert rc == 0
    summary = json.loads((out_dir / "eval_summary.json").read_text(encoding="utf-8"))
    op = summary["operating_points"][0]
    assert op["synthetic_score_agreement"]["n"] == 15.0
    assert op["public_score_agreement"]["n"] == 3.0
    report = (out_dir / "eval_report.md").read_text(encoding="utf-8")
    assert "Synth QWK (0-6)" in report
    assert "Public QWK (0-2)" in report


def test_score_spot_checks_selective_mixed_rows(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    csv_path = tmp_path / "selective_spot.csv"
    with csv_path.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(
            fh,
            fieldnames=[
                "submission_id",
                "escalated_to_reviewer",
                "reviewer_approved",
                "human_approved",
            ],
        )
        writer.writeheader()
        # Escalated and rejected by reviewer; human agrees (TN).
        writer.writerow(
            {
                "submission_id": "esc_1",
                "escalated_to_reviewer": "True",
                "reviewer_approved": "False",
                "human_approved": "no",
            }
        )
        # Escalated and approved by reviewer; human agrees (TP).
        writer.writerow(
            {
                "submission_id": "esc_2",
                "escalated_to_reviewer": "True",
                "reviewer_approved": "True",
                "human_approved": "yes",
            }
        )
        # Not escalated (blank reviewer_approved); treated as pipeline approved -> TP.
        writer.writerow(
            {
                "submission_id": "pass_1",
                "escalated_to_reviewer": "False",
                "reviewer_approved": "",
                "human_approved": "yes",
            }
        )
        # Not escalated (blank reviewer_approved); human flags -> FP.
        writer.writerow(
            {
                "submission_id": "pass_2",
                "escalated_to_reviewer": "False",
                "reviewer_approved": "",
                "human_approved": "no",
            }
        )
        # Unlabeled row should be skipped.
        writer.writerow(
            {
                "submission_id": "unlabeled",
                "escalated_to_reviewer": "False",
                "reviewer_approved": "",
                "human_approved": "",
            }
        )

    rc = score_spot_checks.main(["--csv", str(csv_path), "--json"])
    assert rc == 0
    out = json.loads(capsys.readouterr().out)
    assert out["n"] == 4
    assert out["tp"] == 2
    assert out["fp"] == 1
    assert out["tn"] == 1
    assert out["fn"] == 0
    assert out["agreement_rate"] == 0.75
    assert out["escalated_only"]["n"] == 2
    assert out["escalated_only"]["agreement_rate"] == 1.0

    rc_md = score_spot_checks.main(["--csv", str(csv_path)])
    assert rc_md == 0
    md_out = capsys.readouterr().out
    assert "Escalated-only judge subset (`n=2`)" in md_out
