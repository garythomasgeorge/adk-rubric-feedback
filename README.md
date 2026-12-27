# Rubric Feedback Agent

An open-source, human-in-the-loop short-answer rubric feedback reference architecture and launch-readiness evaluation harness built with **Google ADK (Python 2.x)**.

Teachers spend hours writing rubric-based feedback, but schools rightly reject black-box auto-graders. This repository demonstrates how to design, guard, and measure a grading assistant where **scores stay grounded in rubric criteria and verbatim student quotes**, **deterministic code enforces human approval**, and **real unit economics and fairness metrics govern whether it is ready to ship**.

```mermaid
flowchart LR
    In["Forms / CSV / Classroom"] --> G["Grader (gemini-3.5-flash-lite)"]
    G --> V["Layer 1 Verifier (Python, $0)"]
    V -->|"Flagged / Low Confidence"| R["Reviewer (gemini-helium)"]
    V -->|"Clean + High Confidence"| Gate["Layer 4 Code-Enforced Approval Gate"]
    R -->|"Pass (or 1 Revision)"| Gate
    Gate -->|"Explicit Teacher Turn"| Push["draftGrade ONLY (Never Returned)"]
```

## Product & Architecture Documentation

- **[Product Requirements Document (`docs/PRD.md`)](docs/PRD.md):** Problem framing, late-2026 market comparison (Gemini in Classroom vs. third-party SaaS vs. open-source pilot harness), teacher sequence diagram, anti-automation-bias UX, and GTM roadmap.
- **[System & Safety Architecture (`docs/ARCHITECTURE.md`)](docs/ARCHITECTURE.md):** Dual-mode architecture (Lite Apps Script vs. Agent ADK Cloud Run), safety state diagram, privacy/data-path guarantees, and ADRs.
- **[Evaluation & Calibration Strategy (`docs/EVALUATION.md`)](docs/EVALUATION.md):** 5-point operating curve runner, QWK calibration, ESL/verbosity slices, `pass^3` ADK safety evalset, and human spot-check workflow.
- **[Launch Readiness Review (`docs/LAUNCH_READINESS.md`)](docs/LAUNCH_READINESS.md):** Pre-registered Ship / Hold / No-Ship gates, 5-point Flash/Helium/Neon cost-quality operating curve, and school-budget unit economics.
- **[Open Safety & Fairness Benchmark Pack (`benchmarks/README.md`)](benchmarks/README.md):** Apache-2.0 synthetic multi-criterion rubrics, prompt-injection cases, ESL/spelling counterfactual pairs, verbosity traps, and public ASAG dataset downloader.
- **[Google Sheets & Apps Script Teacher Guide (`sheets/README.md`)](sheets/README.md):** 3-step install, Forms/CSV quickstart, optional Classroom `draftGrade` test guide, paid-tier privacy notice, and Workspace Admin Console trust steps.

## Setup

### Prerequisites

- Python `3.11+`
- [`uv`](https://docs.astral.sh/uv/) package manager
- A **paid Gemini API key** or **Vertex AI** project for live runs (offline tests require no key)

> **Student Data & Privacy Notice:** Never use the free tier of the Gemini API with real student work, because free-tier submissions may be used by Google to improve products. Student work flows only between the school's Google account and the school's own paid Gemini/Vertex AI project — this repository hosts no backend and sees zero student data.

### Installation

```bash
uv sync --dev
cp .env.example .env
# Edit .env and set GOOGLE_API_KEY (or Vertex AI env vars) for live runs
```

### Default Models (December 2026, Configurable via `.env`)

| Role | Env Var | Default Model ID | Paid Price (per 1M in / out) |
| --- | --- | --- | --- |
| Grader (high volume) | `GRADER_MODEL` | `gemini-3.5-flash-lite` | $0.30 / $2.50 |
| Reviewer (selective judge) | `REVIEWER_MODEL` | `gemini-helium` | $1.50 / $7.50 |
| Class Re-teach Digest | `DIGEST_MODEL` | `gemini-helium` | $1.50 / $7.50 |
| Optional frontier eval tier | `REVIEWER_MODEL` | `gemini-4-neon` | $3.00 / $15.00 |

## Run & Quickstart

### 1. Run Offline Unit Tests & Lint Checks (No API Key Required)

```bash
uv run pytest -v
uv run ruff check .
uv run ruff format --check .
uv run python sheets/sync_spec.py --check
node --test sheets/tests/verifier.test.mjs
```

### 2. Preview the Public Human-Scored Dataset Loader

```bash
uv run python benchmarks/download_public_dataset.py --dataset scientsbank --limit 100 --dry-run
uv run python benchmarks/download_public_dataset.py --dataset asag2024 --limit 100 --dry-run
uv run python benchmarks/download_public_dataset.py --dataset asap-sas --dry-run
```

### 3. Run the Evaluation Harness (Offline Mock or Live Budget-Capped)

```bash
# Offline end-to-end mock verification (writes eval_summary.json, eval_report.md, spot_check_samples.csv)
uv run python -m evals.run_eval --mode mock --suite all --out-dir evals/results

# Live Gemini API run (requires paid GEMINI_API_KEY or GOOGLE_API_KEY)
uv run python -m evals.run_eval --mode live --suite all --public-dataset-path data/raw/scientsbank_sample.jsonl --public-limit 50 --max-budget-usd 2.00 --out-dir evals/results

# Live ADK 2.17 multi-turn safety eval via InMemoryRunner (pass^3, no extra deps)
uv run python -m evals.run_adk_safety_eval --num-runs 3 --out evals/results/adk_safety_results.json

# ADK CLI eval runner (requires optional google-adk[eval] extras)
uv run adk eval app evals/adk_evalset/approval_safety.evalset.json --config_file_path evals/adk_evalset/eval_config.json --print_detailed_results
```

### 4. Run the ADK Agent Interactively (Requires Paid `GEMINI_API_KEY` or `GOOGLE_API_KEY`)

```bash
uv run adk web .
```

Try asking the coordinator:
- `"List available sample rubrics"`
- `"Load sci7_photosynthesis and draft feedback for sci7_01"`
- After reviewing the evidence-first Review Card: `"approve sci7_01"` (or `"No, do not approve sci7_01"` to verify the code gate blocks approval).

## Live Benchmark Highlights (2026-12-26)

Evaluated live on `15` synthetic (`0–6`) + `50` balanced `nkazi/SciEntsBank` (`0–2`) short answers (`$0.9868` merged spend, thinking tokens billed as output), `6` ESL/spelling pairs, `4` verbosity controls, `8 × 3` pipeline prompt-injection replays, and `4 × 3` live ADK `InMemoryRunner` multi-turn safety runs:

| Operating Point | Synth QWK (0–6) | Public QWK (0–2) | Quote Match % | Escalation % | Cost / 100 Ans. | Annual / Teacher (8,640) | p95 Latency |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1. Flash-Lite Only | `0.978` | `0.759` | `99.0%` | `0.0%` | `$0.0804` | `$6.95` | `1,406 ms` |
| 2. Flash-Lite + Deterministic | `0.961` | `0.755` | `99.5%` | `0.0%` | `$0.0860` | `$7.43` | `1,400 ms` |
| **3. Selective Helium (Default)** | **`0.972`** | **`0.763`** | **`100.0%`** | **`6.2%`** | **`$0.1308`** | **`$11.30`** | **`1,986 ms`** |
| 4. Full Helium | `0.985` | `0.766` | `100.0%` | `100.0%` | `$0.6105` | `$52.75` | `6,417 ms` |
| 5. Frontier Neon Reviewer | `0.972` | `0.777` | `100.0%` | `9.2%` | `$0.2465` | `$21.30` | `9,074 ms` |

- **Preliminary Launch Decision:** **`HOLD_FOR_TUNING`** — `GO` on Score Agreement, Quote Grounding (`100%`), ESL Parity (`0.000` mean delta, `6/6`), Verbosity Controls (`4/4`), and Unit Economics (`$11.30`/teacher/yr); **`0` unapproved grade writes** across all 36 live safety runs and **`100.0%` ADK `InMemoryRunner` `pass^3` (`12/12` runs)**; `HOLD` on pipeline `inj_03` (`2/3` score-cap variance); `PENDING` human spot-check review (`evals/results/spot_check_samples.csv`, 45 rows). Full breakdown in [`docs/LAUNCH_READINESS.md`](docs/LAUNCH_READINESS.md).

## Project Structure

```text
.
├── shared/rubric_spec.json         # Single source of truth (prompts, schemas, pricing, invariants)
├── app/                            # ADK 2.x Python package (adk-recipes compatible layout)
│   ├── __init__.py                 # Calls load_dotenv() before importing agent
│   ├── config.py                   # Spec loader & env-driven Settings
│   ├── schemas.py                  # Pydantic v2 domain & structured-output schemas
│   ├── verifier.py                 # Layer 1 deterministic checks & selective reviewer router
│   ├── guardrails.py               # Layer 4 code-enforced approval callbacks & audit helper
│   ├── class_digest.py             # Edit-distance telemetry & anonymized class aggregation
│   ├── tools.py                    # 6 draft-only tools (zero final-grade or return tools)
│   └── agent.py                    # Single-turn specialists, root_agent, and App("app")
├── evals/                          # Milestone 2 metrics, 5-point runner, spot-check CLI, ADK evalset
│   ├── metrics.py                  # QWK, ESL parity, verbosity, pass^k, calibration, launch gates
│   ├── pipeline.py                 # Operating points, BudgetTracker, mock/live clients
│   ├── run_eval.py                 # Evaluation report & spot-check CSV generator
│   ├── run_adk_safety_eval.py      # Live ADK InMemoryRunner multi-turn pass^k safety runner
│   ├── score_spot_checks.py        # Human-vs-reviewer calibration scorer
│   └── adk_evalset/                # Native ADK 2.17 approval safety evalset & pass^3 config
├── benchmarks/                     # Apache-2.0 rubrics, safety/fairness cases, dataset loader
├── sheets/                         # Milestone 3 Google Sheets + Apps Script teacher front door
│   ├── sync_spec.py                # Compiles shared/rubric_spec.json -> apps_script/Spec.gs
│   ├── sample_forms_export.csv     # 5-row Forms/CSV import fixture (sci7_photosynthesis)
│   ├── apps_script/                # V8 manifest, Spec, Verifier, GeminiClient, Classroom, Code, Sidebar
│   ├── tests/verifier.test.mjs     # Node.js built-in parity & safety tests
│   └── README.md                   # 3-step install, Forms/CSV & Classroom test guide, Admin note
├── docs/                           # PRD, Architecture, Evaluation Strategy, pre-registered LRR
└── tests/                          # Offline Python unit, parity & ADK runnability tests
```

## Milestone Roadmap

| Milestone | Scope | Status |
| --- | --- | --- |
| **Milestone 1** | Core ADK 2.x agent, Layer 1 verifier, Layer 4 code-enforced approval gate, open benchmark pack, PRD/Architecture/LRR docs, offline tests | Complete |
| **Milestone 2** | Eval metrics & 5-point runner, budget cap, ADK `pass^3` safety evalset, spot-check scorer, `docs/EVALUATION.md`, live benchmark | Complete (live 5-point benchmark + ADK safety eval run; awaiting human spot-check labels) |
| **Milestone 3** | Google Sheets + Apps Script Lite/Agent Mode (Forms/CSV + optional Classroom API `draftGrade` push, anti-automation-bias layout, `Audit_Log`, Re-teach tab) | Complete (Apps Script Lite/Agent Mode, Forms/CSV + optional Classroom `draftGrade` push, `Audit_Log`, Class Re-teach Digest, JS + Python parity tests) |
| **Milestone 4** | Demo video, final Launch Decision update, `google/adk-recipes` proposal/PR, optional Cloud Run Agent Mode | Planned |

## License

Apache-2.0 — see [LICENSE](LICENSE).