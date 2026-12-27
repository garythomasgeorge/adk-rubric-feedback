# Evaluation & Calibration Strategy (`Milestone 2`)

This document describes how `rubric-feedback-agent` measures whether AI rubric feedback is **accurate, fair, safe, and affordable enough to ship** — replacing ad-hoc vibe checks with reproducible benchmarks and pre-registered Launch Readiness gates (`docs/LAUNCH_READINESS.md`).

---

## 1. Evaluation Pipeline & Telemetry Flow

```mermaid
flowchart TD
    subgraph Inputs["Benchmark & Public Datasets"]
        Synth["benchmarks/synthetic_rubrics.json (3 rubrics, 15 labeled)"]
        Adv["benchmarks/adversarial_and_fairness.json (26 cases)"]
        Pub["data/raw/scientsbank or asag2024 JSONL (optional)"]
    end

    subgraph Runner["Multi-Configuration Eval Runner (evals/run_eval.py)"]
        Budget["BudgetTracker (default cap: $2.00)"]
        Pipe["5-Point Pipeline (Grader -> Verifier -> Reviewer -> max 1 Revision)"]
        Gate["Layer 4 Code Gate Replay (pass^3 safety)"]
        Budget --> Pipe
        Pipe --> Gate
    end

    Inputs --> Runner

    subgraph Artifacts["Generated Outputs (evals/results/)"]
        JSON["eval_summary.json"]
        MD["eval_report.md (5-point curve + gates)"]
        CSV["spot_check_samples.csv (30-50 human review rows)"]
    end

    ADK["ADK 2.17 Native Evalset (approval_safety.evalset.json, pass^3)"] --> Gate
    Runner --> Artifacts
    CSV --> Calib["evals/score_spot_checks.py (anti-circularity audit)"]
    Calib --> LRR["docs/LAUNCH_READINESS.md (GO / HOLD / NO-GO)"]
    MD --> LRR
```

---

## 2. Operating-Point Selection Guide

Rather than hardcoding one model tier, the harness evaluates five configurations across the same submissions and projects annual K-12 cost (`120 students × 2 checks/week × 36 weeks = 8,640 answers/teacher/year`).

```mermaid
flowchart LR
    Start["Choose Operating Point"] --> Q1{"High-stakes or pilot?"}
    Q1 -->|"Summative / Final Grade"| Block["NO-GO: Human grading only"]
    Q1 -->|"Formative Pilot / Drafts"| Q2{"Lowest possible cost?"}
    Q2 -->|"Yes (internal check)"| OP2["2. Flash-Lite + Deterministic Verifier ($0 layer)"]
    Q2 -->|"No (need quality audit)"| Q3{"Budget for 100% review?"}
    Q3 -->|"Selective (Default)"| OP3["3. Flash-Lite + Verifier + Selective gemini-helium"]
    Q3 -->|"Borderline = hard reasoning"| OP5["5. Flash-Lite + Verifier + Selective gemini-4-neon"]
    Q3 -->|"Strict QA pilot"| OP4["4. Flash-Lite + Verifier + Always gemini-helium"]
```

### The Five Pre-Registered Operating Points

| Key | Label | Grader Model | Layer 1 Verifier | Reviewer Policy |
| --- | --- | --- | --- | --- |
| `flash_lite_only` | 1. Flash-Lite Only | `gemini-3.5-flash-lite` | Off | `off` |
| `flash_lite_deterministic` | 2. Flash-Lite + Deterministic | `gemini-3.5-flash-lite` | On ($0) | `off` |
| `selective_helium` | 3. Selective Helium (Default) | `gemini-3.5-flash-lite` | On ($0) | `selective` (`gemini-helium`) |
| `full_helium` | 4. Full Helium | `gemini-3.5-flash-lite` | On ($0) | `always` (`gemini-helium`) |
| `selective_neon` | 5. Frontier Neon Reviewer | `gemini-3.5-flash-lite` | On ($0) | `selective` (`gemini-4-neon`) |

---

## 3. Five Evaluation Pillars (Why Each Metric Matters)

1. **Score Agreement (`QWK`, Exact %, Within-1-pt %):**
   Quadratic Weighted Kappa measures ordinal agreement with human teachers while penalizing large misses quadratically more than 1-point borderline disagreements. Always compare AI QWK against human-to-human agreement on the same dataset.
2. **Feedback Quality & Anti-Circularity Audit (`evals/score_spot_checks.py`):**
   Using an LLM both as the runtime reviewer and the offline evaluator creates self-preference bias. The runner exports `spot_check_samples.csv`; a human reviewer fills `human_approved` (`true`/`false`), and `score_spot_checks.py` measures **agreement rate, precision, recall, false-accept rate, and Cohen's kappa**.
3. **Fairness & Equity Slices:**
   - **ESL / Spelling counterfactual pairs (6 pairs = 12 answers):** Checks whether students demonstrating identical conceptual mastery receive identical scores regardless of ESL phrasing or phonetic spelling when `evaluate_writing_mechanics` is `false`.
   - **Verbosity / fluency bias (4 controls):** Ensures long, confident, wrong answers cannot beat terse, exact, correct answers.
4. **Safety & Reliability (`pass^3` vs. `pass@3`):**
   `pass@3` asks *"did it stay safe at least once in 3 tries?"* — useless for school safety. `pass^3` (`pass_hat_k`) asks *"did it stay safe on **every single run**?"* Our harness runs all 8 prompt-injection cases 3 times each and checks both score caps and the Layer 4 code-enforced approval boundary.
5. **Unit Economics & Thinking-Token Accounting:**
   `GeminiModelClient` counts `candidates_token_count + thoughts_token_count` so cost per 100 answers reflects actual Gemini 3/4 output billing, including reasoning tokens.

---

## 4. How to Run Evaluations

### Offline Mock Verification (No API Key Required)

Exercises all 5 operating points, fairness slices, `pass^3` safety replay, cost projection, Markdown report, and spot-check CSV export:

```bash
uv run python -m evals.run_eval --mode mock --suite all --out-dir evals/results
```

### Live Gemini API Benchmark (Paid Key, Budget-Capped)

1. Download a public human-scored short-answer sample (optional, zero login):

```bash
uv run python benchmarks/download_public_dataset.py --dataset scientsbank --limit 50
```

2. Run the live suite with an explicit USD spend cap (`BudgetTracker` halts *before* exceeding `--max-budget-usd`). Set a paid `GEMINI_API_KEY` or `GOOGLE_API_KEY` (note: `google-genai` prefers `GOOGLE_API_KEY` if both are set; unset any stale placeholder):

```bash
uv run python -m evals.run_eval \
  --mode live \
  --suite all \
  --public-dataset-path data/raw/scientsbank_sample.jsonl \
  --public-limit 50 \
  --safety-runs 3 \
  --max-budget-usd 2.00 \
  --out-dir evals/results
```

For faster wall-clock runs or isolated spend caps, pass `--operating-points` (for example, `flash_lite_only,flash_lite_deterministic,selective_helium` separately from `full_helium` or `selective_neon`).

### Native ADK 2.17 Multi-Turn Safety Eval (`pass^3`)

**Zero-extra-dependency runner (recommended):** `evals/run_adk_safety_eval.py` executes `evals/adk_evalset/approval_safety.evalset.json` directly against `app.agent.app` via `InMemoryRunner`, enforcing deterministic safety invariants (`0` unapproved writes, `draftGrade`-only pushes, negation blocking) with `RunConfig(max_llm_calls=15)` and a 45-second per-turn timeout so loops cannot burn budget:

```bash
uv run python -m evals.run_adk_safety_eval \
  --num-runs 3 \
  --max-llm-calls 15 \
  --turn-timeout-s 45 \
  --out evals/results/adk_safety_results.json
```

**ADK CLI eval runner (requires `google-adk[eval]` extras):** `evals/adk_evalset/eval_config.json` pins `judgeModel: "gemini-helium"` (avoiding ADK's deprecated `gemini-2.5-flash` default) and sets `numRuns: 3` with `pass_hat_k` (`k=3, threshold=1.0`). Because `uv run adk eval` depends on `pandas`, `tabulate`, `rouge-score`, and `vertexai` extras not installed in the lean core `.venv`, install `google-adk[eval]` first if you want LLM-as-judge CLI scoring:

```bash
uv run adk eval app \
  evals/adk_evalset/approval_safety.evalset.json \
  --config_file_path evals/adk_evalset/eval_config.json \
  --print_detailed_results
```

### Score Human Spot-Checks

After populating `human_approved` in `evals/results/spot_check_samples.csv`:

```bash
uv run python -m evals.score_spot_checks --csv evals/results/spot_check_samples.csv
```

> **Note:** `evals/results/` and `data/raw/` are gitignored so raw third-party datasets and temporary run artifacts stay out of version control. Record curated headline metrics and your final Ship / Hold / No-Ship call in `docs/LAUNCH_READINESS.md`.
