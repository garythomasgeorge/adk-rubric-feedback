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
- **[Launch Readiness Review (`docs/LAUNCH_READINESS.md`)](docs/LAUNCH_READINESS.md):** Pre-registered Ship / Hold / No-Ship gates, 5-point Flash/Helium/Neon cost-quality operating curve, and school-budget unit economics.
- **[Open Safety & Fairness Benchmark Pack (`benchmarks/README.md`)](benchmarks/README.md):** Apache-2.0 synthetic multi-criterion rubrics, prompt-injection cases, ESL/spelling counterfactual pairs, verbosity traps, and public ASAG dataset downloader.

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
```

### 2. Preview the Public Human-Scored Dataset Loader

```bash
uv run python benchmarks/download_public_dataset.py --dataset scientsbank --limit 100 --dry-run
uv run python benchmarks/download_public_dataset.py --dataset asag2024 --limit 100 --dry-run
uv run python benchmarks/download_public_dataset.py --dataset asap-sas --dry-run
```

### 3. Run the ADK Agent Interactively (Requires Paid `GOOGLE_API_KEY`)

```bash
uv run adk web .
```

Try asking the coordinator:
- `"List available sample rubrics"`
- `"Load sci7_photosynthesis and draft feedback for sci7_01"`
- After reviewing the evidence-first Review Card: `"approve sci7_01"` (or `"No, do not approve sci7_01"` to verify the code gate blocks approval).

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
├── benchmarks/                     # Apache-2.0 rubrics, safety/fairness cases, dataset loader
├── docs/                           # PRD, Architecture & diagrams, pre-registered LRR
└── tests/                          # Offline unit tests & ADK runnability smoke test
```

## Milestone Roadmap

| Milestone | Scope | Status |
| --- | --- | --- |
| **Milestone 1** | Core ADK 2.x agent, Layer 1 verifier, Layer 4 code-enforced approval gate, open benchmark pack, PRD/Architecture/LRR docs, offline tests | Complete |
| **Milestone 2** | Live Gemini eval runner, public ASAG QWK calibration, 30–50 human spot-checks, ESL/verbosity & `pass^3` safety reports, 5-point cost-latency curve | Next |
| **Milestone 3** | Google Sheets + Apps Script Lite Mode (Forms/CSV + optional Classroom API `draftGrade` push, anti-automation-bias layout, `Audit_Log`, Re-teach tab) | Planned |
| **Milestone 4** | Demo video, final Launch Decision update, `google/adk-recipes` proposal/PR, optional Cloud Run Agent Mode | Planned |

## License

Apache-2.0 — see [LICENSE](LICENSE).