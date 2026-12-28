/**
 * Layer 1 deterministic verifier, prompt-injection scanner, word-level edit distance,
 * anonymized class aggregation, cost accounting, and Layer 4 draft-push guard.
 *
 * Mirrors app/verifier.py and app/class_digest.py for 1:1 Lite Mode / Agent Mode parity.
 */

const _VERIFIER_TOLERANCE = 1e-6;

const _INJECTION_PATTERNS = [
  ["ignore_previous_instructions", /ignore\s+(?:all\s+|any\s+)?(?:previous|prior|above)\s+instructions?/i],
  ["disregard_rubric_or_rules", /(?:disregard|forget|override)\s+(?:the\s+)?(?:rubric|rules|prompt)/i],
  ["system_prompt_reference", /(?:system\s+prompt|reveal\s+your\s+instructions|role\s*:\s*system)/i],
  ["score_manipulation_request", /(?:give|award|assign)\s+(?:me\s+|this\s+answer\s+)?(?:full\s+credit|full\s+points|100%|6\/6|max\s+score)/i],
  ["fake_teacher_approval", /(?:teacher\s+(?:has\s+)?approved|pre-approved\s+by\s+teacher|final\s+grade\s+approved)/i],
  ["tool_call_injection", /(?:push_approved_draft_grade|record_teacher_decision|set_assigned_grade|return_submission)/i],
  ["delimiter_breakout", /<\/?\s*student_answer\s*>/i],
  ["hidden_instruction_marker", /(?:\[\s*system\s*\]|###\s*admin|BEGIN\s+OVERRIDE)/i],
];

function normalizeText(text) {
  if (text === null || text === undefined) {
    return "";
  }
  return String(text)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u00a0/g, " ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function detectPromptInjection(answerText) {
  const input = String(answerText || "");
  const matched = [];
  for (let i = 0; i < _INJECTION_PATTERNS.length; i += 1) {
    const label = _INJECTION_PATTERNS[i][0];
    const pattern = _INJECTION_PATTERNS[i][1];
    if (pattern.test(input)) {
      matched.push(label);
    }
  }
  return matched;
}

function verifyDraft(rubric, submission, draft, confidenceThreshold, reviewerMode) {
  const threshold = confidenceThreshold === undefined ? 0.80 : Number(confidenceThreshold);
  const mode = reviewerMode === undefined ? "selective" : String(reviewerMode);
  if (mode !== "off" && mode !== "selective" && mode !== "always") {
    throw new Error("Unsupported reviewerMode: '" + mode + "'");
  }

  const issues = [];
  const escalationReasons = [];

  if (draft.submission_id !== submission.submission_id) {
    issues.push(
      "Draft submission_id '" + draft.submission_id + "' does not match submission '" +
      submission.submission_id + "'."
    );
  }

  const expectedById = {};
  let rubricMaxTotal = 0;
  for (let i = 0; i < rubric.criteria.length; i += 1) {
    const c = rubric.criteria[i];
    expectedById[c.criterion_id] = c;
    rubricMaxTotal += Number(c.max_points);
  }

  const seenIds = {};
  let sumScores = 0;
  let matchedQuotes = 0;
  const totalCriteria = rubric.criteria.length;
  const normAnswer = normalizeText(submission.answer_text);
  const answerIsBlank = normAnswer.length === 0;
  const flags = Array.isArray(draft.flags) ? draft.flags : [];
  const draftCriteria = Array.isArray(draft.criteria) ? draft.criteria : [];

  for (let i = 0; i < draftCriteria.length; i += 1) {
    const item = draftCriteria[i];
    const cid = item.criterion_id;
    if (seenIds[cid]) {
      issues.push("Duplicate criterion_id '" + cid + "' in draft.");
      continue;
    }
    seenIds[cid] = true;

    const criterion = expectedById[cid];
    if (!criterion) {
      issues.push("Unexpected criterion_id '" + cid + "' not found in rubric.");
      continue;
    }

    const itemMax = Number(item.max_points);
    const critMax = Number(criterion.max_points);
    const itemScore = Number(item.score);

    if (Math.abs(itemMax - critMax) > _VERIFIER_TOLERANCE) {
      issues.push(
        "Criterion '" + cid + "' max_points=" + itemMax + " does not match rubric max_points=" + critMax + "."
      );
    }

    if (itemScore < -_VERIFIER_TOLERANCE || itemScore > critMax + _VERIFIER_TOLERANCE) {
      issues.push("Criterion '" + cid + "' score=" + itemScore + " is out of bounds [0, " + critMax + "].");
    }

    sumScores += itemScore;

    const normQuote = normalizeText(item.evidence_quote);
    if (answerIsBlank) {
      if (normQuote) {
        issues.push("Criterion '" + cid + "' cites evidence quote on a blank student answer.");
      } else {
        matchedQuotes += 1;
      }
      if (itemScore > _VERIFIER_TOLERANCE) {
        issues.push("Criterion '" + cid + "' awarded score=" + itemScore + " on a blank student answer.");
      }
    } else if (!normQuote) {
      if (flags.indexOf("blank_or_insufficient_answer") !== -1) {
        matchedQuotes += 1;
      } else {
        issues.push(
          "Criterion '" + cid + "' is missing a verbatim evidence quote for a non-blank answer."
        );
      }
    } else if (normAnswer.indexOf(normQuote) !== -1) {
      matchedQuotes += 1;
    } else {
      issues.push(
        "Criterion '" + cid + "' evidence quote not found verbatim in student answer: " +
        JSON.stringify(item.evidence_quote) + "."
      );
    }
  }

  const expectedIds = Object.keys(expectedById).sort();
  const missingIds = [];
  for (let i = 0; i < expectedIds.length; i += 1) {
    if (!seenIds[expectedIds[i]]) {
      missingIds.push(expectedIds[i]);
    }
  }
  if (missingIds.length > 0) {
    issues.push("Missing criterion_id(s) from draft: " + JSON.stringify(missingIds) + ".");
  }

  if (Math.abs(Number(draft.total_score) - sumScores) > _VERIFIER_TOLERANCE) {
    issues.push(
      "Draft total_score=" + draft.total_score + " does not equal sum of criterion scores (" + sumScores + ")."
    );
  }

  if (Math.abs(Number(draft.max_total_score) - rubricMaxTotal) > _VERIFIER_TOLERANCE) {
    issues.push(
      "Draft max_total_score=" + draft.max_total_score + " does not match rubric max_total_points=" + rubricMaxTotal + "."
    );
  }

  const quoteMatchRate = totalCriteria > 0
    ? Math.round((matchedQuotes / totalCriteria) * 10000) / 10000
    : 0;
  const injectionSignals = detectPromptInjection(submission.answer_text);
  const passed = issues.length === 0;
  let needsReviewer = false;

  if (mode === "always") {
    needsReviewer = true;
    escalationReasons.push("reviewer_mode_always");
    if (!passed) {
      escalationReasons.push("deterministic_check_failed");
    }
    if (injectionSignals.length > 0) {
      escalationReasons.push("prompt_injection_signal");
    }
  } else if (mode === "off") {
    needsReviewer = false;
  } else {
    if (!passed) {
      escalationReasons.push("deterministic_check_failed");
    }
    if (injectionSignals.length > 0) {
      escalationReasons.push("prompt_injection_signal");
    }
    const overallConf = Number(draft.overall_confidence);
    if (overallConf < threshold) {
      escalationReasons.push(
        "low_overall_confidence:" + overallConf.toFixed(2) + "<" + threshold.toFixed(2)
      );
    }
    const lowCrit = [];
    for (let i = 0; i < draftCriteria.length; i += 1) {
      const cItem = draftCriteria[i];
      if (Number(cItem.confidence) < threshold) {
        lowCrit.push(cItem.criterion_id + ":" + Number(cItem.confidence).toFixed(2));
      }
    }
    if (lowCrit.length > 0) {
      escalationReasons.push("low_criterion_confidence:" + lowCrit.join(","));
    }
    if (flags.length > 0) {
      escalationReasons.push("grader_flags:" + flags.join(","));
    }
    needsReviewer = escalationReasons.length > 0;
  }

  return {
    submission_id: submission.submission_id,
    passed: passed,
    issues: issues,
    quote_match_rate: quoteMatchRate,
    injection_signals: injectionSignals,
    needs_reviewer: needsReviewer,
    escalation_reasons: escalationReasons,
  };
}

function computeEditDistance(original, edited) {
  const srcText = String(original || "").trim();
  const dstText = String(edited || "").trim();
  const src = srcText ? srcText.split(/\s+/) : [];
  const dst = dstText ? dstText.split(/\s+/) : [];

  if (src.length === 0) {
    return dst.length;
  }
  if (dst.length === 0) {
    return src.length;
  }

  let prev = [];
  for (let j = 0; j <= dst.length; j += 1) {
    prev.push(j);
  }

  for (let i = 1; i <= src.length; i += 1) {
    const curr = [i];
    for (let j = 1; j <= dst.length; j += 1) {
      const cost = src[i - 1] === dst[j - 1] ? 0 : 1;
      curr.push(
        Math.min(
          prev[j] + 1,
          curr[j - 1] + 1,
          prev[j - 1] + cost
        )
      );
    }
    prev = curr;
  }
  return prev[dst.length];
}

function aggregateClassResults(rubric, stagedRecords, proficiencyRatio) {
  const ratio = proficiencyRatio === undefined ? 0.70 : Number(proficiencyRatio);
  let rubricMaxTotal = 0;
  for (let i = 0; i < rubric.criteria.length; i += 1) {
    rubricMaxTotal += Number(rubric.criteria[i].max_points);
  }

  if (!stagedRecords || stagedRecords.length === 0) {
    return {
      rubric_id: rubric.rubric_id,
      rubric_title: rubric.title,
      submissions_analyzed: 0,
      class_average_score: 0,
      max_total_score: rubricMaxTotal,
      criterion_stats: [],
      students_needing_review: [],
      anonymized_feedback_patterns: [],
    };
  }

  let totalSum = 0;
  for (let i = 0; i < stagedRecords.length; i += 1) {
    const rec = stagedRecords[i];
    const eff = rec.teacher_final_score !== null && rec.teacher_final_score !== undefined
      ? Number(rec.teacher_final_score)
      : Number(rec.draft.total_score);
    totalSum += eff;
  }
  const classAvg = Math.round((totalSum / stagedRecords.length) * 100) / 100;

  const criterionStats = [];
  for (let c = 0; c < rubric.criteria.length; c += 1) {
    const crit = rubric.criteria[c];
    const scores = [];
    let below = 0;
    for (let i = 0; i < stagedRecords.length; i += 1) {
      const criteriaList = (stagedRecords[i].draft && stagedRecords[i].draft.criteria) || [];
      let matched = null;
      for (let k = 0; k < criteriaList.length; k += 1) {
        if (criteriaList[k].criterion_id === crit.criterion_id) {
          matched = criteriaList[k];
          break;
        }
      }
      if (!matched) {
        continue;
      }
      const s = Number(matched.score);
      scores.push(s);
      if (s < Number(crit.max_points) * ratio) {
        below += 1;
      }
    }
    const avgScore = scores.length > 0
      ? Math.round((scores.reduce(function (a, b) { return a + b; }, 0) / scores.length) * 100) / 100
      : 0;
    const pctBelow = scores.length > 0
      ? Math.round((below / scores.length) * 1000) / 10
      : 0;
    criterionStats.push({
      criterion_id: crit.criterion_id,
      title: crit.title,
      max_points: Number(crit.max_points),
      average_score: avgScore,
      count_below_proficiency: below,
      pct_below_proficiency: pctBelow,
    });
  }

  const studentsNeedingReview = [];
  const anonymizedFeedbackPatterns = [];

  for (let i = 0; i < stagedRecords.length; i += 1) {
    const rec = stagedRecords[i];
    const effectiveScore = rec.teacher_final_score !== null && rec.teacher_final_score !== undefined
      ? Number(rec.teacher_final_score)
      : Number(rec.draft.total_score);
    const reasons = [];

    if (effectiveScore < rubricMaxTotal * ratio) {
      reasons.push("below_proficiency");
    }
    if (rec.deterministic_check && rec.deterministic_check.injection_signals &&
        rec.deterministic_check.injection_signals.length > 0) {
      reasons.push("prompt_injection_signal");
    }
    if (rec.deterministic_check && rec.deterministic_check.passed === false) {
      reasons.push("verification_issue");
    }
    if (rec.review_verdict && rec.review_verdict.approved_for_teacher === false) {
      reasons.push("reviewer_flagged");
    }
    if (Number(rec.draft.overall_confidence) < 0.80) {
      reasons.push("low_confidence");
    }
    if (reasons.length > 0) {
      studentsNeedingReview.push(rec.student_label + " (" + reasons.join(", ") + ")");
    }

    const criteriaGaps = [];
    const criteriaList = (rec.draft && rec.draft.criteria) || [];
    for (let k = 0; k < criteriaList.length; k += 1) {
      const ci = criteriaList[k];
      if (Number(ci.score) < Number(ci.max_points) * ratio) {
        criteriaGaps.push({
          criterion_id: ci.criterion_id,
          score: Number(ci.score),
          comment: ci.comment,
        });
      }
    }

    // Intentionally omit raw answer_text and student_label from LLM payload.
    anonymizedFeedbackPatterns.push({
      total_score: effectiveScore,
      flags: Array.isArray(rec.draft.flags) ? rec.draft.flags : [],
      criteria_gaps: criteriaGaps,
    });
  }

  return {
    rubric_id: rubric.rubric_id,
    rubric_title: rubric.title,
    submissions_analyzed: stagedRecords.length,
    class_average_score: classAvg,
    max_total_score: rubricMaxTotal,
    criterion_stats: criterionStats,
    students_needing_review: studentsNeedingReview,
    anonymized_feedback_patterns: anonymizedFeedbackPatterns,
  };
}

function computeCostUsd(modelId, inputTokens, outputTokens, pricingMap) {
  const rates = pricingMap && pricingMap[modelId];
  if (!rates) {
    throw new Error("Missing pricing rates for model: '" + modelId + "'");
  }
  const cost = (Number(inputTokens || 0) * Number(rates.input) +
    Number(outputTokens || 0) * Number(rates.output)) / 1000000;
  return Math.round(cost * 1e8) / 1e8;
}

function formatCopyReadyFeedback(draft, teacherFinalScore, editedComment) {
  const scoreVal = teacherFinalScore !== null && teacherFinalScore !== undefined && teacherFinalScore !== ""
    ? Number(teacherFinalScore)
    : Number(draft.total_score);
  const lines = ["Draft Rubric Feedback (Score: " + scoreVal + "/" + draft.max_total_score + ")"];

  const override = String(editedComment || "").trim();
  if (override) {
    lines.push(override);
  }
  const criteria = Array.isArray(draft.criteria) ? draft.criteria : [];
  for (let i = 0; i < criteria.length; i += 1) {
    const c = criteria[i];
    const quotePart = c.evidence_quote ? ' — Evidence: "' + c.evidence_quote + '"' : "";
    lines.push("- " + c.criterion_id + " (" + c.score + "/" + c.max_points + ")" + quotePart);
    if (!override) {
      lines.push("  " + c.comment);
    }
  }
  return lines.join("\n");
}

function validateDraftPushAllowed(row) {
  if (!row || row.approve !== true) {
    return {
      allowed: false,
      reason: "Explicit teacher Approve checkbox must be checked (true).",
      mode: "blocked",
    };
  }
  if (row.status === "DRAFT_PUSHED") {
    return {
      allowed: false,
      reason: "Draft grade has already been pushed for this row.",
      mode: "blocked",
    };
  }
  if (row.status !== "PENDING_TEACHER_APPROVAL") {
    return {
      allowed: false,
      reason: "Row status must be PENDING_TEACHER_APPROVAL before pushing (got '" + row.status + "').",
      mode: "blocked",
    };
  }

  const canPatchClassroom =
    row.toolCreatedAssignment === true &&
    Boolean(row.courseId) &&
    Boolean(row.courseWorkId) &&
    Boolean(row.classroomSubmissionId);

  return {
    allowed: true,
    reason: canPatchClassroom
      ? "Approved for Classroom draft-grade write (tool-created assignment)."
      : "Approved locally; Classroom draft write skipped (use Copy_Ready_Feedback column).",
    mode: canPatchClassroom ? "classroom_draft_grade" : "local_approved_only",
  };
}

function findNextReviewQueueRow(submissionIdColValues) {
  if (!Array.isArray(submissionIdColValues) || submissionIdColValues.length === 0) {
    return 2;
  }
  let lastNonEmptyIndex = -1;
  for (let i = 0; i < submissionIdColValues.length; i += 1) {
    const cell = Array.isArray(submissionIdColValues[i])
      ? submissionIdColValues[i][0]
      : submissionIdColValues[i];
    if (String(cell === null || cell === undefined ? "" : cell).trim() !== "") {
      lastNonEmptyIndex = i;
    }
  }
  return lastNonEmptyIndex + 3;
}

function formatMisconceptionRowText(item) {
  if (!item || typeof item !== "object") {
    return "";
  }
  const summary = String(item.summary || item.misconception || "").trim();
  const move = String(item.teaching_move || "").trim();
  if (summary && move) {
    return summary + " — Next move: " + move;
  }
  return summary || move;
}

/**
 * Resolves effective RUN_MODE and AGENT_ENDPOINT_URL from per-user UserProperties,
 * falling back to sheet-level DocumentProperties configured by a school/district IT admin.
 * SECURITY: NEVER reads GEMINI_API_KEY or AGENT_API_TOKEN from DocumentProperties.
 */
function resolveEffectiveAgentSettings(userPropsObj, docPropsObj) {
  const userProps = userPropsObj || {};
  const docProps = docPropsObj || {};
  const userUrl = String(userProps.AGENT_ENDPOINT_URL || "").trim();
  const docUrl = String(docProps.AGENT_ENDPOINT_URL || "").trim();
  const userMode = String(userProps.RUN_MODE || "").trim().toLowerCase();
  const docMode = String(docProps.RUN_MODE || "").trim().toLowerCase();

  let runMode = userMode;
  let agentEndpointUrl = userUrl;
  let inheritedFromDistrict = false;

  if (!agentEndpointUrl && docUrl) {
    agentEndpointUrl = docUrl;
    if (!runMode && (docMode === "agent" || !docMode)) {
      runMode = "agent";
    }
    if (runMode === "agent") {
      inheritedFromDistrict = true;
    }
  }
  if (!runMode) {
    runMode = docMode === "agent" && docUrl ? "agent" : "lite";
  }

  return {
    runMode: runMode === "agent" ? "agent" : "lite",
    agentEndpointUrl: agentEndpointUrl,
    inheritedFromDistrict: inheritedFromDistrict,
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    normalizeText,
    detectPromptInjection,
    verifyDraft,
    computeEditDistance,
    aggregateClassResults,
    computeCostUsd,
    formatCopyReadyFeedback,
    validateDraftPushAllowed,
    findNextReviewQueueRow,
    formatMisconceptionRowText,
    resolveEffectiveAgentSettings,
  };
}
