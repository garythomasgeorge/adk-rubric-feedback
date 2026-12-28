/**
 * Paid Gemini REST v1beta structured-output client (Lite Mode) and optional
 * ADK Cloud Run proxy client (Agent Mode).
 *
 * Uses x-goog-api-key header (never query-string API keys) and bills thinking tokens
 * at output token rates to match Gemini 3/4 published pricing.
 */

function convertToGeminiSchema(jsonSchema) {
  if (!jsonSchema || typeof jsonSchema !== "object") {
    return {};
  }
  const typeMap = {
    object: "OBJECT",
    array: "ARRAY",
    string: "STRING",
    number: "NUMBER",
    integer: "INTEGER",
    boolean: "BOOLEAN",
  };
  const out = {};
  if (jsonSchema.type && typeMap[String(jsonSchema.type).toLowerCase()]) {
    out.type = typeMap[String(jsonSchema.type).toLowerCase()];
  }
  if (jsonSchema.description !== undefined) {
    out.description = jsonSchema.description;
  }
  if (Array.isArray(jsonSchema.enum)) {
    out.enum = jsonSchema.enum.slice();
  }
  if (jsonSchema.minimum !== undefined) {
    out.minimum = jsonSchema.minimum;
  }
  if (jsonSchema.maximum !== undefined) {
    out.maximum = jsonSchema.maximum;
  }
  if (Array.isArray(jsonSchema.required)) {
    out.required = jsonSchema.required.slice();
  }
  if (jsonSchema.properties && typeof jsonSchema.properties === "object") {
    out.properties = {};
    const keys = Object.keys(jsonSchema.properties);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      out.properties[k] = convertToGeminiSchema(jsonSchema.properties[k]);
    }
  }
  if (jsonSchema.items && typeof jsonSchema.items === "object") {
    out.items = convertToGeminiSchema(jsonSchema.items);
  }
  return out;
}

function stripJsonFences(rawText) {
  const cleaned = String(rawText || "").trim();
  if (cleaned.indexOf("```") === 0) {
    return cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  }
  return cleaned;
}

function buildGraderUserPrompt(rubric, submission) {
  return [
    "Rubric JSON:",
    JSON.stringify(rubric, null, 2),
    "",
    "Submission ID: " + submission.submission_id,
    "Student Label: " + submission.student_label,
    "",
    "<student_answer>",
    String(submission.answer_text || ""),
    "</student_answer>",
    "",
    "Score every criterion strictly against the rubric. Copy exact verbatim substrings from inside <student_answer>...</student_answer> as evidence_quote.",
  ].join("\n");
}

function buildReviewerUserPrompt(rubric, submission, draft, detCheck) {
  return [
    "Rubric JSON:",
    JSON.stringify(rubric, null, 2),
    "",
    "<student_answer>",
    String(submission.answer_text || ""),
    "</student_answer>",
    "",
    "Draft Evaluation JSON:",
    JSON.stringify(draft, null, 2),
    "",
    "Deterministic Verification Result JSON:",
    JSON.stringify(detCheck, null, 2),
    "",
    "Audit all five dimensions and return ReviewVerdict JSON.",
  ].join("\n");
}

function buildRevisionUserPrompt(spec, rubric, submission, previousDraft, detCheck, reviewVerdict) {
  const template = spec.prompts.grader_revision_template;
  const reviewerText = reviewVerdict
    ? JSON.stringify(reviewVerdict, null, 2)
    : "No LLM reviewer feedback (triggered by deterministic checks).";
  const revisionBlock = template
    .replace("{previous_draft_json}", JSON.stringify(previousDraft, null, 2))
    .replace("{deterministic_issues}", JSON.stringify(detCheck.issues || [], null, 2))
    .replace("{reviewer_feedback}", reviewerText);
  return [
    "Rubric JSON:",
    JSON.stringify(rubric, null, 2),
    "",
    "Submission ID: " + submission.submission_id,
    "<student_answer>",
    String(submission.answer_text || ""),
    "</student_answer>",
    "",
    revisionBlock,
  ].join("\n");
}

function _defaultSleep(ms) {
  if (typeof Utilities !== "undefined" && Utilities.sleep) {
    Utilities.sleep(ms);
  }
}

function callGeminiStructured(
  apiKey,
  modelId,
  systemInstruction,
  userPrompt,
  responseSchema,
  fetchFn,
  sleepFn
) {
  if (!apiKey || !String(apiKey).trim()) {
    throw new Error("Missing paid Gemini API key. Open Rubric Feedback -> 1. Setup & API Key.");
  }
  const doFetch = fetchFn || UrlFetchApp.fetch;
  const doSleep = sleepFn || _defaultSleep;
  const url =
    "https://generativelanguage.googleapis.com/v1beta/models/" +
    encodeURIComponent(modelId) +
    ":generateContent";
  const thinkingLevel = modelId.indexOf("flash-lite") !== -1 ? "minimal" : "low";

  const payload = {
    systemInstruction: {
      parts: [{ text: systemInstruction }],
    },
    contents: [
      {
        role: "user",
        parts: [{ text: userPrompt }],
      },
    ],
    generationConfig: {
      temperature: 0.0,
      responseMimeType: "application/json",
      responseSchema: convertToGeminiSchema(responseSchema),
      thinkingConfig: {
        thinkingLevel: thinkingLevel,
      },
    },
  };

  const options = {
    method: "post",
    contentType: "application/json",
    headers: {
      "x-goog-api-key": String(apiKey).trim(),
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  };

  const retryDelays = [1000, 2000, 4000];
  let response = null;
  let statusCode = 0;
  let bodyText = "";

  for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
    response = doFetch(url, options);
    statusCode = response.getResponseCode();
    bodyText = response.getContentText();

    if (statusCode >= 200 && statusCode < 300) {
      break;
    }
    const transient = statusCode === 429 || statusCode === 500 || statusCode === 503;
    if (!transient || attempt === retryDelays.length) {
      throw new Error("Gemini API error HTTP " + statusCode + ": " + bodyText.slice(0, 300));
    }
    doSleep(retryDelays[attempt]);
  }

  const parsedBody = JSON.parse(bodyText);
  const candidates = parsedBody.candidates || [];
  const parts = (candidates[0] && candidates[0].content && candidates[0].content.parts) || [];
  let rawText = "";
  for (let i = 0; i < parts.length; i += 1) {
    if (parts[i].text && !parts[i].thought) {
      rawText += parts[i].text;
    }
  }
  const usage = parsedBody.usageMetadata || {};
  const inputTokens = Number(usage.promptTokenCount || 0);
  const candidatesTokens = Number(usage.candidatesTokenCount || 0);
  const thoughtsTokens = Number(usage.thoughtsTokenCount || 0);
  const outputTokens = candidatesTokens + thoughtsTokens;

  return {
    parsed: JSON.parse(stripJsonFences(rawText)),
    inputTokens: inputTokens,
    outputTokens: outputTokens,
    modelId: modelId,
  };
}

function gradeSubmissionLiteMode(apiKey, rubric, submission, options, fetchFn, sleepFn) {
  const opts = options || {};
  const spec = opts.spec || RUBRIC_SPEC;
  const graderModel = opts.graderModel || spec.models.defaults.grader;
  const reviewerModel = opts.reviewerModel || spec.models.defaults.reviewer;
  const reviewerMode = opts.reviewerMode || "selective";
  const confidenceThreshold = opts.confidenceThreshold === undefined
    ? 0.80
    : Number(opts.confidenceThreshold);
  const pricing = spec.models.pricing_usd_per_1m_tokens;

  let totalCostUsd = 0;
  let calls = 0;

  const graderCall = callGeminiStructured(
    apiKey,
    graderModel,
    spec.prompts.grader_system,
    buildGraderUserPrompt(rubric, submission),
    spec.output_schemas.GraderDraft,
    fetchFn,
    sleepFn
  );
  calls += 1;
  totalCostUsd += computeCostUsd(graderModel, graderCall.inputTokens, graderCall.outputTokens, pricing);

  let draft = graderCall.parsed;
  let detCheck = verifyDraft(rubric, submission, draft, confidenceThreshold, reviewerMode);
  let reviewVerdict = null;
  let revised = false;

  if (detCheck.needs_reviewer) {
    const reviewerCall = callGeminiStructured(
      apiKey,
      reviewerModel,
      spec.prompts.reviewer_system,
      buildReviewerUserPrompt(rubric, submission, draft, detCheck),
      spec.output_schemas.ReviewVerdict,
      fetchFn,
      sleepFn
    );
    calls += 1;
    totalCostUsd += computeCostUsd(
      reviewerModel,
      reviewerCall.inputTokens,
      reviewerCall.outputTokens,
      pricing
    );
    reviewVerdict = reviewerCall.parsed;
  }

  const shouldRevise = !detCheck.passed || (reviewVerdict && reviewVerdict.approved_for_teacher === false);
  if (shouldRevise) {
    const revisionCall = callGeminiStructured(
      apiKey,
      graderModel,
      spec.prompts.grader_system,
      buildRevisionUserPrompt(spec, rubric, submission, draft, detCheck, reviewVerdict),
      spec.output_schemas.GraderDraft,
      fetchFn,
      sleepFn
    );
    calls += 1;
    totalCostUsd += computeCostUsd(
      graderModel,
      revisionCall.inputTokens,
      revisionCall.outputTokens,
      pricing
    );
    draft = revisionCall.parsed;
    detCheck = verifyDraft(rubric, submission, draft, confidenceThreshold, reviewerMode);
    revised = true;
  }

  return {
    draft: draft,
    deterministicCheck: detCheck,
    reviewVerdict: reviewVerdict,
    revised: revised,
    totalCostUsd: Math.round(totalCostUsd * 1e8) / 1e8,
    calls: calls,
  };
}

function resolveAgentEndpointUrl(baseOrFullUrl, routePath) {
  const cleanUrl = String(baseOrFullUrl || "").trim().replace(/\/+$/, "");
  if (cleanUrl.indexOf("https://") !== 0) {
    throw new Error("Agent Mode endpoint URL must start with https://");
  }
  const normalizedRoute = routePath.indexOf("/") === 0 ? routePath : "/" + routePath;
  const baseUrl = cleanUrl.replace(/\/api\/v1\/(?:grade|digest)$/, "");
  return baseUrl + normalizedRoute;
}

function gradeSubmissionAgentMode(endpointUrl, bearerToken, rubric, submission, options, fetchFn) {
  let opts = options;
  let doFetch = fetchFn;
  if (typeof options === "function") {
    doFetch = options;
    opts = {};
  }
  opts = opts || {};
  doFetch = doFetch || UrlFetchApp.fetch;

  const targetUrl = resolveAgentEndpointUrl(endpointUrl, "/api/v1/grade");
  const headers = { "Content-Type": "application/json" };
  if (bearerToken && String(bearerToken).trim()) {
    headers.Authorization = "Bearer " + String(bearerToken).trim();
  }
  const bodyObj = { rubric: rubric, submission: submission };
  if (opts.reviewerMode) {
    bodyObj.reviewer_mode = opts.reviewerMode;
  }
  const response = doFetch(targetUrl, {
    method: "post",
    contentType: "application/json",
    headers: headers,
    payload: JSON.stringify(bodyObj),
    muteHttpExceptions: true,
  });
  const statusCode = response.getResponseCode();
  const bodyText = response.getContentText();
  if (statusCode < 200 || statusCode >= 300) {
    throw new Error("Agent Mode endpoint error HTTP " + statusCode + ": " + bodyText.slice(0, 300));
  }
  return JSON.parse(bodyText);
}

function generateClassReteachDigestAgentMode(
  endpointUrl,
  bearerToken,
  rubric,
  anonymizedAggregate,
  fetchFn
) {
  const targetUrl = resolveAgentEndpointUrl(endpointUrl, "/api/v1/digest");
  const doFetch = fetchFn || UrlFetchApp.fetch;
  const headers = { "Content-Type": "application/json" };
  if (bearerToken && String(bearerToken).trim()) {
    headers.Authorization = "Bearer " + String(bearerToken).trim();
  }
  const response = doFetch(targetUrl, {
    method: "post",
    contentType: "application/json",
    headers: headers,
    payload: JSON.stringify({
      rubric: rubric,
      anonymized_aggregate: anonymizedAggregate,
    }),
    muteHttpExceptions: true,
  });
  const statusCode = response.getResponseCode();
  const bodyText = response.getContentText();
  if (statusCode < 200 || statusCode >= 300) {
    throw new Error("Agent Mode digest error HTTP " + statusCode + ": " + bodyText.slice(0, 300));
  }
  const parsed = JSON.parse(bodyText);
  return {
    digest: parsed.digest,
    costUsd: Number(parsed.costUsd || 0),
  };
}

function generateClassReteachDigest(apiKey, rubric, anonymizedAggregate, modelId, fetchFn, sleepFn) {
  const spec = RUBRIC_SPEC;
  const digestModel = modelId || spec.models.defaults.digest;
  const userPrompt = [
    "Rubric Metadata:",
    JSON.stringify({
      rubric_id: rubric.rubric_id,
      title: rubric.title,
      grade_band: rubric.grade_band,
      subject: rubric.subject,
    }, null, 2),
    "",
    "Anonymized Class Aggregation (no raw student answers):",
    JSON.stringify(anonymizedAggregate, null, 2),
    "",
    "Return ClassDigest JSON.",
  ].join("\n");

  const result = callGeminiStructured(
    apiKey,
    digestModel,
    spec.prompts.class_digest_system,
    userPrompt,
    spec.output_schemas.ClassDigest,
    fetchFn,
    sleepFn
  );
  const costUsd = computeCostUsd(
    digestModel,
    result.inputTokens,
    result.outputTokens,
    spec.models.pricing_usd_per_1m_tokens
  );
  return {
    digest: result.parsed,
    costUsd: costUsd,
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    convertToGeminiSchema,
    stripJsonFences,
    buildGraderUserPrompt,
    buildReviewerUserPrompt,
    buildRevisionUserPrompt,
    callGeminiStructured,
    resolveAgentEndpointUrl,
    gradeSubmissionLiteMode,
    gradeSubmissionAgentMode,
    generateClassReteachDigestAgentMode,
    generateClassReteachDigest,
  };
}
