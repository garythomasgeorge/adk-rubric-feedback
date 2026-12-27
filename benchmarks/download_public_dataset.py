"""Download and normalize public human-scored short-answer datasets into JSONL.

Datasets supported:
  - scientsbank: nkazi/SciEntsBank on Hugging Face (zero login, balanced stratified sampling)
  - asag2024:    Meyerger/ASAG2024 on Hugging Face (zero login, API fetch)
  - asap-sas:    Kaggle ASAP Short Answer Scoring (requires Kaggle CLI auth; never committed)

Raw outputs are written under data/raw/ (gitignored) so third-party datasets are never
redistributed inside this repository.
"""

from __future__ import annotations

import argparse
import json
import random
import sys
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT_DIR = REPO_ROOT / "data" / "raw"

HF_DATASETS_SERVER = "https://datasets-server.huggingface.co/rows"

DATASET_REGISTRY: dict[str, dict[str, str]] = {
    "scientsbank": {
        "hf_dataset": "nkazi/SciEntsBank",
        "config": "default",
        "split": "test_ua",
        "output_file": "scientsbank_sample.jsonl",
        "license_note": "Verify upstream academic attribution requirements before redistributing.",
    },
    "asag2024": {
        "hf_dataset": "Meyerger/ASAG2024",
        "config": "default",
        "split": "train",
        "output_file": "asag2024_sample.jsonl",
        "license_note": "Meta-benchmark combining 7 ASAG corpora; review source dataset terms.",
    },
    "asap-sas": {
        "competition": "asap-sas",
        "output_file": "asap_sas_sample.jsonl",
        "license_note": (
            "Kaggle competition rules restrict redistribution. Run locally with your own "
            "Kaggle API token; never commit downloaded files."
        ),
    },
}

_SCIENTSBANK_DEFAULT_LABELS = [
    "correct",
    "contradictory",
    "partially_correct_incomplete",
    "irrelevant",
    "non_domain",
]


def build_hf_rows_url(dataset: str, config: str, split: str, offset: int, length: int) -> str:
    """Construct the Hugging Face Datasets Server paginated rows URL."""
    query = urllib.parse.urlencode(
        {
            "dataset": dataset,
            "config": config,
            "split": split,
            "offset": offset,
            "length": length,
        }
    )
    return f"{HF_DATASETS_SERVER}?{query}"


def _extract_label_names(payload: dict[str, Any], column_name: str = "label") -> list[str] | None:
    """Extract Hugging Face ClassLabel string names from response features metadata."""
    for feat in payload.get("features") or []:
        if feat.get("name") == column_name:
            ftype = feat.get("type") or {}
            names = ftype.get("names")
            if isinstance(names, list) and names:
                return [str(n) for n in names]
    return None


def _decode_label(raw_label: Any, label_names: list[str] | None) -> Any:
    if isinstance(raw_label, int) and not isinstance(raw_label, bool) and label_names:
        if 0 <= raw_label < len(label_names):
            return label_names[raw_label]
    return raw_label


def normalize_hf_row(
    dataset_key: str,
    row: dict[str, Any],
    idx: int,
    label_names: list[str] | None = None,
) -> dict[str, Any]:
    """Map heterogeneous HF ASAG rows into a common JSONL schema with string ClassLabels."""
    if dataset_key == "scientsbank":
        names = label_names or _SCIENTSBANK_DEFAULT_LABELS
        return {
            "id": str(row.get("id", f"scientsbank_{idx}")),
            "dataset": "scientsbank",
            "prompt": str(row.get("question", "")),
            "reference_answer": str(row.get("reference_answer", "")),
            "student_answer": str(row.get("student_answer", "")),
            "human_label": _decode_label(row.get("label"), names),
        }
    return {
        "id": str(row.get("id", f"asag2024_{idx}")),
        "dataset": "asag2024",
        "prompt": str(row.get("question", "")),
        "reference_answer": str(row.get("reference_answer", "")),
        "student_answer": str(row.get("provided_answer", row.get("student_answer", ""))),
        "human_label": row.get("grade", row.get("normalized_grade")),
    }


def _scientsbank_bucket(label: Any) -> str:
    label_str = str(label).strip().lower()
    if label_str == "correct":
        return "correct"
    if "partial" in label_str:
        return "partial"
    return "incorrect"


def _stratified_select_scientsbank(
    rows: list[dict[str, Any]],
    limit: int,
    seed: int = 42,
) -> list[dict[str, Any]]:
    """Select a deterministic balanced sample across correct / partial / incorrect buckets."""
    buckets: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        buckets[_scientsbank_bucket(row.get("human_label"))].append(row)

    rng = random.Random(seed)
    for bucket_rows in buckets.values():
        rng.shuffle(bucket_rows)

    selected: list[dict[str, Any]] = []
    bucket_order = ["correct", "partial", "incorrect"]
    idx = 0
    while len(selected) < limit:
        added_any = False
        for key in bucket_order:
            if len(selected) >= limit:
                break
            pool = buckets[key]
            if idx < len(pool):
                selected.append(pool[idx])
                added_any = True
        if not added_any:
            break
        idx += 1
    return selected


def download_hf_dataset(
    dataset_key: str,
    limit: int,
    out_dir: Path,
    dry_run: bool,
) -> Path:
    """Fetch a bounded sample from Hugging Face Datasets Server and write JSONL."""
    meta = DATASET_REGISTRY[dataset_key]
    out_path = out_dir / meta["output_file"]
    url = build_hf_rows_url(
        dataset=meta["hf_dataset"],
        config=meta["config"],
        split=meta["split"],
        offset=0,
        length=min(limit, 100),
    )

    if dry_run:
        print(f"[DRY RUN] Would fetch: {url}")
        if dataset_key == "scientsbank":
            pool_target = max(limit * 6, 300)
            print(
                f"[DRY RUN] Would pool up to {pool_target} rows and write a balanced "
                f"{limit}-row sample to: {out_path}"
            )
        else:
            print(f"[DRY RUN] Would write up to {limit} rows to: {out_path}")
        print(f"[LICENSE] {meta['license_note']}")
        return out_path

    out_dir.mkdir(parents=True, exist_ok=True)
    fetch_target = max(limit * 6, 300) if dataset_key == "scientsbank" else limit
    collected: list[dict[str, Any]] = []
    offset = 0
    page_size = 100
    label_names: list[str] | None = None

    while len(collected) < fetch_target:
        batch_len = min(page_size, fetch_target - len(collected))
        page_url = build_hf_rows_url(
            dataset=meta["hf_dataset"],
            config=meta["config"],
            split=meta["split"],
            offset=offset,
            length=batch_len,
        )
        try:
            with urllib.request.urlopen(page_url, timeout=30) as resp:  # noqa: S310
                payload = json.loads(resp.read().decode("utf-8"))
        except urllib.error.URLError as exc:
            raise RuntimeError(f"Failed to fetch {page_url}: {exc}") from exc

        if label_names is None:
            label_names = _extract_label_names(payload, "label")

        items = payload.get("rows") or []
        if not items:
            break
        for item in items:
            raw_row = item.get("row", {})
            normalized = normalize_hf_row(dataset_key, raw_row, len(collected), label_names)
            collected.append(normalized)
        offset += len(items)
        if len(items) < batch_len:
            break

    final_rows = (
        _stratified_select_scientsbank(collected, limit=limit, seed=42)
        if dataset_key == "scientsbank"
        else collected[:limit]
    )

    with out_path.open("w", encoding="utf-8") as fh:
        for row in final_rows:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")

    print(f"Wrote {len(final_rows)} normalized rows to {out_path} (pooled {len(collected)} rows)")
    return out_path


def print_asap_sas_instructions(out_dir: Path, dry_run: bool) -> Path:
    """Print manual Kaggle ASAP-SAS download steps (keeps competition data out of git)."""
    meta = DATASET_REGISTRY["asap-sas"]
    out_path = out_dir / meta["output_file"]
    prefix = "[DRY RUN] " if dry_run else ""
    print(f"{prefix}Kaggle ASAP-SAS requires your own Kaggle account & API token:")
    print("  1. Accept the competition rules at https://www.kaggle.com/c/asap-sas/rules")
    print(f"  2. Run: kaggle competitions download -c asap-sas -p {out_dir}")
    print(f"  3. Target normalized output path: {out_path}")
    print(f"[LICENSE] {meta['license_note']}")
    return out_path


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Download public human-scored short-answer datasets to data/raw/."
    )
    parser.add_argument(
        "--dataset",
        choices=sorted(DATASET_REGISTRY.keys()),
        default="scientsbank",
        help="Dataset loader to run (default: scientsbank).",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=100,
        help="Maximum number of rows to fetch for Hugging Face datasets (default: 100).",
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=DEFAULT_OUT_DIR,
        help="Output directory for raw/normalized JSONL files (default: data/raw).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Print planned requests and license notes without making network calls.",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.limit <= 0:
        print("Error: --limit must be a positive integer.", file=sys.stderr)
        return 2

    if args.dataset == "asap-sas":
        print_asap_sas_instructions(out_dir=args.out_dir, dry_run=args.dry_run)
        return 0

    try:
        download_hf_dataset(
            dataset_key=args.dataset,
            limit=args.limit,
            out_dir=args.out_dir,
            dry_run=args.dry_run,
        )
    except RuntimeError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
