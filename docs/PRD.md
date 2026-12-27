# Product Requirements Document (PRD): Rubric Feedback Agent

- **Status:** Active — Milestones 1–3 Complete (ADK Engine, Live Evals, Sheets/Apps Script Front Door)
- **Owner:** Gary George
- **License:** Apache-2.0
- **Working Package Name:** `rubric-feedback-agent` (no Google or Classroom branding in the package)

---

## 1. Executive Summary

Teachers spend hours each week grading short written answers against rubrics. AI can draft scores and feedback in seconds, yet schools will not trust or adopt black-box auto-graders unless three conditions hold:

1. **Teacher-level calibration:** Draft scores align closely with human judgment on public benchmarks.
2. **Evidence-grounded transparency:** Every comment cites the rubric and quotes the student's actual words verbatim.
3. **Hard human-in-the-loop control:** The system can only *draft*; a teacher explicitly approves before any draft grade or comment reaches Classroom or students.

Rather than building another standalone SaaS app competing with native grading tools, this repository ships an **open-source reference architecture, pilot harness, and launch-readiness evaluation suite** built on Google ADK (Python). It is designed so district tech coaches, EdTech product teams, and ADK builders can evaluate accuracy, fairness, safety, and unit economics *before* shipping to classrooms—using school-owned credentials with zero third-party student data hosting.

---

## 2. Market Reality & Competitive Positioning (Late 2026)

Asking everyday K-12 teachers to copy a spreadsheet and paste a paid API key will not cross the chasm to mainstream adoption. Native products already serve the solo-teacher workflow—so this project intentionally targets the gaps they leave open:

| Capability | Gemini in Classroom ("Help me write", 2026) | Third-Party SaaS (CoGrader, Brisk, MagicSchool) | Rubric Feedback Agent (This Repo) |
| --- | --- | --- | --- |
| **Setup Friction** | Zero setup inside Classroom UI | Low (web app or Chrome extension) | Moderate (template Sheet + paid key for pilot; IT-deployed endpoint for scale) |
| **School License Needed** | Education Plus or Teaching & Learning Upgrade | Free tier + per-teacher/school SaaS fees | Works on free **Education Fundamentals** via Google Forms/CSV or Classroom API |
| **Third-Party Data Exposure / DPA** | Inside Google Workspace boundary | Vendor-hosted; triggers 6–12 month DPA reviews & Chromebook extension blocks | **Zero vendor hosting** — school account talks straight to school's paid Gemini/Vertex AI project |
| **Workflow Pattern** | One student at a time in grading view | Batch grading inside external UI | **Batch triage + Class Re-teach Digest** (top 3 misconceptions for tomorrow's lesson) |
| **Open Safety & Fairness Evals** | Not published | Black-box scoring quality | **Apache-2.0 benchmark pack** (QWK, ESL counterfactual pairs, verbosity traps, prompt-injection `pass^3`) |
| **Primary Audience** | Classroom teachers with paid licenses | Individual teachers & departments | **District IT/instructional coaches, EdTech PM/eng teams, ADK builders** |

---

## 3. Target Users & Jobs-to-be-Done

1. **EdTech Product Teams & Evaluators (Primary for Eval Suite):**
   - *JTBD:* "Decide whether an AI rubric-feedback feature is safe, fair, accurate, and affordable enough to pilot—with explicit Ship / Hold / No-Ship gates rather than vibes."
2. **District Instructional Tech Coaches & Pilot Departments (Primary for Pilot Harness):**
   - *JTBD:* "Run an opt-in, privacy-preserving pilot on free Education Fundamentals domains using Google Forms/CSV (or Classroom), keeping 100% teacher control and zero third-party vendor storage."
3. **Pilot Teachers (End-User Workflow Validation):**
   - *JTBD:* "Spend minutes reviewing evidence-first drafts and seeing what misconceptions showed up across the whole class—instead of writing 90 repetitive comments from scratch."

---

## 4. End-to-End Teacher Workflow

```mermaid
sequenceDiagram
    actor T as Teacher
    participant UI as "Sheet / Forms / Classroom"
    participant C as "ADK Coordinator (root_agent)"
    participant G as "Grader (gemini-3.5-flash-lite)"
    participant V as "Layer 1 Verifier (Python, $0)"
    participant R as "Reviewer (gemini-helium)"
    participant Gate as "Layer 4 Code Gate"

    T->>UI: Load rubric + batch of short answers
    UI->>C: Send rubric + wrapped student answer
    C->>G: Draft per-criterion feedback (structured JSON)
    G-->>C: GraderDraft (quotes, comments, scores, confidence)
    C->>V: Check verbatim quotes, bounds, sums, injection signals
    V-->>C: DeterministicCheckResult (needs_reviewer?)
    alt needs_reviewer is true
        C->>R: Audit grounding, specificity, tone, fairness
        R-->>C: ReviewVerdict
        opt failed check or rejected verdict (max 1 retry)
            C->>G: Revise draft using specific issues
            G-->>C: Revised GraderDraft
            C->>V: Re-verify revised draft
            V-->>C: Updated DeterministicCheckResult
        end
    end
    C->>T: Stage evidence-first Review Card and STOP
    Note over T,Gate: Hard stop — student text cannot trigger approval
    T->>UI: Review evidence first, edit if needed, tick Approve
    UI->>C: Explicit approval message in a NEW turn
    C->>Gate: Validate explicit intent and staged state
    Gate-->>C: Allow record_teacher_decision + AuditLogEntry
    C->>Gate: Validate APPROVED_BY_TEACHER and grade_type=draftGrade
    Gate-->>UI: Push draftGrade ONLY (never return or finalize)
    T->>UI: Manually return work & finalize grades in Classroom
```

---

## 5. Anti-Automation-Bias UX Design

Standard spreadsheets put `Suggested Score` immediately next to `Student Name`, causing busy graders to anchor on the AI's number and rubber-stamp errors. Both the ADK Review Card (`app/tools.py`) and the planned Google Sheets review tab (Milestone 3) intentionally enforce an **evidence-first column order**:

| Order | Column / Section | Why It Matters |
| --- | --- | --- |
| 1 | `Student Answer` | Teacher reads the student's actual words first. |
| 2 | `Verbatim Evidence Quote` | Forces grounding check before judgment. |
| 3 | `Draft Comment` | Teacher checks pedagogy, tone, and actionability. |
| 4 | `Suggested Draft Score` | Shown *after* evidence and comment to reduce anchoring bias. |
| 5 | `Confidence & Flags` | Highlights low-confidence, revised, or injection-flagged rows for triage. |
| 6 | `Teacher Final Score` | Editable override cell; logged quietly against AI score. |
| 7 | `Approve` Checkbox | Explicit opt-in required before any draft-grade push. |

**Online Product Telemetry (`Audit_Log`):**
Every teacher decision records `(ai_total_score, teacher_final_score, score_delta, comment_edit_distance, reviewer_flagged, revised, timestamp_utc)`. This bridges **offline evals** (QWK against public human scores) to **online pilot health** (Teacher Acceptance Rate, Mean Absolute Override, and Reviewer Precision).

---

## 6. Functional, Safety & Privacy Requirements

### Functional Requirements
- **Multi-input teacher front door (Milestone 3):** Works on any tab exported from **Google Forms** or **CSV** (Canvas, Schoology, Gradescope, Classroom) with zero Classroom API setup; optionally connects to **Google Classroom API** to list courses, pull submissions, and push `draftGrade` on tool-created assignments.
- **Class Re-teach Digest:** Aggregates anonymized criterion scores and feedback gaps across the batch into the top 1–3 misconceptions, students needing teacher review, and a concrete 5-minute re-teach opener.
- **Dual run modes, single specification:** `shared/rubric_spec.json` compiles/feeds both **Lite Mode** (Apps Script direct Gemini calls, zero server) and **Agent Mode** (ADK Python backend on Cloud Run).

### Safety & Privacy Requirements
- **Zero free-tier student data:** README and `.env.example` require a **paid Gemini API plan** or **Vertex AI** for real student work because free-tier content may be used to improve models.
- **Draft-only tool surface:** The agent physically lacks `set_assigned_grade`, `return_submission`, `finalize_grade`, and `publish_final_grades` tools.
- **Code-enforced approval boundary:** Tool execution is gated by Python ADK callbacks inspecting only caller-authored `user_content` from a subsequent turn (never student submission text or prompt instructions).
- **Zero PII in Class Digest:** `build_class_reteach_digest` strips raw student answers and uses anonymized patterns when summarizing misconceptions.

### Explicit Non-Goals (Out of Scope for v1)
- Long-form essays (short answers only)
- Voice/audio grading
- Fine-tuning or training custom models
- Automated final grades (`assignedGrade`) or returning work to students
- Any real student or school data committed to this repository

---

## 7. Distribution & GTM Roadmap

```mermaid
flowchart LR
    W["Stage 1: Wedge (This Build) — Zero-install Sheet + Forms/CSV + Open ADK Reference"] --> E["Stage 2: Expansion — Classroom Add-on + Rubrics API (Ed Plus / T&L)"]
    E --> S["Stage 3: District Scale — IT-Deployed Vertex AI + gemini-decision-2 Routing"]
```

- **Stage 1 — Wedge (Education Fundamentals & Pilot Harness):** Proves grading quality, fairness, and safety in tools schools already have (Sheets, Forms, Classroom test classes) with zero vendor lock-in or IT procurement.
- **Stage 2 — Expansion (Native Classroom Add-on):** Eliminates API-key setup and the Classroom API grade-write restriction (where external projects can only patch grades on coursework they created) by running natively inside Classroom's grading view for Education Plus / Teaching & Learning districts, integrating the **Classroom Rubrics API** (`courses.courseWork.rubrics` and `draftRubricGrades`).
- **Stage 3 — District Scale (Enterprise Vertex AI & Platform Routing):** IT deploys a single district-managed Cloud Run / Agent Runtime service backed by Vertex AI (data residency, VPC controls, audit logs) and explores **`gemini-decision-2`** (Decisions API) for calibrated zero-output-token scoring and routing to cut per-answer cost sharply below generative JSON.

### Considered and Deferred Alternatives
- **Chrome extension overlaid on Classroom UI:** Deferred because DOM selectors break whenever Classroom ships layout updates and managed school Chromebooks frequently block extensions.
- **Classroom Remote MCP Server (Developer Preview, Dec 2026):** Promising for AI-assistant workflows, but currently requires Developer Preview access and custom OAuth (Apps Script's default OAuth client cannot call it directly). Revisit once GA.
- **LTI 1.3 for Canvas / Schoology:** Different ecosystem and buyer cycle; supported indirectly via CSV import today.
