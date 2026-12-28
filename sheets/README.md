# Google Sheets & Apps Script Teacher Front Door (`Milestone 3`)

Zero-server **Lite Mode** (Apps Script → Paid Gemini API) and optional **Agent Mode** (Apps Script → School Cloud Run ADK service), generated directly from [`shared/rubric_spec.json`](../shared/rubric_spec.json) so prompts, schemas, pricing, and safety invariants never drift from the Python ADK engine.

```mermaid
flowchart LR
    Forms["Google Forms / CSV / Classroom"] --> Queue["Review_Queue (Evidence-First Cols A-J)"]
    Queue --> Mode{"Run Mode"}
    Mode -->|"Lite Mode (No Server)"| Ver["Verifier.gs ($0) + Gemini REST v1beta"]
    Mode -->|"Agent Mode (Cloud Run)"| ADK["ADK 2.x Service (app/)"]
    Ver --> Pending["PENDING_TEACHER_APPROVAL"]
    ADK --> Pending
    Pending -->|"Teacher ticks Approve (Col J)"| Guard["validateDraftPushAllowed()"]
    Guard -->|"Tool-created assignment"| Draft["Classroom draftGrade ONLY"]
    Guard -->|"All assignments"| Copy["Copy_Ready_Feedback + Audit_Log + Digest"]
```

---

## For Teachers: 2-Click Install (Zero Code, Zero CLI)

Teachers should **never** copy-paste Apps Script files or run `clasp`. Use your school's (or published) **"Make a copy"** Google Sheet link:

1. Click **"Make a copy"** — Google duplicates the Sheet *and* all bound Apps Script files automatically.
2. Click **Rubric Feedback → 1. Setup & API Key (Sidebar)**, confirm the paid-tier / Vertex AI attestation, and click **Save Settings** (if your school IT pre-configured a shared Cloud Run URL, it is inherited automatically).

## For School IT Admins: Roll Out Once for the Whole District

1. **Zero-key Sheet template (works today):** Copy the master Sheet once, deploy Cloud Run with 1 click via [`docs/DEPLOY_CLOUD_RUN.md`](../docs/DEPLOY_CLOUD_RUN.md), and click **Rubric Feedback → District IT Setup (Optional) → Set Shared Cloud Run URL for This Sheet**. Share your copy as a template — every teacher inherits `AGENT_ENDPOINT_URL` and `RUN_MODE=agent` automatically from `DocumentProperties` (API keys and Bearer tokens are **never** stored in `DocumentProperties`).
2. **Internal-Only Google Sheets Editor Add-on (no paid Education Plus needed):** Unlike a *Classroom Add-on* (which requires Education Plus and Marketplace review), publishing this bound Apps Script as an **internal domain-only Sheets Editor Add-on** works on free **Google Workspace for Education Fundamentals**, skips external Google OAuth verification, and lets Workspace Admins silently install it across teacher OUs with no "Unverified App" prompt.

---

## For Template Authors & Developers: Build the Master Sheet Once

### Option A — Copy-Paste into a Blank Google Sheet (No CLI Required)

1. **Create a Sheet & open Apps Script:** Create a new Google Sheet, then click **Extensions → Apps Script**.
2. **Add the files from `sheets/apps_script/`:**
   - Enable **Project Settings → Show "appsscript.json" manifest file in editor**, and replace `appsscript.json` with [`apps_script/appsscript.json`](apps_script/appsscript.json).
   - Add script files matching exact names: `Spec.gs`, `Verifier.gs`, `GeminiClient.gs`, `ClassroomService.gs`, `Code.gs`.
   - Add HTML file named `SetupSidebar` (exact case) with [`apps_script/SetupSidebar.html`](apps_script/SetupSidebar.html).
   - Save, reload the Google Sheet, and authorize the Google permission screen once.
3. **Configure your paid Gemini API key (or District Cloud Run URL):** Open **Rubric Feedback → 1. Setup & API Key (Sidebar)**, paste your **paid** Gemini API key (stored in `PropertiesService.getUserProperties()`, *never* in sheet cells), check the paid-tier privacy attestation, and click **Save Settings**.

### Option B — Deploy via `clasp` (For Developers / District Coaches)

```bash
npm install -g @google/clasp
clasp login
clasp create --type sheets --title "Rubric Feedback Agent" --rootDir sheets/apps_script
clasp push
```

> **Sharing a "Make a copy" template:** Once you finish setting up your own template Sheet (with **2. Initialize / Reset Sheet Tabs** already run and **zero API key stored**), share it as **Anyone with the link → Viewer** and change `/edit` to `/copy` in the share link. Because keys live in `UserProperties`, copying the Sheet never copies your credentials.

---

## 60-Second Quickstart (Zero Classroom Setup Needed)

1. Click **Rubric Feedback → 2. Initialize / Reset Sheet Tabs** (creates `Setup_Guide`, `Rubric`, `Review_Queue`, `Audit_Log`, and `Class_Reteach_Digest`).
2. Either:
   - Click **Rubric Feedback → Load Built-in Sample (Grade 7 Photosynthesis)**, **or**
   - Import [`sample_forms_export.csv`](sample_forms_export.csv) (or any fixture in `sheets/samples/`: [`history_industrial_rev.csv`](samples/history_industrial_rev.csv), [`ela_water_cer.csv`](samples/ela_water_cer.csv), or [`photosynthesis_esl_and_safety.csv`](samples/photosynthesis_esl_and_safety.csv)) via **File → Import → Insert new sheet(s)** and run **Rubric Feedback → Import from Forms / CSV Tab...** (or upload directly in the Cloud Run Teacher Web UI via **Import Forms / CSV**).
3. Click **Rubric Feedback → 3. Draft Feedback for Ungraded Rows**.
4. Review each row **left to right** (anti-automation-bias order):
   - `Student_Answer` (Col C) → `Verbatim_Evidence_Quotes` (Col D) → `Draft_Comment` (Col E) → `Suggested_Draft_Score` (Col F) → `Confidence_and_Flags` (Col H).
   - Optionally override `Teacher_Final_Score` (Col I) or edit `Draft_Comment`.
5. Tick **Approve** (Col J) on rows you approve, then run **Rubric Feedback → 4. Push Approved Draft Grades (draftGrade Only)**.
6. Inspect **`Audit_Log`** (live formulas for Teacher Acceptance Rate, Mean Abs Score Override, and Total Cost USD) and run **Rubric Feedback → 5. Build Class Re-teach Digest** for anonymized misconceptions and a 5-minute re-teach plan.

---

## Optional Google Classroom Test-Class Guide (Works on Free `@gmail.com`)

You can test the full Classroom `draftGrade` loop on a free personal Google account using two Gmail accounts (one teacher, one test student):

1. Create a test class in Classroom UI (e.g., *Pilot Test Science*), and join it from your second account.
2. In the Sheet, open **Rubric Feedback → Classroom (Optional) → List My Active Classes** and copy the Course ID.
3. Click **Create Assignment from Rubric Tab** and paste that Course ID. Because *this script* created the assignment, its `courseWork.id` is saved in `DocumentProperties` and unlocks `draftGrade` writes.
4. Submit an answer from the test student account (short answer or attached Google Doc).
5. Run **Pull Submissions from Assignment...**, draft feedback, review, tick **Approve**, and run **Push Approved Draft Grades (draftGrade Only)**.
6. Open Classroom grading view to confirm the **draft grade** appeared while the work remains **unreturned** and no final grade was set.

### Known Classroom & Drive API Limitations (Transparent by Design)

- **Tool-created coursework rule:** Google Classroom API only allows an Apps Script / Cloud project to patch `draftGrade` on assignments *that same project created*. Assignments created manually in the Classroom UI stay `local_approved_only` — use the `Copy_Ready_Feedback` column (Col L) to paste across.
- **No private comments API:** Classroom API does not expose private submission comments for third-party writes.
- **Drive Doc comments fallback:** When enabled in the Setup sidebar, the script attempts `Drive.Comments.create()` on turned-in Google Docs inside a `try/catch`; if Classroom locks the turned-in file or permissions block commenting, it logs a non-fatal note and leaves `Copy_Ready_Feedback` intact.
- **Never returns work or sets final grades:** `ClassroomService.gs` physically omits final-grade writes and student return calls.

---

## Student Data, Privacy & Workspace Admin Notes

- **Paid tier / Vertex AI mandatory for real student work:** Never paste a free-tier Gemini API key when grading real student submissions, because free-tier terms permit content to be used to improve Google products.
- **Zero third-party hosting:** Student text travels solely between your Google account and your own paid Gemini API / Vertex AI project (or your district's own Cloud Run deployment in Agent Mode).
- **Least-privilege OAuth scopes:** [`apps_script/appsscript.json`](apps_script/appsscript.json) requests `spreadsheets.currentonly` (not broad Drive/Sheets access) and `drive.file` + `drive.readonly`.
- **Workspace Admin Console note:** An Apps Script owned and used internally inside a school's Google Workspace domain does not require external Marketplace verification. However, if your district restricts Classroom or Drive OAuth access under **Security → Access and data control → API controls → App access control**, an admin must mark this script project as **Trusted** (or allowlist its OAuth client ID).

---

## Connecting Agent Mode (Optional Cloud Run Server)

For school districts that prefer server-side ADK orchestration and Vertex AI zero-retention data residency:

1. Deploy `Dockerfile` (`app/server.py`) to your school's Cloud Run project using [`docs/DEPLOY_CLOUD_RUN.md`](../docs/DEPLOY_CLOUD_RUN.md).
2. In **Rubric Feedback → 1. Setup & API Key (Sidebar)**, select **Agent Mode — School Cloud Run ADK endpoint**.
3. Paste your Cloud Run base URL (or `/api/v1/grade` — both `/api/v1/grade` and `/api/v1/digest` are resolved automatically).
4. Optionally paste `AGENT_API_TOKEN` into **Agent Bearer Token (Optional)** (stored strictly in your personal `UserProperties`, never in cells).

See [`docs/DEMO_GUIDE.md`](../docs/DEMO_GUIDE.md) for the 2-minute walkthrough script and template publishing checklist.

---

## Keeping Python & Apps Script Specs in Sync + Running Offline Tests

Never edit `sheets/apps_script/Spec.gs` manually. After modifying [`shared/rubric_spec.json`](../shared/rubric_spec.json) or [`benchmarks/synthetic_rubrics.json`](../benchmarks/synthetic_rubrics.json), regenerate and test locally:

```bash
uv run python sheets/sync_spec.py
uv run python sheets/sync_spec.py --check
node --test sheets/tests/verifier.test.mjs
uv run pytest tests/test_sheets_spec.py -v
```
