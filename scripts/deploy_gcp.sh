#!/usr/bin/env bash
set -euo pipefail

# One-command deployment to your own Google Cloud project (Cloud Run + Vertex AI or Paid Key).
# Usage:
#   PROJECT_ID=my-school-gcp ./scripts/deploy_gcp.sh
#   AUTH_MODE=apikey GEMINI_API_KEY=... PROJECT_ID=my-pilot ./scripts/deploy_gcp.sh

REGION="${REGION:-us-central1}"
SERVICE="${SERVICE:-rubric-feedback-agent}"
AUTH_MODE="${AUTH_MODE:-vertex}"
SA_NAME="${SA_NAME:-rubric-agent-sa}"
TOKEN_SECRET="${TOKEN_SECRET:-rubric-agent-token}"
PROJECT_ID="${PROJECT_ID:-$(gcloud config get-value project 2>/dev/null || true)}"

if [[ -z "${PROJECT_ID}" || "${PROJECT_ID}" == "(unset)" ]]; then
  read -r -p "Enter your Google Cloud Project ID: " PROJECT_ID
fi
if [[ -z "${PROJECT_ID}" ]]; then
  echo "Error: PROJECT_ID is required." >&2
  exit 1
fi

echo "==> Configuring project '${PROJECT_ID}' (region=${REGION}, service=${SERVICE}, mode=${AUTH_MODE})"
gcloud config set project "${PROJECT_ID}" >/dev/null

echo "==> Enabling required Google Cloud APIs..."
gcloud services enable \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  aiplatform.googleapis.com \
  secretmanager.googleapis.com \
  --quiet

SA_EMAIL="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
if ! gcloud iam service-accounts describe "${SA_EMAIL}" >/dev/null 2>&1; then
  echo "==> Creating runtime service account '${SA_EMAIL}'..."
  gcloud iam service-accounts create "${SA_NAME}" \
    --display-name="Rubric Feedback Agent Runtime" \
    --quiet
fi

gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/aiplatform.user" \
  --condition=None \
  --quiet >/dev/null

CREATED_FRESH_TOKEN=""
if ! gcloud secrets describe "${TOKEN_SECRET}" >/dev/null 2>&1; then
  echo "==> Creating Bearer token secret '${TOKEN_SECRET}'..."
  FRESH_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
  printf '%s' "${FRESH_TOKEN}" | gcloud secrets create "${TOKEN_SECRET}" --data-file=- --quiet
  CREATED_FRESH_TOKEN="${FRESH_TOKEN}"
fi

gcloud secrets add-iam-policy-binding "${TOKEN_SECRET}" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/secretmanager.secretAccessor" \
  --quiet >/dev/null

ENV_VARS="REVIEWER_MODE=selective,ENABLE_ADK_WEB=false"
SECRETS_FLAG="AGENT_API_TOKEN=${TOKEN_SECRET}:latest"

if [[ "${AUTH_MODE}" == "vertex" ]]; then
  ENV_VARS="${ENV_VARS},GOOGLE_GENAI_USE_VERTEXAI=true,GOOGLE_CLOUD_PROJECT=${PROJECT_ID},GOOGLE_CLOUD_LOCATION=${REGION}"
elif [[ "${AUTH_MODE}" == "apikey" ]]; then
  if [[ -z "${GEMINI_API_KEY:-}" ]]; then
    read -r -s -p "Enter your PAID Gemini API key (never free tier for student work): " GEMINI_API_KEY
    echo ""
  fi
  if [[ -z "${GEMINI_API_KEY}" ]]; then
    echo "Error: GEMINI_API_KEY is required when AUTH_MODE=apikey." >&2
    exit 1
  fi
  KEY_SECRET="${KEY_SECRET:-gemini-api-key}"
  if ! gcloud secrets describe "${KEY_SECRET}" >/dev/null 2>&1; then
    printf '%s' "${GEMINI_API_KEY}" | gcloud secrets create "${KEY_SECRET}" --data-file=- --quiet
  else
    printf '%s' "${GEMINI_API_KEY}" | gcloud secrets versions add "${KEY_SECRET}" --data-file=- --quiet
  fi
  gcloud secrets add-iam-policy-binding "${KEY_SECRET}" \
    --member="serviceAccount:${SA_EMAIL}" \
    --role="roles/secretmanager.secretAccessor" \
    --quiet >/dev/null
  SECRETS_FLAG="${SECRETS_FLAG},GEMINI_API_KEY=${KEY_SECRET}:latest"
else
  echo "Error: AUTH_MODE must be 'vertex' or 'apikey' (got '${AUTH_MODE}')." >&2
  exit 1
fi

echo "==> Deploying Cloud Run service '${SERVICE}' from source..."
gcloud run deploy "${SERVICE}" \
  --source . \
  --region "${REGION}" \
  --service-account "${SA_EMAIL}" \
  --min-instances 0 \
  --max-instances 5 \
  --memory 1Gi \
  --cpu 1 \
  --timeout 120 \
  --allow-unauthenticated \
  --set-env-vars "${ENV_VARS}" \
  --set-secrets "${SECRETS_FLAG}" \
  --quiet

SERVICE_URL="$(gcloud run services describe "${SERVICE}" --region "${REGION}" --format='value(status.url)')"

echo "==> Checking ${SERVICE_URL}/healthz ..."
curl -fsS "${SERVICE_URL}/healthz"
echo ""
echo ""
echo "Deployment complete (runs strictly inside GCP project '${PROJECT_ID}'):"
echo "  Teacher Web UI URL:    ${SERVICE_URL}/"
echo "  Sheets Agent Mode URL: ${SERVICE_URL}"
if [[ -n "${CREATED_FRESH_TOKEN}" ]]; then
  echo "  Fresh AGENT_API_TOKEN (save now; stored in Secret Manager '${TOKEN_SECRET}'):"
  echo "    ${CREATED_FRESH_TOKEN}"
else
  echo "  Reused existing Secret Manager secret '${TOKEN_SECRET}'."
  echo "  To view it later: gcloud secrets versions access latest --secret=${TOKEN_SECRET}"
fi
