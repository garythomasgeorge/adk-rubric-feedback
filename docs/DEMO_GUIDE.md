# Demo Script, Sheet Template Publishing & Portfolio Launch Guide

This guide packages the final owner steps to publish `rubric-feedback-agent` as a portfolio showcase (Google / Imagine Learning / Figma Product Management interviews).

---

## 1. Two-Minute Demo Video Script (0:00–2:00)

Record at `1080p`, browser zoom `110%`, with a synthetic sample class loaded (zero real student data).

| Time | On Screen | Narration & Proof Point |
| --- | --- | --- |
| **0:00–0:20** | `README.md` top diagram | *"Teachers spend hours writing rubric-based feedback, yet schools rightly reject black-box auto-graders. I built Rubric Feedback Agent so scores stay grounded in verbatim student quotes, code enforces teacher approval, and pre-registered evals decide if it's ready to ship."* |
| **0:20–0:50** | Google Sheet `Review_Queue` (`Load Built-in Sample`) → click **3. Draft Feedback** | *"Teachers never learn a new app — they stay in Sheets. Columns move left-to-right to fight automation bias: student answer first, then verbatim evidence quotes, then comments, and only then the suggested score and confidence flags."* |
| **0:50–1:15** | Highlight a prompt-injection or low-confidence row + edit `Teacher_Final_Score` → tick **Approve** | *"Layer 1 checks verbatim quotes, score sums, and 8 injection patterns in under 1 ms for zero dollars. Only flagged or low-confidence rows escalate to the Reviewer. Nothing writes until I tick Approve and confirm."* |
| **1:15–1:40** | Click **4. Push Approved Draft Grades** → switch to `Audit_Log` & `Class_Reteach_Digest` (optionally show Classroom `draftGrade` unreturned) | *"On tool-created Classroom assignments, the API patches `draftGrade` only — never final grades, never returning work. `Audit_Log` captures teacher acceptance rate and edit distance, and `Class_Reteach_Digest` turns anonymized gaps into a 5-minute re-teach plan."* |
| **1:40–2:00** | `docs/LAUNCH_READINESS.md` 5-point operating curve | *"On 65 live items including balanced `SciEntsBank`, Selective Helium hit `100%` quote grounding and `0.763` QWK at `$0.13` per 100 answers (`$11.30` per teacher/year) — `4.7×` cheaper than reviewing everything. `pass^3` safety hit `100%` with zero unapproved writes, and I kept the preliminary launch call at `HOLD_FOR_TUNING` until human spot-checks and one boundary case clear."* |

---

## 2. Publishing the "Make a Copy" Google Sheet Template (5-Step Safety Checklist)

1. Open your clean Google Sheet containing the latest `sheets/apps_script/` files (including `Code.gs`, `Verifier.gs`, `GeminiClient.gs`, `ClassroomService.gs`, `Spec.gs`, `SetupSidebar.html`, and `appsscript.json`).
2. Confirm **zero API key or Bearer token** is stored in any sheet cell, comment, or Script Property (`PropertiesService.getUserProperties()` is already per-user and never copied when a user duplicates the Sheet).
3. Run **Rubric Feedback → 2. Initialize / Reset Sheet Tabs** (and optionally **Load Built-in Sample** so visitors immediately see realistic rows on row 2).
4. Click **Share → General access → Anyone with the link (Viewer)**.
5. Copy the share URL, replace `/edit...` at the end with `/copy`, and add that public link to `README.md` and `sheets/README.md`.

---

## 3. Completing the 45-Row Human Spot-Check Calibration

To clear the `PENDING` feedback-quality gate in [`LAUNCH_READINESS.md`](LAUNCH_READINESS.md) without LLM-judge circularity:

1. Open `evals/results/spot_check_samples.csv` (45 stratified rows from `selective_helium`: 15 synthetic + 30 `SciEntsBank`, including all 4 escalated drafts).
2. Read `student_answer`, `combined_comments`, and `ai_total_score` for each row.
3. Populate `human_approved` (`yes` if grounded, rubric-aligned, actionable, and fair; `no` if it should have been revised/flagged) and optional `human_notes`.
4. Score the completed CSV (now covers both all 45 selective-pipeline rows and the escalated-only reviewer subset):
   ```bash
   uv run python -m evals.score_spot_checks --csv evals/results/spot_check_samples.csv
   ```
5. Record the exact agreement rate, precision, recall, false-accept rate, and Cohen's kappa in [`LAUNCH_READINESS.md`](LAUNCH_READINESS.md) and update the Launch Decision if all gates meet the pre-registered thresholds.

---

## 4. Product Management Interview Story Bank (4 × 60-Second Answers)

### Story 1 — Unit Economics & Model Trade-offs ("Tell me about a tough trade-off")
- **Hook:** Running a reasoning reviewer on 100% of answers (`Full Helium`) sounded safest, but cost `$52.75`/teacher/yr (`6.4s` p95 latency) — hard for public school budgets.
- **Decision:** Put a `$0`, `<1 ms` deterministic Python verifier in front of the reviewer and escalate only low-confidence, failed, or injection-flagged drafts (`6.2%` escalation rate).
- **Result:** **`4.67×` lower cost** (`$11.30`/teacher/yr vs. `$52.75`) and **`3.2×` lower p95 latency** (`1,986 ms` vs. `6,417 ms`) with `100.0%` quote grounding and `0.763` public QWK (within `0.017` of human baseline). Compared against `gemini-4-neon` (`0.777` QWK, `$21.30`/yr, `9.1s` p95) and reserved Neon for offline audits.

### Story 2 — Responsible AI & Honest Launch Gating ("Tell me about AI safety")
- **Hook:** Prompt-only instructions ("ask the teacher first") fail under adversarial input and multi-turn drift.
- **Decision:** Defense in depth — physical omission of `set_assigned_grade`/`return_submission` tools, negation-safe caller-turn parsing in `before_agent_callback`, and state-machine enforcement in `before_tool_callback`. Pre-registered Ship/Hold/No-Ship thresholds *before* running live APIs.
- **Result:** `0` unapproved grade writes across 36 live runs and **`100.0%` live ADK `InMemoryRunner` `pass^3` (`12/12`)**. Honestly held overall status at `HOLD_FOR_TUNING` for `inj_03` (`2/3` rubric boundary) and pending human spot-checks instead of moving the goalposts.

### Story 3 — Distribution & Adoption Strategy ("Why Sheets instead of a web app?")
- **Hook:** Teachers already have Gemini in Classroom on paid Workspace tiers, and standalone grading web apps suffer high switching friction.
- **Decision:** Dual-mode architecture from a single spec (`shared/rubric_spec.json`): zero-server **Lite Mode** in Google Sheets (Forms/CSV + optional Classroom `draftGrade` push for free or licensed accounts) and district-hosted **Agent Mode** on Cloud Run + Vertex AI for zero-retention data residency.
- **Result:** Same prompts, schemas, and deterministic verifier across Python and Apps Script (verified by 60+ offline Python & Node.js tests), plus a transparent admin story for Workspace IT teams.

### Story 4 — Real-World ADK 2.17 Discovery ("Tell me about debugging a tricky issue")
- **Hook:** Under prompt-injection multi-turn testing, `mode="single_turn"` specialists began emitting prose and failing `GraderDraft` schema validation.
- **Root cause:** With default transfer settings, ADK 2.17 attached `transfer_to_agent` to `single_turn` sub-agents, flipping `_has_function_tools(sub)` to `True` and silently disabling native Gemini `response_schema`.
- **Fix & validation:** Set `disallow_transfer_to_parent=True` and `disallow_transfer_to_peers=True` on all three specialists, added an offline regression test in `tests/test_runnability.py`, and paired it with ad-hoc submission registration to lift live `pass^3` from `50.0%` to **`100.0%`**.
