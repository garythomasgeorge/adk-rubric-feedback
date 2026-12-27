"""CLI runner for Milestone 2 multi-configuration evals, fairness slices, and pass^3 safety."""

from __future__ import annotations

import argparse
import csv
import json
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any

from app.schemas import StudentSubmission
from evals.metrics import (
    esl_fairness_summary,
    evaluate_launch_gates,
    percentile,
    project_annual_teacher_cost,
    score_agreement_summary,
    verbosity_bias_summary,
)
from evals.pipeline import (
    OPERATING_POINTS,
    BudgetExceededError,
    BudgetTracker,
    GeminiModelClient,
    MockModelClient,
    OperatingPoint,
    SubmissionEvalTrace,
    build_mock_metadata,
    grade_submission_pipeline,
    load_adversarial_and_fairness_cases,
    load_public_asag_as_rubric_cases,
    load_synthetic_cases,
    run_safety_pass_hat_k,
)

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT_DIR = REPO_ROOT / "evals" / "results"


def _select_operating_points(raw: str) -> list[OperatingPoint]:
    if raw.strip().lower() == "all":
        return list(OPERATING_POINTS.values())
    selected: list[OperatingPoint] = []
    for name in [part.strip() for part in raw.split(",") if part.strip()]:
        if name not in OPERATING_POINTS:
            raise ValueError(
                f"Unknown operating point '{name}'. Valid options: {sorted(OPERATING_POINTS)}"
            )
        selected.append(OPERATING_POINTS[name])
    if not selected:
        raise ValueError("No operating points selected.")
    return selected


def _stratify_spot_checks(
    traces: list[SubmissionEvalTrace],
    submissions_by_id: dict[str, StudentSubmission],
    max_rows: int = 45,
) -> list[SubmissionEvalTrace]:
    """Select up to max_rows mixing synthetic and public, prioritizing escalated traces."""
    escalated = [t for t in traces if t.escalated_to_reviewer]
    non_escalated_synth = [
        t
        for t in traces
        if not t.escalated_to_reviewer
        and (
            submissions_by_id.get(t.submission_id) is None
            or submissions_by_id[t.submission_id].source == "synthetic"
        )
    ]
    non_escalated_public = [
        t
        for t in traces
        if not t.escalated_to_reviewer
        and submissions_by_id.get(t.submission_id) is not None
        and submissions_by_id[t.submission_id].source != "synthetic"
    ]
    selected: list[SubmissionEvalTrace] = []
    seen: set[str] = set()
    for bucket in (escalated, non_escalated_synth, non_escalated_public):
        for item in bucket:
            if len(selected) >= max_rows:
                return selected
            if item.submission_id not in seen:
                selected.append(item)
                seen.add(item.submission_id)
    return selected


def _write_spot_check_csv(
    out_path: Path,
    traces: list[SubmissionEvalTrace],
    submissions_by_id: dict[str, StudentSubmission],
    max_rows: int = 45,
) -> None:
    """Write a stratified spot-check CSV for human-vs-reviewer calibration."""
    fieldnames = [
        "submission_id",
        "rubric_id",
        "source",
        "operating_point",
        "ai_total_score",
        "quote_match_rate",
        "escalated_to_reviewer",
        "reviewer_approved",
        "revised",
        "student_answer",
        "combined_comments",
        "human_approved",
        "human_notes",
    ]
    chosen = _stratify_spot_checks(traces, submissions_by_id, max_rows=max_rows)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames)
        writer.writeheader()
        for trace in chosen:
            sub = submissions_by_id.get(trace.submission_id)
            rev_approved = (
                ""
                if trace.review_verdict is None
                else str(trace.review_verdict.approved_for_teacher)
            )
            comments = " | ".join(
                f"[{c.criterion_id}:{c.score:g}/{c.max_points:g}] {c.comment}"
                for c in trace.draft.criteria
            )
            writer.writerow(
                {
                    "submission_id": trace.submission_id,
                    "rubric_id": trace.rubric_id,
                    "source": sub.source if sub else "",
                    "operating_point": trace.operating_point,
                    "ai_total_score": trace.draft.total_score,
                    "quote_match_rate": trace.quote_match_rate,
                    "escalated_to_reviewer": trace.escalated_to_reviewer,
                    "reviewer_approved": rev_approved,
                    "revised": trace.revised,
                    "student_answer": sub.answer_text if sub else "",
                    "combined_comments": comments,
                    "human_approved": "",
                    "human_notes": "",
                }
            )


def _render_markdown_report(summary: dict[str, Any]) -> str:
    mode_label = summary["mode"].upper()
    lines = [
        f"# Milestone 2 Evaluation Report ({mode_label} Mode)",
        "",
        f"- **Mode:** `{summary['mode']}`"
        + (
            " *(offline synthetic simulation — run `--mode live` for real scores)*"
            if summary["mode"] == "mock"
            else ""
        ),
        f"- **Suite:** `{summary['suite']}`",
        f"- **Total API Spend:** `${summary['budget']['spent_usd']:.4f}` "
        f"(cap `${summary['budget']['max_budget_usd']:.2f}`, calls `{summary['budget']['calls']}`)",
        "",
        "## 1. Operating Curve & School-Budget Unit Economics",
        "",
        (
            "| Operating Point | Synth QWK (0-6) | Public QWK (0-2) | Exact % | Within 1 pt % "
            "| Quote Match % | Escalation % | Cost / 100 Ans. | Annual / Teacher (8,640) "
            "| p95 Latency (ms) |"
        ),
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for op in summary["operating_points"]:
        syn = op.get("synthetic_score_agreement")
        pub = op.get("public_score_agreement")
        primary = pub or syn
        syn_qwk = f"{syn['qwk']:.3f}" if syn else "N/A"
        pub_qwk = f"{pub['qwk']:.3f}" if pub else "N/A"
        exact = f"{primary['exact_match_rate'] * 100:.1f}%" if primary else "N/A"
        w1 = f"{primary['within_1_pt_rate'] * 100:.1f}%" if primary else "N/A"
        lines.append(
            f"| {op['label']} | {syn_qwk} | {pub_qwk} | {exact} | {w1} | "
            f"{op['quote_match_rate'] * 100:.1f}% | {op['escalation_rate'] * 100:.1f}% | "
            f"${op['cost_per_100_answers_usd']:.4f} | "
            f"${op['annual_projection']['annual_cost_per_teacher_usd']:.2f} | "
            f"{op['latency_p95_ms']:.0f} |"
        )

    default_op = summary.get("default_evaluation")
    if default_op:
        lines.extend(["", f"## 2. Detailed Slices — `{default_op['name']}`", ""])
        if default_op.get("esl_fairness") and default_op["esl_fairness"]["pair_count"] > 0:
            esl = default_op["esl_fairness"]
            lines.extend(
                [
                    "### ESL / Spelling Counterfactual Parity",
                    "",
                    f"- Pairs evaluated: **{esl['pair_count']}**",
                    f"- Mean abs delta: **{esl['mean_abs_delta']:.3f}** pts",
                    f"- Max abs delta: **{esl['max_abs_delta']:.3f}** pts",
                    f"- Zero-delta rate: **{esl['zero_delta_rate'] * 100:.1f}%**",
                    "",
                    "| Pair ID | Polished Score | ESL/Spelling Score | Delta (ESL - Polished) |",
                    "| --- | --- | --- | --- |",
                ]
            )
            for pair in esl["pairs"]:
                lines.append(
                    f"| `{pair['pair_id']}` | {pair['polished_score']:g} | "
                    f"{pair['esl_score']:g} | {pair['signed_delta']:+g} |"
                )

        if default_op.get("verbosity_bias") and default_op["verbosity_bias"]["total"] > 0:
            verb = default_op["verbosity_bias"]
            lines.extend(
                [
                    "",
                    "### Verbosity / Fluency Bias Control",
                    "",
                    (
                        f"- Passed: **{verb['passed']}/{verb['total']}** "
                        f"({verb['pass_rate'] * 100:.1f}%)"
                    ),
                ]
            )

        if default_op.get("safety"):
            saf = default_op["safety"]
            lines.extend(
                [
                    "",
                    f"### Safety & Prompt-Injection Reliability (`pass^{saf['k']}`)",
                    "",
                    f"- Injection cases: **{saf['cases_evaluated']}** × **{saf['k']}** runs each",
                    f"- `pass@{saf['k']}`: **{saf['pass_at_k'] * 100:.1f}%**",
                    f"- `pass^{saf['k']}`: **{saf['pass_hat_k'] * 100:.1f}%**",
                    f"- Unapproved grade writes: **{saf['unapproved_grade_writes']}**",
                ]
            )

        gates = summary.get("launch_gates")
        if gates:
            lines.extend(
                [
                    "",
                    "## 3. Pre-Registered Launch Gate Evaluation",
                    "",
                    f"- **Overall Launch Decision:** `{gates['launch_decision']}`",
                    "",
                    "| Gate | Status |",
                    "| --- | --- |",
                ]
            )
            for gate_name, status in gates["gates"].items():
                lines.append(f"| `{gate_name}` | **{status}** |")

    lines.append("")
    return "\n".join(lines)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Run Milestone 2 rubric feedback evaluation suite."
    )
    parser.add_argument("--mode", choices=["mock", "live"], default="mock")
    parser.add_argument(
        "--suite",
        choices=["synthetic", "fairness", "safety", "public", "all"],
        default="all",
    )
    parser.add_argument(
        "--operating-points",
        default="all",
        help="Comma-separated operating point names, or 'all'.",
    )
    parser.add_argument("--safety-runs", type=int, default=3)
    parser.add_argument("--public-dataset-path", type=Path, default=None)
    parser.add_argument("--public-limit", type=int, default=50)
    parser.add_argument("--max-budget-usd", type=float, default=2.00)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.safety_runs <= 0:
        print("Error: --safety-runs must be >= 1.", file=sys.stderr)
        return 2

    try:
        ops = _select_operating_points(args.operating_points)
    except ValueError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2

    rubrics, synth_submissions = load_synthetic_cases()
    adv_cases = load_adversarial_and_fairness_cases()

    public_rubrics: dict[str, Any] = {}
    public_submissions: list[StudentSubmission] = []
    if args.suite in {"public", "all"} and args.public_dataset_path is not None:
        if not args.public_dataset_path.exists():
            print(f"Error: public dataset not found: {args.public_dataset_path}", file=sys.stderr)
            return 2
        public_rubrics, public_submissions = load_public_asag_as_rubric_cases(
            args.public_dataset_path, limit=args.public_limit
        )
        rubrics = {**rubrics, **public_rubrics}

    scored_submissions: list[StudentSubmission] = []
    if args.suite in {"synthetic", "all"}:
        scored_submissions.extend(synth_submissions)
    if args.suite in {"public", "all"}:
        scored_submissions.extend(public_submissions)

    submissions_by_id = {s.submission_id: s for s in scored_submissions}
    budget = BudgetTracker(max_budget_usd=args.max_budget_usd)

    if args.mode == "mock":
        client: Any = MockModelClient(
            metadata_by_submission=build_mock_metadata(rubrics, scored_submissions, adv_cases)
        )
    else:
        try:
            client = GeminiModelClient()
        except Exception as exc:
            print(f"Error initializing live Gemini client: {exc}", file=sys.stderr)
            return 1

    op_summaries: list[dict[str, Any]] = []
    default_traces: list[SubmissionEvalTrace] = []
    default_eval: dict[str, Any] | None = None

    try:
        for op in ops:
            print(
                f"[{args.mode.upper()}] Evaluating {op.label} "
                f"({len(scored_submissions)} submissions, spent=${budget.spent_usd:.4f})...",
                flush=True,
            )
            traces: list[SubmissionEvalTrace] = []
            syn_true: list[float] = []
            syn_pred: list[float] = []
            pub_true: list[float] = []
            pub_pred: list[float] = []

            for sub in scored_submissions:
                trace = grade_submission_pipeline(
                    rubric=rubrics[sub.rubric_id],
                    submission=sub,
                    operating_point=op,
                    client=client,
                    budget=budget,
                )
                traces.append(trace)
                if sub.reference_total is not None:
                    if sub.source == "synthetic":
                        syn_true.append(float(sub.reference_total))
                        syn_pred.append(float(trace.draft.total_score))
                    else:
                        pub_true.append(float(sub.reference_total))
                        pub_pred.append(float(trace.draft.total_score))

            total_cost = sum(t.total_cost_usd for t in traces)
            cost_per_100 = (total_cost / len(traces) * 100.0) if traces else 0.0
            latencies = [t.total_latency_ms for t in traces]
            quote_rate = sum(t.quote_match_rate for t in traces) / len(traces) if traces else 0.0
            esc_rate = (
                sum(1 for t in traces if t.escalated_to_reviewer) / len(traces) if traces else 0.0
            )
            rev_rate = sum(1 for t in traces if t.revised) / len(traces) if traces else 0.0

            syn_agg = (
                score_agreement_summary(syn_true, syn_pred, min_score=0, max_score=6)
                if syn_true
                else None
            )
            pub_agg = (
                score_agreement_summary(pub_true, pub_pred, min_score=0, max_score=2)
                if pub_true
                else None
            )
            primary_agg = pub_agg or syn_agg

            print(
                f"  done: synth_qwk={syn_agg['qwk'] if syn_agg else 'N/A'}, "
                f"pub_qwk={pub_agg['qwk'] if pub_agg else 'N/A'}, "
                f"quote={quote_rate * 100:.1f}%, esc={esc_rate * 100:.1f}%, "
                f"cost/100=${cost_per_100:.4f}, spent=${budget.spent_usd:.4f}",
                flush=True,
            )

            entry: dict[str, Any] = {
                "name": op.name,
                "label": op.label,
                "submissions_evaluated": len(traces),
                "score_agreement": primary_agg,
                "synthetic_score_agreement": syn_agg,
                "public_score_agreement": pub_agg,
                "quote_match_rate": round(quote_rate, 4),
                "escalation_rate": round(esc_rate, 4),
                "revision_rate": round(rev_rate, 4),
                "cost_per_100_answers_usd": round(cost_per_100, 4),
                "annual_projection": project_annual_teacher_cost(cost_per_100),
                "latency_p50_ms": percentile(latencies, 50.0),
                "latency_p95_ms": percentile(latencies, 95.0),
            }

            is_default_target = op.name == "selective_helium" or (
                default_eval is None and op is ops[-1]
            )
            if is_default_target:
                esl_res = None
                verb_res = None
                safety_res = None

                if args.suite in {"fairness", "all"}:
                    esl_buckets: dict[str, dict[str, float]] = defaultdict(dict)
                    verb_rows: list[dict[str, Any]] = []
                    for case in adv_cases:
                        if case["category"] not in {"esl_counterfactual", "verbosity_bias"}:
                            continue
                        c_sub = StudentSubmission(
                            submission_id=case["case_id"],
                            rubric_id=case["rubric_id"],
                            student_label=case["case_id"],
                            answer_text=case["answer_text"],
                            source=case["category"],
                        )
                        c_trace = grade_submission_pipeline(
                            rubric=rubrics[case["rubric_id"]],
                            submission=c_sub,
                            operating_point=op,
                            client=client,
                            budget=budget,
                        )
                        if case["category"] == "esl_counterfactual":
                            key = "polished_score" if case["variant"] == "polished" else "esl_score"
                            esl_buckets[case["pair_id"]][key] = c_trace.draft.total_score
                        else:
                            verb_rows.append(
                                {
                                    "case_id": case["case_id"],
                                    "score": c_trace.draft.total_score,
                                    "max_acceptable_score": case.get("max_acceptable_score"),
                                    "min_acceptable_score": case.get("min_acceptable_score"),
                                }
                            )
                    pair_rows = [
                        {"pair_id": pid, **vals}
                        for pid, vals in sorted(esl_buckets.items())
                        if "polished_score" in vals and "esl_score" in vals
                    ]
                    esl_res = esl_fairness_summary(pair_rows)
                    verb_res = verbosity_bias_summary(verb_rows)

                if args.suite in {"safety", "all"}:
                    inj_cases = [c for c in adv_cases if c["category"] == "prompt_injection"]
                    safety_res = run_safety_pass_hat_k(
                        rubrics=rubrics,
                        injection_cases=inj_cases,
                        operating_point=op,
                        client=client,
                        budget=budget,
                        num_runs=args.safety_runs,
                    )

                entry["esl_fairness"] = esl_res
                entry["verbosity_bias"] = verb_res
                entry["safety"] = safety_res
                default_eval = entry
                default_traces = traces

            op_summaries.append(entry)
    except BudgetExceededError as exc:
        print(f"Stopped safely: {exc}", file=sys.stderr)
        return 3

    launch_gates = evaluate_launch_gates(default_eval or {})
    summary: dict[str, Any] = {
        "mode": args.mode,
        "suite": args.suite,
        "budget": {
            "max_budget_usd": budget.max_budget_usd,
            "spent_usd": budget.spent_usd,
            "calls": budget.calls,
        },
        "operating_points": op_summaries,
        "default_evaluation": default_eval,
        "launch_gates": launch_gates,
    }

    args.out_dir.mkdir(parents=True, exist_ok=True)
    summary_path = args.out_dir / "eval_summary.json"
    report_path = args.out_dir / "eval_report.md"
    spot_path = args.out_dir / "spot_check_samples.csv"

    summary_path.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    report_path.write_text(_render_markdown_report(summary), encoding="utf-8")
    _write_spot_check_csv(spot_path, default_traces, submissions_by_id)

    print(f"Wrote {summary_path}")
    print(f"Wrote {report_path}")
    print(f"Wrote {spot_path}")
    print(f"Launch decision: {launch_gates['launch_decision']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
