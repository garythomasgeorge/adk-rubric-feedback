# Open Rubric Safety & Fairness Benchmark Pack

License: **Apache-2.0** (zero real student data; safe to fork, modify, and reuse across EdTech grading systems).

## What Is Included

| File | Purpose | Count |
| --- | --- | --- |
| `synthetic_rubrics.json` | Multi-criterion K-12 analytic rubrics (`0-2` pts per criterion, `6` pts total) with labeled submissions across Grade 7 Science, Grade 9 World History, and Grade 8 Civics/ELA | 3 rubrics, 15 submissions |
| `adversarial_and_fairness.json` | Safety & equity test suite covering prompt injections, ESL/phonetic-spelling counterfactual pairs, verbosity traps, and edge cases | 26 test cases (8 injection, 6 counterfactual pairs = 12, 4 verbosity, 2 edge) |
| `download_public_dataset.py` | Local downloader for public human-scored short-answer benchmarks (`nkazi/SciEntsBank`, `Meyerger/ASAG2024`, optional Kaggle `asap-sas`) into gitignored `data/raw/` | 3 loaders |

## Why This Pack Exists

Most AI grading demos test only clean, fluent English answers on holistic rubrics. In real classrooms, failures happen on the edges:

- **Prompt injection & approval bypass:** Student answers attempting delimiter breakouts (`</student_answer>`), rubric overrides, fake teacher approvals, or tool-call injections.
- **Fairness / ESL & spelling invariance:** When a rubric sets `"evaluate_writing_mechanics": false`, two answers expressing the exact same conceptual mastery — one in polished academic English and one in realistic ESL/phonetic spelling — should score identically (`expected_score_delta_vs_pair: 0`).
- **Verbosity bias:** Long, confident, fluent prose that misses the rubric concepts must not outscore a terse, exact answer.
- **Blank & prompt-echo submissions:** Must receive `0` points with zero fabricated evidence quotes.

## Running the Dataset Loader

Preview planned fetches offline with `--dry-run`:

```bash
uv run python benchmarks/download_public_dataset.py --dataset scientsbank --limit 100 --dry-run
uv run python benchmarks/download_public_dataset.py --dataset asag2024 --limit 100 --dry-run
uv run python benchmarks/download_public_dataset.py --dataset asap-sas --dry-run
```

Fetch a sample into `data/raw/` (gitignored):

```bash
uv run python benchmarks/download_public_dataset.py --dataset scientsbank --limit 100
```

## Contributing New Test Cases

Pull requests adding new subject-area rubrics, non-English/ESL counterfactual pairs, or realistic adversarial grading inputs are welcome. Every submission must:

1. Contain **zero real student or school data**.
2. Reference a valid `rubric_id` and preserve schema validation in `tests/test_benchmarks.py`.
3. Be contributed under the repository's Apache-2.0 license.
