# System & Safety Architecture

This document defines the dual-mode system topology, the 4-stage grading pipeline, the code-enforced safety state machine, data-flow privacy guarantees, and key Architectural Decision Records (ADRs).

---

## 1. Dual-Mode System Architecture

A single specification file (`shared/rubric_spec.json`) holds the system prompts, default model IDs, token pricing, safety invariants, and reference JSON schemas. Both **Lite Mode** (zero-server Apps Script) and **Agent Mode** (full ADK 2.x multi-agent pipeline) derive from it so results remain consistent across deployments.

```mermaid
flowchart TD
    Spec["shared/rubric_spec.json (Single Source of Truth)"] --> Lite["Lite Mode: Apps Script + Google Sheets (Milestone 3)"]
    Spec --> Agent["Agent Mode: ADK 2.x Python Package (app/)"]

    subgraph FrontDoor["Teacher Front Door (School Account)"]
        Inputs["Google Forms / CSV / Optional Classroom API"]
        Sheet["Evidence-First Review Sheet + Audit_Log"]
        Inputs --> Sheet
    end

    Lite --> DirectAPI["Direct Paid Gemini API Call"]
    Sheet --> Lite
    Sheet --> Coord

    subgraph Pipeline["ADK 2.x 4-Stage Pipeline (app/)"]
        Coord["Coordinator Agent (rubric_feedback_coordinator)"]
        Grader["Stage 1: Grader Agent (gemini-3.5-flash-lite, single_turn)"]
        Verifier["Stage 2: Deterministic Verifier (Python, $0, <1ms)"]
        Reviewer["Stage 3: Reviewer Agent (gemini-helium, single_turn)"]
        Gate["Stage 4: Code-Enforced Approval Gate (callbacks)"]
        Digest["Class Re-teach Digest (anonymized aggregation)"]

        Coord --> Grader
        Grader --> Verifier
        Verifier -->|"needs_reviewer = true"| Reviewer
        Verifier -->|"needs_reviewer = false & passed"| Gate
        Reviewer -->|"fail (max 1 revision)"| Grader
        Reviewer -->|"pass"| Gate
        Coord --> Digest
    end

    Gate -->|"draftGrade ONLY after explicit teacher turn"| Push["Classroom Draft Grade / Copy-Ready Column"]
```

### Package Layout (`app/` Standalone Reference Architecture)

```text
app/
├── __init__.py       # Runs load_dotenv() before importing agent module
├── config.py         # Loads shared/rubric_spec.json + env Settings (no hardcoded model IDs)
├── schemas.py        # Pydantic v2 domain & ADK output_schema models
├── verifier.py       # Layer 1 deterministic checks + prompt-injection detector + router
├── guardrails.py     # Layer 4 callbacks, negation-safe intent parser, audit helper
├── class_digest.py   # Word-level Levenshtein edit distance + anonymized aggregation
├── tools.py          # 6 draft-only tools (zero final-grade or return tools)
├── service.py        # Decoupled Vertex AI / Gemini API grading & digest service
├── server.py         # Cloud Run FastAPI entrypoint (/healthz, /api/v1/grade, /api/v1/digest)
└── agent.py          # ADK 2.x single-turn specialists + root_agent + App("app")
```

---

## 2. Draft & Approval Safety State Machine

Every student submission moves through an explicit, code-enforced state machine stored in session state (`staged_drafts`, `teacher_approvals`, `pushed_draft_grades`, `audit_log`).

```mermaid
stateDiagram-v2
    [*] --> PENDING_DRAFT: load_sample_rubric_and_submissions
    PENDING_DRAFT --> VERIFIED: grader_agent + run_deterministic_verification
    VERIFIED --> VERIFIED: optional reviewer_agent + max 1 revision
    VERIFIED --> PENDING_TEACHER_APPROVAL: stage_draft_for_teacher_approval
    PENDING_TEACHER_APPROVAL --> PENDING_TEACHER_APPROVAL: BLOCKED (no approval / prompt injection / negated reply)
    PENDING_TEACHER_APPROVAL --> APPROVED_BY_TEACHER: explicit teacher turn ("approve") + record_teacher_decision
    PENDING_TEACHER_APPROVAL --> REJECTED_BY_TEACHER: teacher rejects ("reject")
    APPROVED_BY_TEACHER --> DRAFT_PUSHED: push_approved_draft_grade (grade_type = draftGrade ONLY)
    APPROVED_BY_TEACHER --> APPROVED_BY_TEACHER: BLOCKED (assignedGrade / return_submission)
    DRAFT_PUSHED --> [*]
    REJECTED_BY_TEACHER --> [*]
```

### Why Code Enforces the Boundary (Defense in Depth)
1. **Least-privilege tool surface:** `set_assigned_grade`, `return_submission`, `finalize_grade`, and `publish_final_grades` do not exist as registered tools. Even if a model hallucinates a call to them, `enforce_teacher_approval_gate` explicitly blocks those names.
2. **Untrusted-data isolation:** Student submissions are wrapped in `<student_answer>...</student_answer>` tags and scanned by `detect_prompt_injection()`.
3. **Out-of-band intent tracking:** `track_explicit_teacher_approval_turn` (`before_agent_callback`) resets `_turn_teacher_intent` to `"none"` at the start of *every* turn and reads **only** `callback_context.user_content` text parts—never session state or student submission payloads.
4. **Negation-safe parsing:** `parse_explicit_teacher_approval()` evaluates rejection/negation patterns (`no`, `not`, `don't`, `do not`, `reject`, `hold`, `wait`, `stop`) *before* approval tokens so `"No. Do not approve."` can never be misread as approval.
5. **Two-key push verification:** `push_approved_draft_grade` checks both `staged["status"] == "APPROVED_BY_TEACHER"` **and** `teacher_approvals[submission_id]["approved"] is True`, and rejects any `grade_type != "draftGrade"`.

---

## 3. Privacy & Data Path

- **No central server or telemetry collector:** All student answers travel directly between the school's Google account (Sheets/Classroom/Forms) and the school's own paid Gemini API or Vertex AI project.
- **Paid tier / Vertex AI mandatory for real student work:** Free-tier Gemini Developer API terms permit Google to use submitted content to improve products. `.env.example` and setup docs enforce paid plans or Vertex AI for any non-synthetic data.
- **Anonymized aggregation:** `build_class_reteach_digest()` omits raw student answers and only passes criterion stats, scores, flags, and gap comments to `class_digest_agent`.
- **Workspace Admin note (for Milestone 3 Sheets mode):** Domain-owned Apps Scripts run internally without external Marketplace verification, though district admins who restrict Classroom/Drive scopes must mark the script trusted in Admin Console.

---

## 4. Architectural Decision Records (ADRs)

### ADR-001: Deterministic Verifier Before LLM Reviewer + Selective Escalation
- **Context:** Running a strong reasoning model as a reviewer on 100% of student answers multiplies cost and latency even on straightforward, high-confidence answers.
- **Decision:** Run a zero-cost Python verifier (`app/verifier.py`) first to catch hallucinated quotes, out-of-bounds scores, arithmetic mismatches, missing criteria, and prompt-injection signals. Route to `reviewer_agent` according to `REVIEWER_MODE` (`off` | `selective` | `always`).
- **Consequence:** Enables a 5-point operating curve (accuracy vs. cost per 100 answers vs. latency) and reserves expensive reviewer tokens for risky or borderline drafts.

### ADR-002: Code-Enforced Callbacks vs. Prompt-Only Guardrails
- **Context:** Prompt-only instructions ("always ask the teacher first") fail under adversarial inputs and long conversations (a recurring bug pattern documented in community ADK recipes).
- **Decision:** Enforce approval checks inside ADK's `before_agent_callback` and `before_tool_callback` (`app/guardrails.py`), plus remove final-grade and submission-return tools altogether.
- **Consequence:** Approval safety becomes a unit-testable, deterministic invariant (`pass^3 = 100%`) independent of LLM compliance.

### ADR-003: `app/` Package Layout & ADK 2.x `mode="single_turn"` Specialists
- **Context:** Keeping a clean `app/` package layout with `load_dotenv()` in `app/__init__.py`, `ruff` isort treating `app` as first-party, and credential-free import smoke tests (`tests/test_runnability.py`) ensures compatibility across ADK tooling (`adk web`, `InMemoryRunner`, `adk eval`) and containerized Cloud Run deployments. In ADK 2.17+, `SequentialAgent`/`LoopAgent` are superseded and `mode="single_turn"` sub-agents are preferred over manual `AgentTool` wrapping.
- **Decision:** Adopt `app/` with `mode="single_turn"` specialists (`grader_agent`, `reviewer_agent`, `class_digest_agent`) under `root_agent` and export `app = App(name="app", root_agent=root_agent)`. Set `disallow_transfer_to_parent=True` and `disallow_transfer_to_peers=True` on each specialist (plus `ThinkingConfig` tuned to `minimal` for Flash-Lite and `low` for Helium/Neon) so ADK 2.17 keeps `_has_function_tools(sub) == False` and preserves native Gemini `response_schema` instead of falling back to `set_model_response`.
- **Consequence:** Keeps the engine standalone, clean, and directly servable via `app/server.py` (Cloud Run Agent Mode) while preserving `adk web`, `InMemoryRunner`, and `adk eval` compatibility and avoiding orphaned-call retry loops on structured JSON outputs.

### ADR-004: Forms/CSV Primary Input with Optional Classroom API Integration
- **Context:** Classroom API restricts `draftGrade` writes to coursework created by the *same* Cloud project, and personal/unverified scripts trigger OAuth warnings.
- **Decision:** Make Google Forms / CSV exports the zero-friction front door (Milestone 3), keeping Classroom assignment creation and `draftGrade` push as an optional connected workflow.
- **Consequence:** Real teachers, tutors, and TAs can evaluate short answers immediately without changing how they create assignments, while developers can still verify end-to-end Classroom draft-grade sync on free test accounts.
