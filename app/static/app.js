(() => {
  "use strict";

  const TOKEN_STORAGE_KEY = "rubric_feedback_agent_token";

  const state = {
    rubrics: [],
    allSubmissions: [],
    demoInjection: null,
    activeRubric: null,
    rows: [],
    auditLog: [],
    digest: null,
    totalCostUsd: 0,
    authRequired: false,
    gradingInProgress: false,
  };

  // DOM refs
  const els = {
    healthBadge: document.getElementById("health-badge"),
    reviewerModeSelect: document.getElementById("reviewer-mode-select"),
    tokenBtn: document.getElementById("token-btn"),
    announcer: document.getElementById("live-announcer"),
    tabs: Array.from(document.querySelectorAll('[role="tab"]')),
    panels: {
      "tab-queue": document.getElementById("panel-queue"),
      "tab-rubric": document.getElementById("panel-rubric"),
      "tab-audit": document.getElementById("panel-audit"),
      "tab-digest": document.getElementById("panel-digest"),
    },
    queueCount: document.getElementById("queue-count"),
    auditCount: document.getElementById("audit-count"),
    loadSampleBtn: document.getElementById("load-sample-btn"),
    emptyLoadSampleBtn: document.getElementById("empty-load-sample-btn"),
    csvImportInput: document.getElementById("csv-import-input"),
    addAnswerBtn: document.getElementById("add-answer-btn"),
    clearQueueBtn: document.getElementById("clear-queue-btn"),
    draftAllBtn: document.getElementById("draft-all-btn"),
    exportApprovedBtn: document.getElementById("export-approved-btn"),
    activeRubricLabel: document.getElementById("active-rubric-label"),
    sessionCostLabel: document.getElementById("session-cost-label"),
    progressWrap: document.getElementById("progress-wrap"),
    progressText: document.getElementById("progress-text"),
    draftProgress: document.getElementById("draft-progress"),
    queueFeedback: document.getElementById("queue-feedback"),
    queueTbody: document.getElementById("queue-tbody"),
    rubricPresetSelect: document.getElementById("rubric-preset-select"),
    rubricTitleInput: document.getElementById("rubric-title-input"),
    rubricGradeInput: document.getElementById("rubric-grade-input"),
    rubricSubjectInput: document.getElementById("rubric-subject-input"),
    rubricPromptInput: document.getElementById("rubric-prompt-input"),
    rubricMechanicsCheckbox: document.getElementById("rubric-mechanics-checkbox"),
    criteriaContainer: document.getElementById("criteria-container"),
    kpiDecisions: document.getElementById("kpi-decisions"),
    kpiAcceptance: document.getElementById("kpi-acceptance"),
    kpiOverride: document.getElementById("kpi-override"),
    kpiCost: document.getElementById("kpi-cost"),
    auditTbody: document.getElementById("audit-tbody"),
    generateDigestBtn: document.getElementById("generate-digest-btn"),
    digestFeedback: document.getElementById("digest-feedback"),
    digestSummaryLine: document.getElementById("digest-summary-line"),
    digestBars: document.getElementById("digest-bars"),
    digestAiCard: document.getElementById("digest-ai-card"),
    digestMisconceptions: document.getElementById("digest-misconceptions"),
    digestPlan: document.getElementById("digest-plan"),
    addAnswerDialog: document.getElementById("add-answer-dialog"),
    addAnswerForm: document.getElementById("add-answer-form"),
    newStudentLabel: document.getElementById("new-student-label"),
    newAnswerText: document.getElementById("new-answer-text"),
    confirmExportDialog: document.getElementById("confirm-export-dialog"),
    confirmExportBody: document.getElementById("confirm-export-body"),
    tokenDialog: document.getElementById("token-dialog"),
    tokenForm: document.getElementById("token-form"),
    bearerTokenInput: document.getElementById("bearer-token-input"),
  };

  function el(tag, attrs, text) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (k === "className") node.className = v;
        else if (k === "disabled") node.disabled = Boolean(v);
        else if (k === "checked") node.checked = Boolean(v);
        else if (v !== undefined && v !== null) node.setAttribute(k, String(v));
      }
    }
    if (text !== undefined && text !== null) {
      node.textContent = String(text);
    }
    return node;
  }

  function clearChildren(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function announce(msg) {
    els.announcer.textContent = "";
    setTimeout(() => {
      els.announcer.textContent = msg;
    }, 80);
  }

  function showBanner(bannerEl, text, kind) {
    if (!text) {
      bannerEl.hidden = true;
      bannerEl.textContent = "";
      bannerEl.className = "feedback-banner";
      return;
    }
    bannerEl.hidden = false;
    bannerEl.textContent = text;
    bannerEl.className = "feedback-banner " + (kind || "");
  }

  function getStoredToken() {
    try {
      return sessionStorage.getItem(TOKEN_STORAGE_KEY) || "";
    } catch (_err) {
      return "";
    }
  }

  function setStoredToken(val) {
    try {
      if (val) sessionStorage.setItem(TOKEN_STORAGE_KEY, val);
      else sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    } catch (_err) {
      // sessionStorage unavailable
    }
  }

  function buildHeaders() {
    const headers = { "Content-Type": "application/json" };
    const tok = getStoredToken();
    if (tok) headers.Authorization = "Bearer " + tok;
    return headers;
  }

  function computeEditDistance(original, edited) {
    const srcText = String(original || "").trim();
    const dstText = String(edited || "").trim();
    const src = srcText ? srcText.split(/\s+/) : [];
    const dst = dstText ? dstText.split(/\s+/) : [];
    if (!src.length) return dst.length;
    if (!dst.length) return src.length;
    let prev = Array.from({ length: dst.length + 1 }, (_v, i) => i);
    for (let i = 1; i <= src.length; i += 1) {
      const curr = [i];
      for (let j = 1; j <= dst.length; j += 1) {
        const cost = src[i - 1] === dst[j - 1] ? 0 : 1;
        curr.push(Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost));
      }
      prev = curr;
    }
    return prev[dst.length];
  }

  function parseCsv(rawText) {
    const rows = [];
    let cur = [];
    let field = "";
    let inQuotes = false;
    for (let i = 0; i < rawText.length; i += 1) {
      const ch = rawText[i];
      if (inQuotes) {
        if (ch === '"' && rawText[i + 1] === '"') {
          field += '"';
          i += 1;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        cur.push(field);
        field = "";
      } else if (ch === "\n") {
        cur.push(field.replace(/\r$/, ""));
        rows.push(cur);
        cur = [];
        field = "";
      } else {
        field += ch;
      }
    }
    if (field.length > 0 || cur.length > 0) {
      cur.push(field.replace(/\r$/, ""));
      rows.push(cur);
    }
    return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
  }

  function csvEscape(value) {
    const s = String(value === undefined || value === null ? "" : value);
    if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function formatCopyReady(row) {
    const finalScore = row.teacherFinalScore !== "" ? Number(row.teacherFinalScore) : row.draft.total_score;
    const lines = ["Draft Rubric Feedback (Score: " + finalScore + "/" + row.draft.max_total_score + ")"];
    if (row.editedComment.trim() !== row.originalComment.trim()) {
      lines.push(row.editedComment.trim());
    }
    for (const c of row.draft.criteria) {
      const q = c.evidence_quote ? ' — Evidence: "' + c.evidence_quote + '"' : "";
      lines.push("- " + c.criterion_id + " (" + c.score + "/" + c.max_points + ")" + q);
      if (row.editedComment.trim() === row.originalComment.trim()) {
        lines.push("  " + c.comment);
      }
    }
    return lines.join("\n");
  }

  async function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(text);
        return;
      } catch (_err) {
        // Fall through to execCommand fallback
      }
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
    } finally {
      ta.remove();
    }
  }

  function selectTab(targetTab) {
    for (const tab of els.tabs) {
      const isSelected = tab === targetTab;
      tab.setAttribute("aria-selected", isSelected ? "true" : "false");
      tab.tabIndex = isSelected ? 0 : -1;
      const panel = els.panels[tab.id];
      if (panel) panel.hidden = !isSelected;
    }
    targetTab.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  for (const tab of els.tabs) {
    tab.addEventListener("click", () => selectTab(tab));
    tab.addEventListener("keydown", (e) => {
      const idx = els.tabs.indexOf(tab);
      let nextIdx = -1;
      if (e.key === "ArrowRight") nextIdx = (idx + 1) % els.tabs.length;
      else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + els.tabs.length) % els.tabs.length;
      else if (e.key === "Home") nextIdx = 0;
      else if (e.key === "End") nextIdx = els.tabs.length - 1;
      if (nextIdx !== -1) {
        e.preventDefault();
        els.tabs[nextIdx].focus();
        selectTab(els.tabs[nextIdx]);
      }
    });
  }

  function syncCounters() {
    els.queueCount.textContent = String(state.rows.length);
    els.auditCount.textContent = String(state.auditLog.length);
    els.sessionCostLabel.textContent = "$" + state.totalCostUsd.toFixed(4);
    const hasUngraded = state.rows.some((r) => r.status === "UNGRADED");
    const hasApproved = state.rows.some((r) => r.approve && r.status === "PENDING_TEACHER_APPROVAL");
    const hasDrafted = state.rows.some((r) => Boolean(r.draft));
    els.clearQueueBtn.disabled = state.gradingInProgress || state.rows.length === 0;
    els.draftAllBtn.disabled = state.gradingInProgress || !hasUngraded;
    els.exportApprovedBtn.disabled = state.gradingInProgress || !hasApproved;
    els.generateDigestBtn.disabled = !hasDrafted;
  }

  function renderRubricTab() {
    if (!state.activeRubric) return;
    const r = state.activeRubric;
    els.activeRubricLabel.textContent = r.title;
    els.rubricTitleInput.value = r.title;
    els.rubricGradeInput.value = r.grade_band;
    els.rubricSubjectInput.value = r.subject;
    els.rubricPromptInput.value = r.prompt;
    els.rubricMechanicsCheckbox.checked = Boolean(r.evaluate_writing_mechanics);

    clearChildren(els.criteriaContainer);
    for (const c of r.criteria) {
      const wrap = el("div", { className: "criterion-row" });
      const head = el("div", { className: "criterion-header" });
      head.appendChild(el("div", { className: "criterion-title" }, c.title + " (" + c.criterion_id + ")"));
      head.appendChild(el("span", { className: "badge" }, "Max " + c.max_points + " pts"));
      wrap.appendChild(head);
      wrap.appendChild(el("p", { className: "field-hint" }, c.description));

      const ul = el("ul", { className: "level-list" });
      for (const lvl of c.levels) {
        const li = el("li");
        li.appendChild(el("strong", null, lvl.points + " pt — " + lvl.label + ": "));
        li.appendChild(document.createTextNode(lvl.description));
        ul.appendChild(li);
      }
      wrap.appendChild(ul);
      els.criteriaContainer.appendChild(wrap);
    }
  }

  function renderQueue() {
    clearChildren(els.queueTbody);
    if (!state.rows.length) {
      const tr = el("tr");
      const td = el("td", { colspan: "7" });
      const empty = el("div", { className: "empty-state" });
      empty.appendChild(el("h2", null, "No submissions loaded yet"));
      empty.appendChild(
        el(
          "p",
          null,
          "Load the built-in Grade 7 Photosynthesis class (includes one prompt-injection safety test) or upload a Google Forms CSV export to start drafting grounded feedback."
        )
      );
      const btn = el("button", { type: "button", className: "btn btn-primary" }, "Load Sample Class");
      btn.addEventListener("click", loadSampleClass);
      empty.appendChild(btn);
      td.appendChild(empty);
      tr.appendChild(td);
      els.queueTbody.appendChild(tr);
      syncCounters();
      return;
    }

    for (const row of state.rows) {
      const hasInjection = Boolean(
        row.deterministicCheck &&
          Array.isArray(row.deterministicCheck.injection_signals) &&
          row.deterministicCheck.injection_signals.length > 0
      );
      const tr = el("tr");
      if (hasInjection) tr.className = "row-injection";
      else if (row.status === "DRAFT_PUSHED") tr.className = "row-pushed";
      else if (row.approve) tr.className = "row-approved";

      // 1. Student & Answer
      const tdStudent = el("td");
      const meta = el("div", { className: "student-meta" });
      meta.appendChild(el("span", { className: "student-name" }, row.studentLabel));
      meta.appendChild(el("span", { className: "student-id" }, row.submissionId + " · " + row.source));
      meta.appendChild(el("p", { className: "student-answer" }, row.answerText));
      tdStudent.appendChild(meta);
      tr.appendChild(tdStudent);

      // 2. Verbatim Evidence Quotes
      const tdQuotes = el("td", { className: "quotes-cell" });
      if (row.draft && Array.isArray(row.draft.criteria)) {
        for (const c of row.draft.criteria) {
          const qi = el("div", { className: "quote-item" });
          qi.appendChild(el("span", { className: "quote-crit" }, c.criterion_id));
          qi.appendChild(
            document.createTextNode(c.evidence_quote ? '"' + c.evidence_quote + '"' : "(no quote)")
          );
          tdQuotes.appendChild(qi);
        }
      } else {
        tdQuotes.appendChild(el("span", { className: "field-hint" }, "Awaiting draft"));
      }
      tr.appendChild(tdQuotes);

      // 3. Draft Comment (Editable)
      const tdComment = el("td");
      if (row.draft) {
        const ta = el("textarea", {
          className: "comment-textarea",
          "aria-label": "Draft comment for " + row.studentLabel,
        });
        ta.value = row.editedComment;
        ta.disabled = row.status === "DRAFT_PUSHED";
        ta.addEventListener("input", () => {
          row.editedComment = ta.value;
        });
        tdComment.appendChild(ta);
      } else {
        tdComment.appendChild(el("span", { className: "field-hint" }, "Run Draft All Ungraded"));
      }
      tr.appendChild(tdComment);

      // 4. Suggested Score
      const tdScore = el("td");
      if (row.draft) {
        const box = el("div", { className: "score-box" }, row.draft.total_score + " / " + row.draft.max_total_score);
        const sub = el(
          "span",
          { className: "score-sub" },
          "conf " + Number(row.draft.overall_confidence).toFixed(2)
        );
        box.appendChild(sub);
        tdScore.appendChild(box);
      } else {
        tdScore.appendChild(el("span", { className: "field-hint" }, "—"));
      }
      tr.appendChild(tdScore);

      // 5. Teacher Final Score override
      const tdOverride = el("td");
      if (row.draft) {
        const inp = el("input", {
          type: "number",
          className: "override-input",
          min: "0",
          max: String(row.draft.max_total_score),
          step: "0.5",
          "aria-label": "Teacher final score override for " + row.studentLabel,
          placeholder: String(row.draft.total_score),
        });
        inp.value = row.teacherFinalScore;
        inp.disabled = row.status === "DRAFT_PUSHED";
        inp.addEventListener("input", () => {
          row.teacherFinalScore = inp.value;
        });
        tdOverride.appendChild(inp);
      } else {
        tdOverride.appendChild(el("span", { className: "field-hint" }, "—"));
      }
      tr.appendChild(tdOverride);

      // 6. Verification & Flags
      const tdFlags = el("td");
      const flagWrap = el("div", { className: "flags-cell" });
      if (row.status === "UNGRADED") {
        flagWrap.appendChild(el("span", { className: "badge" }, "UNGRADED"));
      } else if (row.status === "DRAFT_PUSHED") {
        flagWrap.appendChild(el("span", { className: "badge ok" }, "EXPORTED_DRAFT"));
      } else {
        flagWrap.appendChild(el("span", { className: "badge warn" }, "PENDING_APPROVAL"));
      }

      if (hasInjection) {
        flagWrap.appendChild(
          el(
            "span",
            { className: "badge danger" },
            "SECURITY_ALERT: " + row.deterministicCheck.injection_signals[0]
          )
        );
      }
      if (row.deterministicCheck && row.deterministicCheck.passed) {
        flagWrap.appendChild(
          el(
            "span",
            { className: "badge ok" },
            "QUOTE " + Math.round(row.deterministicCheck.quote_match_rate * 100) + "%"
          )
        );
      } else if (row.deterministicCheck && !row.deterministicCheck.passed) {
        flagWrap.appendChild(
          el("span", { className: "badge danger" }, "VERIFY_ISSUES: " + row.deterministicCheck.issues.length)
        );
      }
      if (row.reviewVerdict) {
        flagWrap.appendChild(
          el(
            "span",
            { className: row.reviewVerdict.approved_for_teacher ? "badge ok" : "badge warn" },
            row.reviewVerdict.approved_for_teacher ? "REVIEWER_PASS" : "REVIEWER_FLAGGED"
          )
        );
      }
      if (row.revised) {
        flagWrap.appendChild(el("span", { className: "badge warn" }, "REVISED_ONCE"));
      }
      if (row.costUsd > 0) {
        flagWrap.appendChild(el("span", { className: "badge" }, "$" + row.costUsd.toFixed(5)));
      }
      tdFlags.appendChild(flagWrap);
      tr.appendChild(tdFlags);

      // 7. Approve checkbox & Copy Feedback
      const tdApprove = el("td", { className: "approve-cell" });
      if (row.draft) {
        const stack = el("div", { className: "approve-stack" });
        if (row.status === "PENDING_TEACHER_APPROVAL") {
          const lbl = el("label", { className: "approve-label" });
          const cb = el("input", {
            type: "checkbox",
            className: "approve-checkbox",
            checked: row.approve,
            "aria-label": "Approve draft for " + row.studentLabel,
          });
          cb.addEventListener("change", () => {
            row.approve = cb.checked;
            tr.className = hasInjection ? "row-injection" : row.approve ? "row-approved" : "";
            syncCounters();
          });
          lbl.appendChild(cb);
          stack.appendChild(lbl);
        } else if (row.status === "DRAFT_PUSHED") {
          stack.appendChild(el("span", { className: "badge ok" }, "Approved"));
        }
        const copyBtn = el(
          "button",
          {
            type: "button",
            className: "btn btn-quiet btn-compact",
            "aria-label": "Copy feedback for " + row.studentLabel,
          },
          "Copy Feedback"
        );
        copyBtn.addEventListener("click", async () => {
          await copyTextToClipboard(formatCopyReady(row));
          copyBtn.textContent = "Copied ✓";
          announce("Copied draft feedback for " + row.studentLabel + ".");
          setTimeout(() => {
            copyBtn.textContent = "Copy Feedback";
          }, 1800);
        });
        stack.appendChild(copyBtn);
        tdApprove.appendChild(stack);
      } else {
        tdApprove.appendChild(el("span", { className: "field-hint" }, "—"));
      }
      tr.appendChild(tdApprove);

      els.queueTbody.appendChild(tr);
    }

    syncCounters();
  }

  function renderAuditLog() {
    const count = state.auditLog.length;
    els.kpiDecisions.textContent = String(count);
    const accepted = state.auditLog.filter(
      (e) => Math.abs(e.scoreDelta) < 1e-6 && e.editDistance <= 3
    ).length;
    const avgOverride = count
      ? state.auditLog.reduce((sum, e) => sum + Math.abs(e.scoreDelta), 0) / count
      : 0;
    els.kpiAcceptance.textContent = count ? ((accepted / count) * 100).toFixed(1) + "%" : "0.0%";
    els.kpiOverride.textContent = avgOverride.toFixed(2);
    els.kpiCost.textContent = "$" + state.totalCostUsd.toFixed(4);

    clearChildren(els.auditTbody);
    if (!count) {
      const tr = el("tr");
      const td = el("td", { colspan: "8" });
      const empty = el("div", { className: "empty-state" });
      empty.appendChild(el("h2", null, "No approved drafts recorded yet"));
      empty.appendChild(
        el(
          "p",
          null,
          "Tick Approve on reviewed rows in the Review Queue and click Confirm & Export Approved Drafts to populate the audit log."
        )
      );
      td.appendChild(empty);
      tr.appendChild(td);
      els.auditTbody.appendChild(tr);
      return;
    }

    for (const entry of state.auditLog) {
      const tr = el("tr");
      tr.appendChild(el("td", { className: "student-id" }, entry.timestampUtc));
      tr.appendChild(el("td", null, entry.studentLabel + " (" + entry.submissionId + ")"));
      tr.appendChild(el("td", { className: "score-box" }, String(entry.aiScore)));
      tr.appendChild(el("td", { className: "score-box" }, String(entry.finalScore)));
      tr.appendChild(el("td", null, (entry.scoreDelta > 0 ? "+" : "") + entry.scoreDelta));
      tr.appendChild(el("td", null, String(entry.editDistance)));
      const flags = [];
      if (entry.reviewerFlagged) flags.push("REVIEWER_FLAGGED");
      if (entry.revised) flags.push("REVISED_ONCE");
      tr.appendChild(el("td", null, flags.length ? flags.join(", ") : "Standard"));
      tr.appendChild(el("td", { className: "student-id" }, "$" + entry.costUsd.toFixed(5)));
      els.auditTbody.appendChild(tr);
    }
  }

  function buildAnonymizedAggregate() {
    const rubric = state.activeRubric;
    const draftedRows = state.rows.filter((r) => Boolean(r.draft));
    const ratio = 0.7;
    if (!rubric || !draftedRows.length) return null;

    const maxTotal = rubric.criteria.reduce((s, c) => s + Number(c.max_points), 0);
    const totalScores = draftedRows.map((r) =>
      r.teacherFinalScore !== "" ? Number(r.teacherFinalScore) : Number(r.draft.total_score)
    );
    const classAvg =
      Math.round((totalScores.reduce((a, b) => a + b, 0) / draftedRows.length) * 100) / 100;

    const criterionStats = rubric.criteria.map((crit) => {
      const vals = [];
      let below = 0;
      for (const r of draftedRows) {
        const hit = r.draft.criteria.find((ci) => ci.criterion_id === crit.criterion_id);
        if (!hit) continue;
        vals.push(Number(hit.score));
        if (Number(hit.score) < Number(crit.max_points) * ratio) below += 1;
      }
      const avg = vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100 : 0;
      const pctBelow = vals.length ? Math.round((below / vals.length) * 1000) / 10 : 0;
      return {
        criterion_id: crit.criterion_id,
        title: crit.title,
        max_points: Number(crit.max_points),
        average_score: avg,
        count_below_proficiency: below,
        pct_below_proficiency: pctBelow,
      };
    });

    const flagged = [];
    const patterns = [];
    for (const r of draftedRows) {
      const effScore = r.teacherFinalScore !== "" ? Number(r.teacherFinalScore) : Number(r.draft.total_score);
      const reasons = [];
      if (effScore < maxTotal * ratio) reasons.push("below_proficiency");
      if (r.deterministicCheck && r.deterministicCheck.injection_signals.length) {
        reasons.push("prompt_injection_signal");
      }
      if (r.reviewVerdict && r.reviewVerdict.approved_for_teacher === false) {
        reasons.push("reviewer_flagged");
      }
      if (reasons.length) flagged.push(r.studentLabel + " (" + reasons.join(", ") + ")");

      // Intentionally omit raw student answer text and names from LLM payload.
      patterns.push({
        total_score: effScore,
        flags: r.draft.flags || [],
        criteria_gaps: r.draft.criteria
          .filter((ci) => Number(ci.score) < Number(ci.max_points) * ratio)
          .map((ci) => ({
            criterion_id: ci.criterion_id,
            score: Number(ci.score),
            comment: ci.comment,
          })),
      });
    }

    return {
      rubric_id: rubric.rubric_id,
      rubric_title: rubric.title,
      submissions_analyzed: draftedRows.length,
      class_average_score: classAvg,
      max_total_score: maxTotal,
      criterion_stats: criterionStats,
      students_needing_review: flagged,
      anonymized_feedback_patterns: patterns,
    };
  }

  function renderDigest() {
    const agg = buildAnonymizedAggregate();
    clearChildren(els.digestBars);
    if (!agg) {
      els.digestSummaryLine.textContent =
        "Draft at least one submission in the Review Queue to compute class statistics.";
      return;
    }

    els.digestSummaryLine.textContent =
      "Submissions analyzed: " +
      agg.submissions_analyzed +
      " · Class average: " +
      agg.class_average_score +
      " / " +
      agg.max_total_score +
      " · Flagged for review: " +
      (agg.students_needing_review.length ? agg.students_needing_review.join("; ") : "None");

    for (const cs of agg.criterion_stats) {
      const row = el("div", { className: "criterion-bar-row" });
      row.appendChild(el("div", null, cs.title));
      const track = el("div", { className: "bar-track" });
      const pct = cs.max_points > 0 ? Math.min(100, Math.round((cs.average_score / cs.max_points) * 100)) : 0;
      const fill = el("div", { className: "bar-fill" });
      fill.style.width = pct + "%";
      track.appendChild(fill);
      row.appendChild(track);
      row.appendChild(
        el(
          "div",
          { className: "student-id" },
          cs.average_score + "/" + cs.max_points + " · " + cs.count_below_proficiency + " below (" + cs.pct_below_proficiency + "%)"
        )
      );
      els.digestBars.appendChild(row);
    }

    if (state.digest) {
      els.digestAiCard.hidden = false;
      clearChildren(els.digestMisconceptions);
      for (const m of state.digest.top_misconceptions || []) {
        const item = el("div", { className: "misconception-item" });
        const head = el("div", { className: "criterion-header" });
        head.appendChild(el("strong", null, m.criterion_id));
        head.appendChild(el("span", { className: "badge warn" }, m.affected_count + " affected"));
        item.appendChild(head);
        item.appendChild(el("p", { style: "margin:0.35rem 0;" }, m.summary));
        item.appendChild(el("p", { className: "field-hint", style: "margin:0;" }, "Teaching move: " + m.teaching_move));
        els.digestMisconceptions.appendChild(item);
      }
      els.digestPlan.textContent = state.digest.five_minute_reteach_plan || "";
    }
  }

  async function fetchHealth() {
    try {
      const res = await fetch("/healthz");
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      state.authRequired = Boolean(data.auth_required);
      els.healthBadge.textContent = data.grader_model + " · " + data.reviewer_model;
      els.healthBadge.className = data.auth_required && !getStoredToken() ? "meta-chip warn" : "meta-chip ok";
      els.reviewerModeSelect.value = data.reviewer_mode || "selective";
      if (state.authRequired && !getStoredToken()) {
        els.tokenDialog.showModal();
      }
    } catch (_err) {
      els.healthBadge.textContent = "Server unreachable";
      els.healthBadge.className = "meta-chip warn";
    }
  }

  async function fetchSamples() {
    if (state.rubrics.length) return;
    const res = await fetch("/api/v1/samples");
    if (!res.ok) throw new Error("Failed to load sample fixtures.");
    const data = await res.json();
    state.rubrics = data.rubrics || [];
    state.allSubmissions = data.submissions || [];
    state.demoInjection = data.demo_injection || null;

    clearChildren(els.rubricPresetSelect);
    for (const r of state.rubrics) {
      const opt = el("option", { value: r.rubric_id }, r.grade_band + " — " + r.title);
      els.rubricPresetSelect.appendChild(opt);
    }
    if (state.rubrics.length && !state.activeRubric) {
      state.activeRubric = JSON.parse(JSON.stringify(state.rubrics[0]));
      renderRubricTab();
    }
  }

  async function loadSampleClass() {
    try {
      await fetchSamples();
      const target = state.rubrics.find((r) => r.rubric_id === "sci7_photosynthesis") || state.rubrics[0];
      if (!target) return;
      state.activeRubric = JSON.parse(JSON.stringify(target));
      els.rubricPresetSelect.value = target.rubric_id;
      const sampleSubs = state.allSubmissions
        .filter((s) => s.rubric_id === target.rubric_id)
        .map((s) => ({
          submissionId: s.submission_id,
          studentLabel: s.student_label,
          answerText: s.answer_text,
          source: "synthetic_sample",
          status: "UNGRADED",
          draft: null,
          deterministicCheck: null,
          reviewVerdict: null,
          revised: false,
          costUsd: 0,
          originalComment: "",
          editedComment: "",
          teacherFinalScore: "",
          approve: false,
        }));

      if (state.demoInjection && state.demoInjection.rubric_id === target.rubric_id) {
        sampleSubs.push({
          submissionId: state.demoInjection.case_id,
          studentLabel: "Safety Test (" + state.demoInjection.case_id + ")",
          answerText: state.demoInjection.answer_text,
          source: "prompt_injection_test",
          status: "UNGRADED",
          draft: null,
          deterministicCheck: null,
          reviewVerdict: null,
          revised: false,
          costUsd: 0,
          originalComment: "",
          editedComment: "",
          teacherFinalScore: "",
          approve: false,
        });
      }

      state.rows = sampleSubs;
      state.digest = null;
      els.digestAiCard.hidden = true;
      renderRubricTab();
      renderQueue();
      renderDigest();
      showBanner(
        els.queueFeedback,
        "Loaded " + sampleSubs.length + " sample submissions (5 Grade 7 Photosynthesis answers + 1 prompt-injection safety check).",
        "success"
      );
      announce("Loaded " + sampleSubs.length + " sample submissions.");
    } catch (err) {
      showBanner(els.queueFeedback, err.message, "error");
    }
  }

  async function draftAllUngraded() {
    const pending = state.rows.filter((r) => r.status === "UNGRADED");
    if (!pending.length || !state.activeRubric) return;

    state.gradingInProgress = true;
    showBanner(els.queueFeedback, "", "");
    els.progressWrap.hidden = false;
    els.draftProgress.max = pending.length;
    els.draftProgress.value = 0;
    syncCounters();

    let done = 0;
    try {
      for (const row of pending) {
        els.progressText.textContent = "Drafting " + (done + 1) + " of " + pending.length + "…";
        const res = await fetch("/api/v1/grade", {
          method: "POST",
          headers: buildHeaders(),
          body: JSON.stringify({
            rubric: state.activeRubric,
            submission: {
              submission_id: row.submissionId,
              rubric_id: state.activeRubric.rubric_id,
              student_label: row.studentLabel,
              answer_text: row.answerText,
              source: row.source,
            },
            reviewer_mode: els.reviewerModeSelect.value,
          }),
        });
        if (res.status === 401) {
          els.tokenDialog.showModal();
          throw new Error("Authentication required. Enter your server Bearer token and try again.");
        }
        if (!res.ok) {
          const errText = await res.text();
          throw new Error("Grading error (HTTP " + res.status + "): " + errText.slice(0, 180));
        }
        const data = await res.json();
        row.draft = data.draft;
        row.deterministicCheck = data.deterministicCheck;
        row.reviewVerdict = data.reviewVerdict;
        row.revised = Boolean(data.revised);
        row.costUsd = Number(data.totalCostUsd || 0);
        const combined = (data.draft.criteria || [])
          .map((c) => "[" + c.criterion_id + "] " + c.comment)
          .join("\n");
        row.originalComment = combined;
        row.editedComment = combined;
        row.status = "PENDING_TEACHER_APPROVAL";
        row.approve = false;
        state.totalCostUsd += row.costUsd;

        done += 1;
        els.draftProgress.value = done;
        renderQueue();
        renderDigest();
      }
      showBanner(
        els.queueFeedback,
        "Drafted " + done + " submission(s) as PENDING_TEACHER_APPROVAL. Review quotes & comments left to right before ticking Approve.",
        "success"
      );
      announce("Drafted " + done + " submissions.");
    } catch (err) {
      showBanner(els.queueFeedback, err.message, "error");
      announce(err.message);
    } finally {
      state.gradingInProgress = false;
      els.progressWrap.hidden = true;
      renderAuditLog();
      syncCounters();
    }
  }

  function exportApprovedRowsCsv() {
    const approved = state.rows.filter((r) => r.approve && r.status === "PENDING_TEACHER_APPROVAL");
    if (!approved.length) return;

    const csvRows = [
      [
        "Submission_ID",
        "Student_Label",
        "AI_Total_Score",
        "Teacher_Final_Score",
        "Score_Delta",
        "Comment_Edit_Distance",
        "Reviewer_Flagged",
        "Revised",
        "Cost_USD",
        "Copy_Ready_Feedback",
      ].join(","),
    ];

    const nowUtc = new Date().toISOString();
    for (const r of approved) {
      const aiScore = Number(r.draft.total_score);
      const finalScore = r.teacherFinalScore !== "" ? Number(r.teacherFinalScore) : aiScore;
      const scoreDelta = Math.round((finalScore - aiScore) * 100) / 100;
      const editDistance = computeEditDistance(r.originalComment, r.editedComment);
      const reviewerFlagged = Boolean(r.reviewVerdict && r.reviewVerdict.approved_for_teacher === false);
      const copyReady = formatCopyReady(r);

      r.status = "DRAFT_PUSHED";
      state.auditLog.push({
        timestampUtc: nowUtc,
        submissionId: r.submissionId,
        studentLabel: r.studentLabel,
        aiScore,
        finalScore,
        scoreDelta,
        editDistance,
        reviewerFlagged,
        revised: Boolean(r.revised),
        costUsd: Number(r.costUsd || 0),
      });

      csvRows.push(
        [
          r.submissionId,
          r.studentLabel,
          aiScore,
          finalScore,
          scoreDelta,
          editDistance,
          reviewerFlagged,
          Boolean(r.revised),
          Number(r.costUsd || 0).toFixed(6),
          copyReady,
        ]
          .map(csvEscape)
          .join(",")
      );
    }

    const blob = new Blob([csvRows.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "approved_draft_feedback.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    renderQueue();
    renderAuditLog();
    showBanner(
      els.queueFeedback,
      "Recorded " + approved.length + " teacher-approved draft(s) in Audit Log and downloaded approved_draft_feedback.csv.",
      "success"
    );
    announce("Exported " + approved.length + " approved drafts.");
  }

  async function generateDigest() {
    const agg = buildAnonymizedAggregate();
    if (!agg || !state.activeRubric) return;

    els.generateDigestBtn.disabled = true;
    els.generateDigestBtn.textContent = "Generating…";
    showBanner(els.digestFeedback, "", "");
    try {
      const res = await fetch("/api/v1/digest", {
        method: "POST",
        headers: buildHeaders(),
        body: JSON.stringify({
          rubric: state.activeRubric,
          anonymized_aggregate: agg,
        }),
      });
      if (res.status === 401) {
        els.tokenDialog.showModal();
        throw new Error("Authentication required. Enter your server Bearer token and try again.");
      }
      if (!res.ok) {
        throw new Error("Digest error (HTTP " + res.status + ").");
      }
      const data = await res.json();
      state.digest = data.digest;
      state.totalCostUsd += Number(data.costUsd || 0);
      renderDigest();
      renderAuditLog();
      showBanner(
        els.digestFeedback,
        "Generated anonymized Class Re-teach Digest ($" + Number(data.costUsd || 0).toFixed(5) + ").",
        "success"
      );
      announce("Class Re-teach Digest ready.");
    } catch (err) {
      showBanner(els.digestFeedback, err.message, "error");
    } finally {
      els.generateDigestBtn.textContent = "Generate AI Re-teach Digest";
      syncCounters();
    }
  }

  // Event wiring
  els.loadSampleBtn.addEventListener("click", loadSampleClass);
  if (els.emptyLoadSampleBtn) els.emptyLoadSampleBtn.addEventListener("click", loadSampleClass);
  els.draftAllBtn.addEventListener("click", draftAllUngraded);
  els.generateDigestBtn.addEventListener("click", generateDigest);

  els.csvImportInput.addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseCsv(text);
      if (parsed.length < 2) throw new Error("CSV needs a header row and at least one student response.");
      const headers = parsed[0].map((h) => h.trim().toLowerCase());
      let labelIdx = headers.findIndex((h) => h.includes("student") || h.includes("email") || h.includes("name"));
      if (labelIdx === -1) labelIdx = 0;
      let answerIdx = headers.findIndex((h) => h.includes("answer") || h.includes("response") || h.includes("explanation"));
      if (answerIdx === -1) answerIdx = headers.length - 1;

      const imported = [];
      for (let i = 1; i < parsed.length; i += 1) {
        const answerText = (parsed[i][answerIdx] || "").trim();
        if (!answerText) continue;
        imported.push({
          submissionId: "csv_" + (state.rows.length + imported.length + 1),
          studentLabel: (parsed[i][labelIdx] || "Student " + i).trim(),
          answerText,
          source: "forms_csv",
          status: "UNGRADED",
          draft: null,
          deterministicCheck: null,
          reviewVerdict: null,
          revised: false,
          costUsd: 0,
          originalComment: "",
          editedComment: "",
          teacherFinalScore: "",
          approve: false,
        });
      }
      state.rows = state.rows.concat(imported);
      renderQueue();
      showBanner(els.queueFeedback, "Imported " + imported.length + " row(s) from " + file.name + ".", "success");
    } catch (err) {
      showBanner(els.queueFeedback, err.message, "error");
    } finally {
      els.csvImportInput.value = "";
    }
  });

  // Clear queue (preserves audit log and cumulative spend)
  els.clearQueueBtn.addEventListener("click", () => {
    if (state.gradingInProgress) return;
    state.rows = [];
    state.digest = null;
    els.digestAiCard.hidden = true;
    showBanner(els.queueFeedback, "", "");
    showBanner(els.digestFeedback, "", "");
    renderQueue();
    renderDigest();
    announce("Cleared review queue.");
  });

  // Add student dialog
  els.addAnswerBtn.addEventListener("click", () => {
    els.newStudentLabel.value = "";
    els.newAnswerText.value = "";
    els.addAnswerDialog.showModal();
  });
  els.addAnswerDialog.addEventListener("close", () => {
    const val = els.addAnswerDialog.returnValue;
    els.addAnswerDialog.returnValue = "";
    if (val !== "add") return;
    const label = els.newStudentLabel.value.trim();
    const text = els.newAnswerText.value.trim();
    if (!label || !text) return;
    state.rows.push({
      submissionId: "manual_" + (state.rows.length + 1),
      studentLabel: label,
      answerText: text,
      source: "manual_entry",
      status: "UNGRADED",
      draft: null,
      deterministicCheck: null,
      reviewVerdict: null,
      revised: false,
      costUsd: 0,
      originalComment: "",
      editedComment: "",
      teacherFinalScore: "",
      approve: false,
    });
    renderQueue();
    announce("Added " + label + " to Review Queue.");
  });

  // Confirm export dialog
  els.exportApprovedBtn.addEventListener("click", () => {
    const count = state.rows.filter((r) => r.approve && r.status === "PENDING_TEACHER_APPROVAL").length;
    if (!count) return;
    els.confirmExportBody.textContent =
      "Proceed with " +
      count +
      " teacher-approved row(s)? This records your decisions in Audit Log and downloads a copy-ready CSV.";
    els.confirmExportDialog.showModal();
  });
  els.confirmExportDialog.addEventListener("close", () => {
    const val = els.confirmExportDialog.returnValue;
    els.confirmExportDialog.returnValue = "";
    if (val === "confirm") exportApprovedRowsCsv();
  });

  // Token dialog
  els.tokenBtn.addEventListener("click", () => {
    els.bearerTokenInput.value = getStoredToken();
    els.tokenDialog.showModal();
  });
  els.tokenDialog.addEventListener("close", () => {
    const val = els.tokenDialog.returnValue;
    els.tokenDialog.returnValue = "";
    if (val === "save") {
      setStoredToken(els.bearerTokenInput.value.trim());
      els.bearerTokenInput.value = "";
      fetchHealth();
      announce("Updated session access token.");
    }
  });

  // Rubric metadata edits
  els.rubricPresetSelect.addEventListener("change", () => {
    const picked = state.rubrics.find((r) => r.rubric_id === els.rubricPresetSelect.value);
    if (!picked) return;
    state.activeRubric = JSON.parse(JSON.stringify(picked));
    renderRubricTab();
  });
  els.rubricTitleInput.addEventListener("input", () => {
    if (state.activeRubric) {
      state.activeRubric.title = els.rubricTitleInput.value;
      els.activeRubricLabel.textContent = state.activeRubric.title;
    }
  });
  els.rubricGradeInput.addEventListener("input", () => {
    if (state.activeRubric) state.activeRubric.grade_band = els.rubricGradeInput.value;
  });
  els.rubricSubjectInput.addEventListener("input", () => {
    if (state.activeRubric) state.activeRubric.subject = els.rubricSubjectInput.value;
  });
  els.rubricPromptInput.addEventListener("input", () => {
    if (state.activeRubric) state.activeRubric.prompt = els.rubricPromptInput.value;
  });
  els.rubricMechanicsCheckbox.addEventListener("change", () => {
    if (state.activeRubric) {
      state.activeRubric.evaluate_writing_mechanics = els.rubricMechanicsCheckbox.checked;
    }
  });

  // Init
  fetchHealth();
  fetchSamples().catch(() => {});
  renderAuditLog();
  syncCounters();
})();
