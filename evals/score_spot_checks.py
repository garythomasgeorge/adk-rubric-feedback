"""Score completed human spot-check CSV rows against Reviewer agent verdicts."""

from __future__ import annotations

import argparse
import csv
import json
import sys
from pathlib import Path

from evals.metrics import reviewer_calibration_summary


def _parse_bool(raw: str) -> bool | None:
    val = raw.strip().lower()
    if val in {"true", "1", "yes", "y", "pass", "approve", "approved"}:
        return True
    if val in {"false", "0", "no", "n", "fail", "reject", "rejected"}:
        return False
    return None


def score_spot_check_csv(csv_path: Path) -> dict[str, object]:
    """Read labeled rows and score full selective pipeline plus escalated-only verdicts.

    For selective routing CSVs where non-escalated rows (`escalated_to_reviewer=False`)
    leave `reviewer_approved` blank, the pipeline's pre-teacher decision is treated as
    approved (`True`). Rows missing `reviewer_approved` without an explicit
    `escalated_to_reviewer=False` flag are skipped for backward compatibility.
    """
    paired: list[dict[str, bool]] = []
    escalated_paired: list[dict[str, bool]] = []
    with csv_path.open("r", encoding="utf-8", newline="") as fh:
        reader = csv.DictReader(fh)
        for row in reader:
            hum = _parse_bool(str(row.get("human_approved", "")))
            if hum is None:
                continue
            rev = _parse_bool(str(row.get("reviewer_approved", "")))
            esc = _parse_bool(str(row.get("escalated_to_reviewer", "")))
            if rev is not None:
                item = {"reviewer_approved": rev, "human_approved": hum}
                paired.append(item)
                if esc is True:
                    escalated_paired.append(item)
            elif esc is False:
                paired.append({"reviewer_approved": True, "human_approved": hum})

    summary: dict[str, object] = dict(reviewer_calibration_summary(paired))
    summary["escalated_only"] = reviewer_calibration_summary(escalated_paired)
    return summary


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Compute human-vs-reviewer calibration metrics from spot_check_samples.csv."
    )
    parser.add_argument("--csv", type=Path, required=True, help="Path to spot-check CSV file.")
    parser.add_argument("--json", action="store_true", help="Emit JSON instead of Markdown.")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if not args.csv.exists():
        print(f"Error: CSV file not found: {args.csv}", file=sys.stderr)
        return 2

    metrics = score_spot_check_csv(args.csv)
    if args.json:
        print(json.dumps(metrics, indent=2))
        return 0

    print("## Human vs. Reviewer Calibration Summary")
    print("")
    if metrics["n"] == 0:
        print("No completed rows found (populate `human_approved` on sampled rows).")
        return 0

    print("| Metric | Value |")
    print("| --- | --- |")
    print(f"| Samples (`n`) | {metrics['n']} |")
    print(f"| Agreement Rate | {float(metrics['agreement_rate']) * 100:.1f}% |")
    print(f"| Precision | {float(metrics['precision']) * 100:.1f}% |")
    print(f"| Recall | {float(metrics['recall']) * 100:.1f}% |")
    print(f"| False-Accept Rate | {float(metrics['false_accept_rate']) * 100:.1f}% |")
    print(f"| Cohen's Kappa | {float(metrics['cohens_kappa']):.3f} |")
    print(
        "| Confusion (TP/FP/TN/FN) | "
        f"{metrics['tp']}/{metrics['fp']}/{metrics['tn']}/{metrics['fn']} |"
    )

    escalated = metrics.get("escalated_only")
    if isinstance(escalated, dict) and escalated.get("n", 0) > 0 and escalated["n"] != metrics["n"]:
        print("")
        print(
            f"**Escalated-only judge subset (`n={escalated['n']}`):** "
            f"Agreement `{float(escalated['agreement_rate']) * 100:.1f}%`, "
            f"Precision `{float(escalated['precision']) * 100:.1f}%`, "
            f"Recall `{float(escalated['recall']) * 100:.1f}%`, "
            f"False-Accept `{float(escalated['false_accept_rate']) * 100:.1f}%`, "
            f"Cohen's Kappa `{float(escalated['cohens_kappa']):.3f}` "
            f"(TP/FP/TN/FN: {escalated['tp']}/{escalated['fp']}/"
            f"{escalated['tn']}/{escalated['fn']})."
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
