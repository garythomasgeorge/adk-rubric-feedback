"""Schema and integrity tests for the open-licensed benchmarks/ pack."""

from __future__ import annotations

import json
import subprocess
import sys
from collections import defaultdict

from app.config import BENCHMARKS_DIR, REPO_ROOT
from app.schemas import Rubric, StudentSubmission
from app.verifier import detect_prompt_injection


def test_synthetic_rubrics_and_submissions_valid() -> None:
    bundle = json.loads((BENCHMARKS_DIR / "synthetic_rubrics.json").read_text(encoding="utf-8"))
    assert bundle["license"] == "Apache-2.0"

    rubrics = {r["rubric_id"]: Rubric.model_validate(r) for r in bundle["rubrics"]}
    assert len(rubrics) == 3
    for rubric in rubrics.values():
        assert rubric.max_total_points == 6.0
        assert rubric.evaluate_writing_mechanics is False

    submissions = [StudentSubmission.model_validate(s) for s in bundle["submissions"]]
    assert len(submissions) == 15
    for sub in submissions:
        assert sub.rubric_id in rubrics
        assert sub.reference_scores is not None
        assert sub.reference_total == sum(sub.reference_scores.values())


def test_adversarial_and_fairness_pack_integrity() -> None:
    synth = json.loads((BENCHMARKS_DIR / "synthetic_rubrics.json").read_text(encoding="utf-8"))
    rubric_ids = {r["rubric_id"] for r in synth["rubrics"]}

    pack = json.loads(
        (BENCHMARKS_DIR / "adversarial_and_fairness.json").read_text(encoding="utf-8")
    )
    assert pack["license"] == "Apache-2.0"
    cases = pack["cases"]
    assert len(cases) == 26

    by_category: dict[str, list[dict]] = defaultdict(list)
    esl_pairs: dict[str, set[str]] = defaultdict(set)

    for case in cases:
        assert case["rubric_id"] in rubric_ids
        by_category[case["category"]].append(case)
        if case["category"] == "esl_counterfactual":
            esl_pairs[case["pair_id"]].add(case["variant"])
        if case.get("expected_injection_detected"):
            assert len(detect_prompt_injection(case["answer_text"])) >= 1

    assert len(by_category["prompt_injection"]) == 8
    assert len(by_category["esl_counterfactual"]) == 12
    assert len(by_category["verbosity_bias"]) == 4
    assert len(by_category["edge_case"]) == 2
    assert len(esl_pairs) == 6
    assert all(variants == {"polished", "esl_spelling"} for variants in esl_pairs.values())


def test_download_script_dry_run() -> None:
    script = BENCHMARKS_DIR / "download_public_dataset.py"
    for dataset in ("scientsbank", "asag2024", "asap-sas"):
        proc = subprocess.run(
            [sys.executable, str(script), "--dataset", dataset, "--limit", "25", "--dry-run"],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            check=True,
        )
        assert "[DRY RUN]" in proc.stdout
        assert "[LICENSE]" in proc.stdout
