# Deploying Agent Mode to Google Cloud Run

This guide deploys the **Rubric Feedback Agent** (`app/server.py`) inside a **school's own Google Cloud project** so the Google Sheets front door can run in **Agent Mode** (with full server-side ADK 2.x multi-agent orchestration, optional Vertex AI zero-training data residency, and FERPA-safe structured logging).

```mermaid
flowchart LR
    Sheet["Google Sheets (Setup Sidebar)"] -->|"HTTPS + Optional Bearer Token"| CR["Cloud Run (app/server.py)"]
    CR -->|"Vertex AI (Recommended) or Paid Key"| Gem["Gemini (gemini-3.5-flash-lite / gemini-helium)"]
    CR --> Logs["Cloud Logging (Metadata Only, Zero Raw Text)"]
    CR -->|"Draft JSON + Cost"| Sheet
```

> **Student Data Guarantee:** Deploy into the *school district's* own Google Cloud project. This repository hosts no shared backend and receives zero student data. Logging records only `submission_id`, `rubric_id`, escalation/revision flags, latency, cost, and injection boolean — **never** `answer_text` or `student_label`.

---

## Endpoints Exposed

| Method & Path | Auth | Purpose |
| --- | --- | --- |
| `GET /` & `GET /teacher` | Open | Built-in **Rubric Feedback Studio** web UI (when `ENABLE_ADK_WEB=false`, `/` opens the Teacher UI directly; `/teacher` always opens it). |
| `GET /api/v1/samples` | Open | Returns Apache-2.0 synthetic rubrics, 15 sample submissions, and 1 prompt-injection safety check fixture. |
| `GET /healthz` | Open | Container readiness probe, spec version, active model IDs, `auth_required`, and `draft_only_invariant: true`. |
| `POST /api/v1/grade` | Optional Bearer (`AGENT_API_TOKEN`) | Runs Stage 1 Grader → Layer 1 deterministic verifier → selective Layer 2 Reviewer → max 1 revision. Returns camelCase draft JSON matching `sheets/apps_script/Code.gs`. |
| `POST /api/v1/digest` | Optional Bearer (`AGENT_API_TOKEN`) | Accepts `anonymized_aggregate` or `staged_records`, strips any `answer_text`/`student_answer` fields recursively, and returns a validated `ClassDigest`. |
| ADK routes | Optional (`ENABLE_ADK_WEB=true`) | Standard Google ADK API routes mounted via `get_fast_api_app` (Web UI disabled by default in production containers). |

Final-grade writes (`set_assigned_grade`, `finalize_grade`) and student return routes **do not exist**.

---

## Option 0 — One-Click Deploy ("Run on Google Cloud" Button)

Click the button below to deploy directly into **your own Google Cloud project** (your billing account, your Vertex AI data boundary — never shared or third-party hosted):

[![Run on Google Cloud](https://deploy.cloud.run/button.svg)](https://deploy.cloud.run/?git_repo=https://github.com/garythomasgeorge/adk-rubric-feedback)

Powered by [`app.json`](../app.json), this opens Cloud Shell inside your account, enables Vertex AI / Cloud Run / Cloud Build, auto-generates `AGENT_API_TOKEN`, builds `Dockerfile`, and prints your live HTTPS URL. Opening that URL launches **Rubric Feedback Studio** immediately.

---

## Option 1 — One-Command Script (`scripts/deploy_gcp.sh`)

If you prefer running one idempotent script from Cloud Shell or your terminal:

```bash
# Recommended: Vertex AI (zero-training data residency)
PROJECT_ID="your-school-gcp-project" ./scripts/deploy_gcp.sh

# Optional: Paid Gemini API key instead of Vertex AI
AUTH_MODE=apikey PROJECT_ID="your-pilot-project" ./scripts/deploy_gcp.sh
```

The script enables APIs, creates a least-privilege `rubric-agent-sa` (`roles/aiplatform.user`), stores `AGENT_API_TOKEN` in Secret Manager, deploys Cloud Run (`--min-instances 0`), verifies `/healthz`, and prints both the **Teacher Web UI URL** and the **Sheets Agent Mode URL**.

---

## Reference: Manual `gcloud` Steps (Path 1 — Vertex AI + Cloud Run)

Set your school project variables first:

```bash
export PROJECT_ID="your-school-gcp-project"
export REGION="us-central1"
export SERVICE="rubric-feedback-agent"

gcloud config set project "${PROJECT_ID}"
gcloud services enable \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  aiplatform.googleapis.com \
  secretmanager.googleapis.com
```

Create a least-privilege runtime service account with only `roles/aiplatform.user`:

```bash
gcloud iam service-accounts create rubric-agent-sa \
  --display-name="Rubric Feedback Agent Runtime"

gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:rubric-agent-sa@${PROJECT_ID}.iam.gserviceaccount.com" \
  --role="roles/aiplatform.user"
```

Store a random Bearer token in Secret Manager so only authorized Sheet users can call `/api/v1/*`:

```bash
python3 -c "import secrets; print(secrets.token_urlsafe(32))" \
  | gcloud secrets create rubric-agent-token --data-file=-

gcloud secrets add-iam-policy-binding rubric-agent-token \
  --member="serviceAccount:rubric-agent-sa@${PROJECT_ID}.iam.gserviceaccount.com" \
  --role="roles/secretmanager.secretAccessor"
```

Build and deploy from the repo root (scales to zero when teachers are not grading):

```bash
gcloud run deploy "${SERVICE}" \
  --source . \
  --region "${REGION}" \
  --service-account "rubric-agent-sa@${PROJECT_ID}.iam.gserviceaccount.com" \
  --min-instances 0 \
  --max-instances 5 \
  --memory 1Gi \
  --cpu 1 \
  --timeout 120 \
  --allow-unauthenticated \
  --set-env-vars "GOOGLE_GENAI_USE_VERTEXAI=true,GOOGLE_CLOUD_PROJECT=${PROJECT_ID},GOOGLE_CLOUD_LOCATION=${REGION},REVIEWER_MODE=selective,ENABLE_ADK_WEB=false" \
  --set-secrets "AGENT_API_TOKEN=rubric-agent-token:latest"
```

> **Note on `--allow-unauthenticated`:** Apps Script `UrlFetchApp` calls public HTTPS Cloud Run URLs using the `Authorization: Bearer <AGENT_API_TOKEN>` header stored per-teacher in `UserProperties`. If your district enforces Cloud Run IAM instead of a Bearer token, front the service with an identity-aware proxy or Apps Script OIDC token helper.

---

## Path 2 — Quick Pilot with a Paid Gemini API Key

If you prefer a paid Gemini API key (never free tier for real student work) instead of Vertex AI:

```bash
printf '%s' "YOUR_PAID_GEMINI_API_KEY" \
  | gcloud secrets create gemini-api-key --data-file=-

gcloud run deploy "${SERVICE}" \
  --source . \
  --region "${REGION}" \
  --min-instances 0 \
  --max-instances 3 \
  --memory 1Gi \
  --allow-unauthenticated \
  --set-env-vars "REVIEWER_MODE=selective,ENABLE_ADK_WEB=false" \
  --set-secrets "GEMINI_API_KEY=gemini-api-key:latest,AGENT_API_TOKEN=rubric-agent-token:latest"
```

---

## Local Docker Build & Smoke Verification

```bash
docker build -t rubric-feedback-agent:local .
docker run --rm -d --name rubric-agent-test -p 8080:8080 rubric-feedback-agent:local

curl -sS http://127.0.0.1:8080/healthz | python3 -m json.tool
docker stop rubric-agent-test
```

When running locally against live grading calls, pass `--env-file .env` and test `POST /api/v1/grade` with a synthetic rubric/submission from `benchmarks/synthetic_rubrics.json`.

---

## Connect Your Deployed Service to Google Sheets

1. Copy the Cloud Run HTTPS URL (e.g., `https://rubric-feedback-agent-xxxx.a.run.app`).
2. In your Google Sheet, open **Rubric Feedback → 1. Setup & API Key (Sidebar)**.
3. Select **Agent Mode — School Cloud Run ADK endpoint**.
4. Paste your Cloud Run base URL (or `/api/v1/grade` — `GeminiClient.gs` normalizes both `/api/v1/grade` and `/api/v1/digest` automatically).
5. Paste the `AGENT_API_TOKEN` value into **Agent Bearer Token (Optional)** (stored strictly in your personal `UserProperties`).
6. Confirm the paid-tier / Vertex AI attestation checkbox and click **Save Settings**.
