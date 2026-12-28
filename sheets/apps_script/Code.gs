/**
 * Google Sheets teacher front door for Rubric Feedback Agent (Lite & Agent modes).
 *
 * Security & privacy guarantees:
 * - Paid Gemini API key is stored ONLY in PropertiesService.getUserProperties(), never in cells.
 * - Evidence-first Review_Queue layout shows Student Answer -> Quote -> Comment BEFORE Score.
 * - Explicit teacher Approve checkbox (Col J) + confirmation modal required before any push.
 * - Classroom writes patch draftGrade ONLY on assignments created from this Sheet.
 */

const TAB_SETUP = "Setup_Guide";
const TAB_RUBRIC = "Rubric";
const TAB_REVIEW = "Review_Queue";
const TAB_AUDIT = "Audit_Log";
const TAB_DIGEST = "Class_Reteach_Digest";

const PROP_API_KEY = "GEMINI_API_KEY";
const PROP_RUN_MODE = "RUN_MODE";
const PROP_REVIEWER_MODE = "REVIEWER_MODE";
const PROP_AGENT_URL = "AGENT_ENDPOINT_URL";
const PROP_AGENT_TOKEN = "AGENT_API_TOKEN";
const PROP_PAID_ATTESTATION = "PAID_TIER_ATTESTED";
const PROP_POST_DRIVE_COMMENT = "POST_DRIVE_COMMENT";

const AUDIT_LOG_HEADERS = [
  "Timestamp_UTC",
  "Submission_ID",
  "Student_Label",
  "Decision",
  "Mode",
  "AI_Total_Score",
  "Teacher_Final_Score",
  "Score_Delta",
  "Comment_Edit_Distance",
  "Reviewer_Flagged",
  "Revised",
  "Classroom_Patched",
  "Drive_Comment_Posted",
  "Cost_USD",
  "Notes",
];

function _readEffectiveAgentSettings(userProps) {
  const docProps = PropertiesService.getDocumentProperties();
  return resolveEffectiveAgentSettings(
    {
      RUN_MODE: userProps.getProperty(PROP_RUN_MODE) || "",
      AGENT_ENDPOINT_URL: userProps.getProperty(PROP_AGENT_URL) || "",
    },
    {
      RUN_MODE: docProps.getProperty(PROP_RUN_MODE) || "",
      AGENT_ENDPOINT_URL: docProps.getProperty(PROP_AGENT_URL) || "",
    }
  );
}

function configureDistrictAgentUrl() {
  const ui = SpreadsheetApp.getUi();
  const docProps = PropertiesService.getDocumentProperties();
  const current = docProps.getProperty(PROP_AGENT_URL) || "(none)";
  const resp = ui.prompt(
    "District IT Setup — Shared Cloud Run URL",
    "Enter the school/district HTTPS Cloud Run URL to pre-configure Agent Mode for all copies/users of this Sheet (leave blank to clear).\n\nCurrent: " +
      current +
      "\n\nSecurity note: API keys and Bearer tokens are NEVER stored here — only the public HTTPS URL.",
    ui.ButtonSet.OK_CANCEL
  );
  if (resp.getSelectedButton() !== ui.Button.OK) {
    return;
  }
  const url = resp.getResponseText().trim().replace(/\/+$/, "");
  if (!url) {
    docProps.deleteProperty(PROP_AGENT_URL);
    docProps.deleteProperty(PROP_RUN_MODE);
    ui.alert("Cleared shared district Cloud Run URL from this Sheet.");
    return;
  }
  if (url.indexOf("https://") !== 0) {
    ui.alert("URL must begin with https://");
    return;
  }
  docProps.setProperty(PROP_AGENT_URL, url);
  docProps.setProperty(PROP_RUN_MODE, "agent");
  ui.alert(
    "District URL Saved",
    "Shared Agent Mode URL saved in DocumentProperties:\n" +
      url +
      "\n\nTeachers using this Sheet inherit Agent Mode automatically without editing code or API keys.",
    ui.ButtonSet.OK
  );
}

function onOpen() {
  const ui = SpreadsheetApp.getUi();
  const classroomMenu = ui
    .createMenu("Classroom (Optional)")
    .addItem("List My Active Classes", "menuListClassroomCourses")
    .addItem("Create Assignment from Rubric Tab", "menuCreateClassroomAssignment")
    .addItem("Pull Submissions from Assignment...", "menuPullClassroomSubmissions");

  const adminMenu = ui
    .createMenu("District IT Setup (Optional)")
    .addItem("Set Shared Cloud Run URL for This Sheet", "configureDistrictAgentUrl");

  ui.createMenu("Rubric Feedback")
    .addItem("1. Setup & API Key (Sidebar)", "showSetupSidebar")
    .addItem("2. Initialize / Reset Sheet Tabs", "initializeTemplateTabs")
    .addSeparator()
    .addItem("Load Built-in Sample (Grade 7 Photosynthesis)", "loadBuiltInSampleIntoSheet")
    .addItem("Import from Forms / CSV Tab...", "importFromFormsOrCsvTab")
    .addSubMenu(classroomMenu)
    .addSubMenu(adminMenu)
    .addSeparator()
    .addItem("3. Draft Feedback for Ungraded Rows", "draftFeedbackForPendingRows")
    .addItem("4. Push Approved Draft Grades (draftGrade Only)", "pushApprovedRows")
    .addItem("5. Build Class Re-teach Digest", "buildClassReteachDigestTab")
    .addToUi();
}

function showSetupSidebar() {
  const html = HtmlService.createHtmlOutputFromFile("SetupSidebar")
    .setTitle("Rubric Feedback Setup")
    .setWidth(340);
  SpreadsheetApp.getUi().showSidebar(html);
}

/**
 * Returns non-secret configuration for the setup sidebar.
 * NEVER returns raw API keys or Bearer tokens to client-side HTML.
 */
function getSidebarConfig() {
  const props = PropertiesService.getUserProperties();
  const effective = _readEffectiveAgentSettings(props);
  const rawKey = props.getProperty(PROP_API_KEY) || "";
  const rawToken = props.getProperty(PROP_AGENT_TOKEN) || "";
  return {
    hasApiKey: rawKey.trim().length > 0,
    hasAgentToken: rawToken.trim().length > 0,
    runMode: effective.runMode,
    reviewerMode: props.getProperty(PROP_REVIEWER_MODE) || "selective",
    agentEndpointUrl: effective.agentEndpointUrl,
    inheritedFromDistrict: effective.inheritedFromDistrict,
    paidTierAttested: props.getProperty(PROP_PAID_ATTESTATION) === "true",
    postDriveComment: props.getProperty(PROP_POST_DRIVE_COMMENT) === "true",
    specVersion: RUBRIC_SPEC.spec_version,
    graderModel: RUBRIC_SPEC.models.defaults.grader,
    reviewerModel: RUBRIC_SPEC.models.defaults.reviewer,
  };
}

function saveSidebarConfig(payload) {
  if (!payload || typeof payload !== "object") {
    throw new Error("Invalid setup payload.");
  }
  const runMode = payload.runMode === "agent" ? "agent" : "lite";
  const reviewerMode = ["off", "selective", "always"].indexOf(payload.reviewerMode) !== -1
    ? payload.reviewerMode
    : "selective";
  const agentUrl = String(payload.agentEndpointUrl || "").trim();
  const agentToken = String(payload.agentApiToken || "").trim();
  const apiKey = String(payload.apiKey || "").trim();
  const paidAttested = payload.paidTierAttested === true;
  const postDriveComment = payload.postDriveComment === true;

  if (!paidAttested) {
    throw new Error(
      "Please confirm the paid Gemini API / Vertex AI privacy attestation before saving."
    );
  }
  if (runMode === "agent" && agentUrl.indexOf("https://") !== 0) {
    throw new Error("Agent Mode endpoint URL must start with https://");
  }

  const props = PropertiesService.getUserProperties();
  const existingKey = props.getProperty(PROP_API_KEY) || "";
  if (runMode === "lite" && !apiKey && !existingKey) {
    throw new Error("Enter a paid Gemini API key for Lite Mode.");
  }

  props.setProperty(PROP_RUN_MODE, runMode);
  props.setProperty(PROP_REVIEWER_MODE, reviewerMode);
  props.setProperty(PROP_AGENT_URL, agentUrl);
  props.setProperty(PROP_PAID_ATTESTATION, "true");
  props.setProperty(PROP_POST_DRIVE_COMMENT, postDriveComment ? "true" : "false");
  if (apiKey) {
    props.setProperty(PROP_API_KEY, apiKey);
  }
  if (agentToken) {
    props.setProperty(PROP_AGENT_TOKEN, agentToken);
  }

  return {
    ok: true,
    message: "Saved settings securely to UserProperties (no credentials stored in the sheet).",
    config: getSidebarConfig(),
  };
}

function clearStoredApiKey() {
  const props = PropertiesService.getUserProperties();
  props.deleteProperty(PROP_API_KEY);
  props.deleteProperty(PROP_AGENT_TOKEN);
  return {
    ok: true,
    message: "Cleared stored Gemini API key and Agent Bearer token from UserProperties.",
    config: getSidebarConfig(),
  };
}

function _getOrCreateSheet(ss, name) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  return sheet;
}

function _colLetter(colIndexOneBased) {
  let temp;
  let letter = "";
  let col = colIndexOneBased;
  while (col > 0) {
    temp = (col - 1) % 26;
    letter = String.fromCharCode(temp + 65) + letter;
    col = (col - temp - 1) / 26;
  }
  return letter;
}

function _colIndexByName(name) {
  const idx = REVIEW_QUEUE_COLUMNS.indexOf(name);
  if (idx === -1) {
    throw new Error("Unknown REVIEW_QUEUE column: " + name);
  }
  return idx;
}

function initializeTemplateTabs() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  // 1. Setup_Guide
  const setupSheet = _getOrCreateSheet(ss, TAB_SETUP);
  setupSheet.clear();
  setupSheet.getRange(1, 1, 10, 2).setValues([
    ["Rubric Feedback Agent — Quick Setup", "Spec v" + RUBRIC_SPEC.spec_version],
    ["Step 1", "Open Rubric Feedback -> 1. Setup & API Key (Sidebar) and paste your PAID Gemini API key (stored in UserProperties, never in sheet cells)."],
    ["Step 2", "Load Built-in Sample OR use Import from Forms / CSV Tab (no Classroom setup required)."],
    ["Step 3", "Run Rubric Feedback -> 3. Draft Feedback for Ungraded Rows."],
    ["Step 4", "Review Student Answer -> Verbatim Quote -> Draft Comment BEFORE Suggested Score, edit if needed, and tick Approve (Col J)."],
    ["Step 5", "Run Rubric Feedback -> 4. Push Approved Draft Grades (draftGrade Only)."],
    ["Step 6", "Run Rubric Feedback -> 5. Build Class Re-teach Digest for anonymized misconceptions & a 5-minute re-teach plan."],
    ["Privacy Notice", "NEVER use a free-tier Gemini API key with real student work. Data travels only between your Google account and your school's paid Gemini/Vertex AI project."],
    ["Classroom Note", "Classroom API allows draftGrade writes ONLY on assignments created by this Sheet. For other assignments, use the Copy_Ready_Feedback column."],
    ["Hard Safety Rule", "This tool NEVER writes final grades and NEVER returns work to students. Teachers always finalize and return inside Classroom."],
  ]);
  setupSheet.getRange(1, 1, 1, 2).setFontWeight("bold").setBackground("#1a73e8").setFontColor("#ffffff");
  setupSheet.setColumnWidth(1, 180);
  setupSheet.setColumnWidth(2, 680);
  setupSheet.getRange(1, 1, 10, 2).setWrap(true);

  // 2. Rubric
  const rubricSheet = _getOrCreateSheet(ss, TAB_RUBRIC);
  rubricSheet.clear();
  writeRubricToSheet(rubricSheet, SAMPLE_RUBRICS[0]);

  // 3. Review_Queue
  const reviewSheet = _getOrCreateSheet(ss, TAB_REVIEW);
  reviewSheet.clear();
  if (reviewSheet.getMaxRows() > 1) {
    reviewSheet
      .getRange(2, 1, reviewSheet.getMaxRows() - 1, reviewSheet.getMaxColumns())
      .clearDataValidations();
  }
  reviewSheet.getRange(1, 1, 1, REVIEW_QUEUE_COLUMNS.length).setValues([REVIEW_QUEUE_COLUMNS]);
  reviewSheet
    .getRange(1, 1, 1, REVIEW_QUEUE_COLUMNS.length)
    .setFontWeight("bold")
    .setBackground("#202124")
    .setFontColor("#ffffff")
    .setWrap(true);
  reviewSheet.setFrozenRows(1);

  const statusCol = _colIndexByName("Status") + 1;
  const flagsCol = _colIndexByName("Confidence_and_Flags") + 1;

  reviewSheet.setColumnWidth(_colIndexByName("Student_Answer") + 1, 280);
  reviewSheet.setColumnWidth(_colIndexByName("Verbatim_Evidence_Quotes") + 1, 260);
  reviewSheet.setColumnWidth(_colIndexByName("Draft_Comment") + 1, 280);
  reviewSheet.setColumnWidth(_colIndexByName("Copy_Ready_Feedback") + 1, 260);
  reviewSheet.getRange(2, 1, 200, REVIEW_QUEUE_COLUMNS.length).setWrap(true).setVerticalAlignment("top");

  const statusRange = reviewSheet.getRange(2, statusCol, 200, 1);
  const flagsRange = reviewSheet.getRange(2, flagsCol, 200, 1);
  const rowRange = reviewSheet.getRange(2, 1, 200, REVIEW_QUEUE_COLUMNS.length);
  const pendingRule = SpreadsheetApp.newConditionalFormatRule()
    .whenTextEqualTo("PENDING_TEACHER_APPROVAL")
    .setBackground("#fef7e0")
    .setRanges([statusRange])
    .build();
  const alertRule = SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=ISNUMBER(SEARCH("SECURITY_ALERT",$' + _colLetter(flagsCol) + "2))")
    .setBackground("#fce8e6")
    .setRanges([rowRange])
    .build();
  const pushedRule = SpreadsheetApp.newConditionalFormatRule()
    .whenTextEqualTo("DRAFT_PUSHED")
    .setBackground("#e6f4ea")
    .setRanges([statusRange])
    .build();
  reviewSheet.setConditionalFormatRules([alertRule, pendingRule, pushedRule]);
  flagsRange.setHorizontalAlignment("left");

  // Hide metadata columns visually by shrinking? Keep visible & tidy for transparency.
  reviewSheet.setColumnWidth(_colIndexByName("Criterion_Breakdown_JSON") + 1, 140);
  reviewSheet.setColumnWidth(_colIndexByName("AI_Original_Comment") + 1, 160);

  // 4. Audit_Log
  const auditSheet = _getOrCreateSheet(ss, TAB_AUDIT);
  auditSheet.clear();
  auditSheet.getRange(1, 1, 2, 4).setValues([
    ["Total Decisions", "Teacher Acceptance Rate (|delta|=0 & edit<=3)", "Mean Abs Score Override", "Total Cost (USD)"],
    [
      "=COUNTA(B5:B)",
      '=IF(COUNTA(B5:B)=0,0,COUNTIFS(H5:H,0,I5:I,"<=3")/COUNTA(B5:B))',
      "=IF(COUNTA(B5:B)=0,0,SUMPRODUCT(ABS(H5:H1000))/COUNTA(B5:B))",
      "=SUM(N5:N)",
    ],
  ]);
  auditSheet.getRange(1, 1, 1, 4).setFontWeight("bold").setBackground("#e8f0fe");
  auditSheet.getRange(2, 2).setNumberFormat("0.0%");
  auditSheet.getRange(2, 3).setNumberFormat("0.00");
  auditSheet.getRange(2, 4).setNumberFormat("$0.0000");
  auditSheet.getRange(4, 1, 1, AUDIT_LOG_HEADERS.length).setValues([AUDIT_LOG_HEADERS]);
  auditSheet
    .getRange(4, 1, 1, AUDIT_LOG_HEADERS.length)
    .setFontWeight("bold")
    .setBackground("#202124")
    .setFontColor("#ffffff");
  auditSheet.setFrozenRows(4);

  // 5. Class_Reteach_Digest
  const digestSheet = _getOrCreateSheet(ss, TAB_DIGEST);
  digestSheet.clear();
  digestSheet.getRange(1, 1, 2, 2).setValues([
    ["Class Re-teach Digest (Anonymized)", "Run Rubric Feedback -> 5. Build Class Re-teach Digest"],
    ["Status", "Waiting for drafted submissions in Review_Queue."],
  ]);
  digestSheet.getRange(1, 1, 1, 2).setFontWeight("bold").setBackground("#137333").setFontColor("#ffffff");
  digestSheet.setColumnWidth(1, 220);
  digestSheet.setColumnWidth(2, 620);

  SpreadsheetApp.getActiveSpreadsheet().toast("Initialized 5 Rubric Feedback tabs.", "Setup Complete", 5);
}

function writeRubricToSheet(rubricSheet, rubric) {
  rubricSheet.clear();
  rubricSheet.getRange(1, 1, 6, 2).setValues([
    ["rubric_id", rubric.rubric_id],
    ["title", rubric.title],
    ["grade_band", rubric.grade_band],
    ["subject", rubric.subject],
    ["prompt", rubric.prompt],
    ["evaluate_writing_mechanics", rubric.evaluate_writing_mechanics === true],
  ]);
  rubricSheet.getRange(1, 1, 6, 1).setFontWeight("bold").setBackground("#e8f0fe");
  rubricSheet.getRange(8, 1, 1, 7).setValues([[
    "criterion_id",
    "title",
    "description",
    "max_points",
    "level_0_desc",
    "level_1_desc",
    "level_2_desc",
  ]]);
  rubricSheet.getRange(8, 1, 1, 7).setFontWeight("bold").setBackground("#202124").setFontColor("#ffffff");

  const rows = rubric.criteria.map(function (c) {
    const levelsByPts = {};
    for (let i = 0; i < c.levels.length; i += 1) {
      levelsByPts[c.levels[i].points] = c.levels[i].description;
    }
    return [
      c.criterion_id,
      c.title,
      c.description,
      c.max_points,
      levelsByPts[0] || "",
      levelsByPts[1] || "",
      levelsByPts[2] || "",
    ];
  });
  rubricSheet.getRange(9, 1, rows.length, 7).setValues(rows);
  rubricSheet.getRange(1, 1, 8 + rows.length, 7).setWrap(true).setVerticalAlignment("top");
  rubricSheet.setColumnWidth(1, 170);
  rubricSheet.setColumnWidth(2, 220);
  rubricSheet.setColumnWidth(3, 260);
  rubricSheet.setColumnWidth(5, 220);
  rubricSheet.setColumnWidth(6, 220);
  rubricSheet.setColumnWidth(7, 220);
}

function readRubricFromSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(TAB_RUBRIC);
  if (!sheet) {
    throw new Error("Rubric tab not found. Run 2. Initialize / Reset Sheet Tabs first.");
  }
  const metaVals = sheet.getRange(1, 1, 6, 2).getValues();
  const meta = {};
  for (let i = 0; i < metaVals.length; i += 1) {
    meta[String(metaVals[i][0]).trim()] = metaVals[i][1];
  }

  const lastRow = sheet.getLastRow();
  if (lastRow < 9) {
    throw new Error("Rubric tab has no criteria rows starting at row 9.");
  }
  const critVals = sheet.getRange(9, 1, lastRow - 8, 7).getValues();
  const criteria = [];
  for (let i = 0; i < critVals.length; i += 1) {
    const r = critVals[i];
    const cid = String(r[0] || "").trim();
    if (!cid) {
      continue;
    }
    const maxPts = Number(r[3] || 2);
    const levels = [];
    if (String(r[4] || "").trim()) {
      levels.push({ points: 0, label: "Missing", description: String(r[4]).trim() });
    }
    if (String(r[5] || "").trim()) {
      levels.push({ points: 1, label: "Partial", description: String(r[5]).trim() });
    }
    if (String(r[6] || "").trim()) {
      levels.push({ points: maxPts, label: "Proficient", description: String(r[6]).trim() });
    }
    criteria.push({
      criterion_id: cid,
      title: String(r[1] || cid).trim(),
      description: String(r[2] || "").trim(),
      max_points: maxPts,
      levels: levels,
    });
  }
  if (criteria.length === 0) {
    throw new Error("Rubric tab needs at least one valid criterion.");
  }

  return {
    rubric_id: String(meta.rubric_id || "custom_rubric").trim(),
    title: String(meta.title || "Untitled Rubric").trim(),
    grade_band: String(meta.grade_band || "Grade 7").trim(),
    subject: String(meta.subject || "General").trim(),
    prompt: String(meta.prompt || "").trim(),
    evaluate_writing_mechanics:
      meta.evaluate_writing_mechanics === true ||
      String(meta.evaluate_writing_mechanics).toLowerCase() === "true",
    criteria: criteria,
  };
}

function _appendReviewQueueRows(rows) {
  if (!rows || rows.length === 0) {
    return;
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = _getOrCreateSheet(ss, TAB_REVIEW);
  const lastSheetRow = sheet.getLastRow();
  const idValues = lastSheetRow >= 2 ? sheet.getRange(2, 1, lastSheetRow - 1, 1).getValues() : [];
  const startRow = findNextReviewQueueRow(idValues);
  const values = rows.map(function (r) {
    const out = new Array(REVIEW_QUEUE_COLUMNS.length).fill("");
    out[_colIndexByName("Submission_ID")] = r.submissionId || "";
    out[_colIndexByName("Student_Label")] = r.studentLabel || "";
    out[_colIndexByName("Student_Answer")] = r.answerText || "";
    out[_colIndexByName("Approve")] = false;
    out[_colIndexByName("Status")] = "UNGRADED";
    out[_colIndexByName("Source")] = r.source || "forms_or_csv";
    out[_colIndexByName("Course_ID")] = r.courseId || "";
    out[_colIndexByName("CourseWork_ID")] = r.courseWorkId || "";
    out[_colIndexByName("Classroom_Submission_ID")] = r.classroomSubmissionId || "";
    out[_colIndexByName("Drive_File_ID")] = r.driveFileId || "";
    out[_colIndexByName("Tool_Created_Assignment")] = r.toolCreatedAssignment === true;
    return out;
  });

  const writtenRange = sheet.getRange(startRow, 1, values.length, REVIEW_QUEUE_COLUMNS.length);
  writtenRange.setValues(values);
  writtenRange.setWrap(true).setVerticalAlignment("top");
  const approveCol = _colIndexByName("Approve") + 1;
  const checkboxRule = SpreadsheetApp.newDataValidation().requireCheckbox().build();
  sheet.getRange(startRow, approveCol, values.length, 1).setDataValidation(checkboxRule);
}

function loadBuiltInSampleIntoSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss.getSheetByName(TAB_REVIEW)) {
    initializeTemplateTabs();
  }
  const sampleRubric = SAMPLE_RUBRICS[0];
  writeRubricToSheet(_getOrCreateSheet(ss, TAB_RUBRIC), sampleRubric);

  const sampleSubs = SAMPLE_SUBMISSIONS.filter(function (s) {
    return s.rubric_id === sampleRubric.rubric_id;
  }).map(function (s) {
    return {
      submissionId: s.submission_id,
      studentLabel: s.student_label,
      answerText: s.answer_text,
      source: "synthetic_sample",
      toolCreatedAssignment: false,
    };
  });
  _appendReviewQueueRows(sampleSubs);
  const reviewSheet = ss.getSheetByName(TAB_REVIEW);
  ss.setActiveSheet(reviewSheet);
  reviewSheet.setActiveRange(reviewSheet.getRange("A2"));
  ss.toast("Loaded 5 Grade 7 Photosynthesis sample submissions at row 2.", "Sample Loaded", 5);
}

function importFromFormsOrCsvTab() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const tabResp = ui.prompt(
    "Import from Forms / CSV Tab",
    "Enter the exact tab name containing responses (e.g., Form Responses 1):",
    ui.ButtonSet.OK_CANCEL
  );
  if (tabResp.getSelectedButton() !== ui.Button.OK) {
    return;
  }
  const sourceName = tabResp.getResponseText().trim();
  const sourceSheet = ss.getSheetByName(sourceName);
  if (!sourceSheet) {
    ui.alert("Tab not found: " + sourceName);
    return;
  }
  const data = sourceSheet.getDataRange().getValues();
  if (data.length < 2) {
    ui.alert("Tab '" + sourceName + "' needs a header row plus at least 1 response row.");
    return;
  }

  const headers = data[0].map(function (h) { return String(h || "").trim().toLowerCase(); });
  let labelIdx = headers.findIndex(function (h) {
    return h.indexOf("student") !== -1 || h.indexOf("email") !== -1 || h.indexOf("name") !== -1;
  });
  if (labelIdx === -1) {
    labelIdx = 0;
  }
  let answerIdx = headers.findIndex(function (h) {
    return h.indexOf("answer") !== -1 || h.indexOf("response") !== -1 || h.indexOf("explanation") !== -1;
  });
  if (answerIdx === -1) {
    answerIdx = headers.length - 1;
  }

  const rows = [];
  for (let i = 1; i < data.length; i += 1) {
    const answerText = String(data[i][answerIdx] || "").trim();
    if (!answerText) {
      continue;
    }
    const label = String(data[i][labelIdx] || ("Student " + i)).trim();
    rows.push({
      submissionId: "imp_" + i + "_" + new Date().getTime().toString().slice(-4),
      studentLabel: label,
      answerText: answerText,
      source: "forms_or_csv",
      toolCreatedAssignment: false,
    });
  }
  if (!ss.getSheetByName(TAB_REVIEW)) {
    initializeTemplateTabs();
  }
  _appendReviewQueueRows(rows);
  ss.setActiveSheet(ss.getSheetByName(TAB_REVIEW));
  ss.toast("Imported " + rows.length + " rows from '" + sourceName + "'.", "Import Complete", 5);
}

function menuListClassroomCourses() {
  const ui = SpreadsheetApp.getUi();
  const courses = listActiveCourses();
  if (courses.length === 0) {
    ui.alert("No ACTIVE Google Classroom courses found for your account.");
    return;
  }
  const lines = courses.map(function (c) {
    return "• " + c.name + (c.section ? " (" + c.section + ")" : "") + " — ID: " + c.id;
  });
  ui.alert("Active Classroom Courses", lines.join("\n"), ui.ButtonSet.OK);
}

function menuCreateClassroomAssignment() {
  const ui = SpreadsheetApp.getUi();
  const rubric = readRubricFromSheet();
  const courses = listActiveCourses();
  if (courses.length === 0) {
    ui.alert("No ACTIVE Classroom courses found.");
    return;
  }
  const listText = courses
    .map(function (c) { return c.id + " : " + c.name; })
    .join("\n");
  const resp = ui.prompt(
    "Create Assignment from Rubric Tab",
    "Paste the Course ID to create '" + rubric.title + "' (unlocks draftGrade writes):\n\n" + listText,
    ui.ButtonSet.OK_CANCEL
  );
  if (resp.getSelectedButton() !== ui.Button.OK) {
    return;
  }
  const courseId = resp.getResponseText().trim();
  const created = createAssignmentFromSheet(courseId, rubric);
  ui.alert(
    "Assignment Created",
    "Created '" + created.title + "' (CourseWork ID: " + created.courseWorkId + ").\n" +
      "Approved rows from this assignment can receive draftGrade writes.\n" +
      (created.alternateLink || ""),
    ui.ButtonSet.OK
  );
}

function menuPullClassroomSubmissions() {
  const ui = SpreadsheetApp.getUi();
  const courseResp = ui.prompt("Pull Classroom Submissions", "Enter Course ID:", ui.ButtonSet.OK_CANCEL);
  if (courseResp.getSelectedButton() !== ui.Button.OK) {
    return;
  }
  const courseId = courseResp.getResponseText().trim();
  const cwList = listCourseWorkForCourse(courseId);
  if (cwList.length === 0) {
    ui.alert("No coursework found for course " + courseId);
    return;
  }
  const summary = cwList
    .map(function (cw) {
      return cw.id + " : " + cw.title + (cw.toolCreatedAssignment ? " [tool-created ✓]" : " [copy-only]");
    })
    .join("\n");
  const cwResp = ui.prompt("Select Assignment", "Enter CourseWork ID:\n\n" + summary, ui.ButtonSet.OK_CANCEL);
  if (cwResp.getSelectedButton() !== ui.Button.OK) {
    return;
  }
  const cwId = cwResp.getResponseText().trim();
  const pulled = pullClassroomSubmissions(courseId, cwId);
  if (pulled.length === 0) {
    ui.alert("No submissions found for that assignment.");
    return;
  }
  _appendReviewQueueRows(pulled);
  SpreadsheetApp.getActiveSpreadsheet().toast(
    "Pulled " + pulled.length + " Classroom submission(s).",
    "Classroom Sync",
    5
  );
}

function draftFeedbackForPendingRows() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const props = PropertiesService.getUserProperties();

  if (props.getProperty(PROP_PAID_ATTESTATION) !== "true") {
    ui.alert("Complete 1. Setup & API Key (Sidebar) and accept the paid-tier privacy attestation first.");
    showSetupSidebar();
    return;
  }

  const effective = _readEffectiveAgentSettings(props);
  const runMode = effective.runMode;
  const reviewerMode = props.getProperty(PROP_REVIEWER_MODE) || "selective";
  const apiKey = props.getProperty(PROP_API_KEY) || "";
  const agentUrl = effective.agentEndpointUrl;
  const agentToken = props.getProperty(PROP_AGENT_TOKEN) || "";

  const rubric = readRubricFromSheet();
  const sheet = ss.getSheetByName(TAB_REVIEW);
  if (!sheet || sheet.getLastRow() < 2) {
    ui.alert("Review_Queue has no rows to grade. Load the sample or import Forms/CSV rows first.");
    return;
  }

  const numRows = sheet.getLastRow() - 1;
  const data = sheet.getRange(2, 1, numRows, REVIEW_QUEUE_COLUMNS.length).getValues();
  let draftedCount = 0;
  let totalCostUsd = 0;

  for (let i = 0; i < data.length; i += 1) {
    const row = data[i];
    const status = String(row[_colIndexByName("Status")] || "").trim();
    const subId = String(row[_colIndexByName("Submission_ID")] || "").trim();
    if (!subId || (status !== "UNGRADED" && status !== "")) {
      continue;
    }

    const submission = {
      submission_id: subId,
      rubric_id: rubric.rubric_id,
      student_label: String(row[_colIndexByName("Student_Label")] || ("Student " + (i + 1))),
      answer_text: String(row[_colIndexByName("Student_Answer")] || ""),
    };

    const result = runMode === "agent"
      ? gradeSubmissionAgentMode(agentUrl, agentToken, rubric, submission, {
        reviewerMode: reviewerMode,
      })
      : gradeSubmissionLiteMode(apiKey, rubric, submission, { reviewerMode: reviewerMode });

    const draft = result.draft;
    const det = result.deterministicCheck;
    const quotesText = (draft.criteria || [])
      .map(function (c) {
        return "[" + c.criterion_id + '] "' + c.evidence_quote + '"';
      })
      .join("\n");
    const commentsText = (draft.criteria || [])
      .map(function (c) {
        return "[" + c.criterion_id + "] " + c.comment;
      })
      .join("\n");

    const flagParts = [];
    if (det && det.injection_signals && det.injection_signals.length > 0) {
      flagParts.push("SECURITY_ALERT: " + det.injection_signals.join(", "));
    }
    if (det && !det.passed) {
      flagParts.push("VERIFY_ISSUES: " + det.issues.length);
    }
    if (result.revised) {
      flagParts.push("REVISED_ONCE");
    }
    if (result.reviewVerdict) {
      flagParts.push(
        result.reviewVerdict.approved_for_teacher ? "REVIEWER_PASS" : "REVIEWER_FLAGGED"
      );
    }
    flagParts.push("conf=" + Number(draft.overall_confidence).toFixed(2));
    if (Array.isArray(draft.flags) && draft.flags.length > 0) {
      flagParts.push("flags=" + draft.flags.join(","));
    }

    const metaBundle = {
      draft: draft,
      deterministicCheck: det,
      reviewVerdict: result.reviewVerdict || null,
      revised: Boolean(result.revised),
      totalCostUsd: Number(result.totalCostUsd || 0),
    };

    const sheetRow = i + 2;
    row[_colIndexByName("Verbatim_Evidence_Quotes")] = quotesText;
    row[_colIndexByName("Draft_Comment")] = commentsText;
    row[_colIndexByName("Suggested_Draft_Score")] = draft.total_score;
    row[_colIndexByName("Max_Points")] = draft.max_total_score;
    row[_colIndexByName("Confidence_and_Flags")] = flagParts.join(" | ");
    row[_colIndexByName("Teacher_Final_Score")] = "";
    row[_colIndexByName("Approve")] = false;
    row[_colIndexByName("Status")] = "PENDING_TEACHER_APPROVAL";
    row[_colIndexByName("Copy_Ready_Feedback")] = formatCopyReadyFeedback(draft, "", "");
    row[_colIndexByName("Criterion_Breakdown_JSON")] = JSON.stringify(metaBundle);
    row[_colIndexByName("AI_Original_Comment")] = commentsText;

    sheet.getRange(sheetRow, 1, 1, REVIEW_QUEUE_COLUMNS.length).setValues([row]);
    draftedCount += 1;
    totalCostUsd += Number(result.totalCostUsd || 0);
  }

  ui.alert(
    "Drafting Complete",
    "Drafted " + draftedCount + " row(s) as PENDING_TEACHER_APPROVAL.\n" +
      "Estimated API spend: $" + totalCostUsd.toFixed(4) + "\n\n" +
      "No grades have been pushed. Review Evidence -> Comments -> Score, then tick Approve.",
    ui.ButtonSet.OK
  );
}

function pushApprovedRows() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(TAB_REVIEW);
  const auditSheet = _getOrCreateSheet(ss, TAB_AUDIT);
  if (!sheet || sheet.getLastRow() < 2) {
    ui.alert("Review_Queue is empty.");
    return;
  }

  const postDriveComment =
    PropertiesService.getUserProperties().getProperty(PROP_POST_DRIVE_COMMENT) === "true";
  const numRows = sheet.getLastRow() - 1;
  const data = sheet.getRange(2, 1, numRows, REVIEW_QUEUE_COLUMNS.length).getValues();
  const eligible = [];

  for (let i = 0; i < data.length; i += 1) {
    const r = data[i];
    const rowObj = {
      sheetRow: i + 2,
      raw: r,
      submissionId: String(r[_colIndexByName("Submission_ID")] || "").trim(),
      studentLabel: String(r[_colIndexByName("Student_Label")] || ""),
      approve: r[_colIndexByName("Approve")] === true,
      status: String(r[_colIndexByName("Status")] || "").trim(),
      courseId: String(r[_colIndexByName("Course_ID")] || "").trim(),
      courseWorkId: String(r[_colIndexByName("CourseWork_ID")] || "").trim(),
      classroomSubmissionId: String(r[_colIndexByName("Classroom_Submission_ID")] || "").trim(),
      driveFileId: String(r[_colIndexByName("Drive_File_ID")] || "").trim(),
      toolCreatedAssignment: r[_colIndexByName("Tool_Created_Assignment")] === true,
    };
    const guard = validateDraftPushAllowed(rowObj);
    if (guard.allowed) {
      eligible.push({ rowObj: rowObj, guard: guard });
    }
  }

  if (eligible.length === 0) {
    ui.alert(
      "No Approved Rows Ready",
      "Tick the Approve checkbox (Col J) on PENDING_TEACHER_APPROVAL rows before pushing.",
      ui.ButtonSet.OK
    );
    return;
  }

  const confirm = ui.alert(
    "Confirm Approved Draft Push",
    "Proceed with " + eligible.length + " teacher-approved row(s)?\n\n" +
      "ONLY draftGrade is written (on tool-created assignments). " +
      "Final grades are NEVER written and student work is NEVER returned.",
    ui.ButtonSet.YES_NO
  );
  if (confirm !== ui.Button.YES) {
    return;
  }

  const auditRows = [];
  let classroomWrites = 0;
  let commentWrites = 0;
  const warnings = [];

  for (let i = 0; i < eligible.length; i += 1) {
    const item = eligible[i].rowObj;
    const raw = item.raw;
    const aiScore = Number(raw[_colIndexByName("Suggested_Draft_Score")] || 0);
    const overrideRaw = raw[_colIndexByName("Teacher_Final_Score")];
    const finalScore = overrideRaw !== "" && overrideRaw !== null ? Number(overrideRaw) : aiScore;
    const scoreDelta = Math.round((finalScore - aiScore) * 100) / 100;

    const origComment = String(raw[_colIndexByName("AI_Original_Comment")] || "");
    const editedComment = String(raw[_colIndexByName("Draft_Comment")] || "");
    const editDistance = computeEditDistance(origComment, editedComment);

    let meta = {};
    try {
      meta = JSON.parse(String(raw[_colIndexByName("Criterion_Breakdown_JSON")] || "{}"));
    } catch (err) {
      meta = {};
    }
    const copyReady = meta.draft
      ? formatCopyReadyFeedback(meta.draft, finalScore, editedComment !== origComment ? editedComment : "")
      : String(raw[_colIndexByName("Copy_Ready_Feedback")] || "");

    const pushRes = pushSingleApprovedDraftGrade(item, finalScore, copyReady, {
      postDriveComment: postDriveComment,
    });
    if (pushRes.classroomPatched) {
      classroomWrites += 1;
    }
    if (pushRes.commentPosted) {
      commentWrites += 1;
    }
    if (pushRes.warning) {
      warnings.push(item.submissionId + ": " + pushRes.warning);
    }

    raw[_colIndexByName("Copy_Ready_Feedback")] = copyReady;
    raw[_colIndexByName("Status")] = pushRes.pushed ? "DRAFT_PUSHED" : item.status;
    sheet.getRange(item.sheetRow, 1, 1, REVIEW_QUEUE_COLUMNS.length).setValues([raw]);

    const reviewerFlagged = Boolean(
      meta.reviewVerdict && meta.reviewVerdict.approved_for_teacher === false
    );
    auditRows.push([
      new Date().toISOString(),
      item.submissionId,
      item.studentLabel,
      "approve",
      pushRes.mode,
      aiScore,
      finalScore,
      scoreDelta,
      editDistance,
      reviewerFlagged,
      Boolean(meta.revised),
      Boolean(pushRes.classroomPatched),
      Boolean(pushRes.commentPosted),
      Number(meta.totalCostUsd || 0),
      pushRes.warning || "",
    ]);
  }

  const nextAuditRow = Math.max(auditSheet.getLastRow() + 1, 5);
  auditSheet.getRange(nextAuditRow, 1, auditRows.length, AUDIT_LOG_HEADERS.length).setValues(auditRows);

  const summaryMsg = [
    "Processed " + auditRows.length + " approved row(s).",
    "Classroom draftGrade writes: " + classroomWrites,
    "Drive Doc comments posted: " + commentWrites,
    "Audit_Log entries appended: " + auditRows.length,
  ];
  if (warnings.length > 0) {
    summaryMsg.push("\nNotes:\n" + warnings.join("\n"));
  }
  ui.alert("Push Complete", summaryMsg.join("\n"), ui.ButtonSet.OK);
}

function buildClassReteachDigestTab() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const rubric = readRubricFromSheet();
  const reviewSheet = ss.getSheetByName(TAB_REVIEW);
  const digestSheet = _getOrCreateSheet(ss, TAB_DIGEST);

  if (!reviewSheet || reviewSheet.getLastRow() < 2) {
    SpreadsheetApp.getUi().alert("No rows found in Review_Queue.");
    return;
  }

  const data = reviewSheet.getRange(2, 1, reviewSheet.getLastRow() - 1, REVIEW_QUEUE_COLUMNS.length).getValues();
  const stagedRecords = [];
  for (let i = 0; i < data.length; i += 1) {
    const r = data[i];
    const jsonRaw = String(r[_colIndexByName("Criterion_Breakdown_JSON")] || "").trim();
    if (!jsonRaw) {
      continue;
    }
    try {
      const meta = JSON.parse(jsonRaw);
      const overrideVal = r[_colIndexByName("Teacher_Final_Score")];
      stagedRecords.push({
        student_label: String(r[_colIndexByName("Student_Label")] || ("Student " + (i + 1))),
        teacher_final_score: overrideVal !== "" && overrideVal !== null ? Number(overrideVal) : null,
        draft: meta.draft,
        deterministic_check: meta.deterministicCheck || null,
        review_verdict: meta.reviewVerdict || null,
      });
    } catch (err) {
      // Skip malformed rows cleanly.
    }
  }

  const aggregate = aggregateClassResults(rubric, stagedRecords, 0.70);
  const props = PropertiesService.getUserProperties();
  const effective = _readEffectiveAgentSettings(props);
  const runMode = effective.runMode;
  const apiKey = props.getProperty(PROP_API_KEY) || "";
  const agentUrl = effective.agentEndpointUrl;
  const agentToken = props.getProperty(PROP_AGENT_TOKEN) || "";
  const paidOk = props.getProperty(PROP_PAID_ATTESTATION) === "true";

  let llmDigest = null;
  let digestNote = "Deterministic anonymized stats only (set paid API key or Cloud Run URL in Sidebar for AI narrative).";
  if (paidOk && stagedRecords.length > 0 && runMode === "agent" && agentUrl) {
    try {
      const resp = generateClassReteachDigestAgentMode(agentUrl, agentToken, rubric, aggregate);
      llmDigest = resp.digest;
      digestNote = "Generated via Agent Mode endpoint ($" + resp.costUsd.toFixed(4) + ").";
    } catch (err) {
      digestNote = "AI digest skipped (" + err.message + "); showing deterministic stats.";
    }
  } else if (paidOk && stagedRecords.length > 0 && apiKey) {
    try {
      const resp = generateClassReteachDigest(apiKey, rubric, aggregate);
      llmDigest = resp.digest;
      digestNote = "Generated with " + RUBRIC_SPEC.models.defaults.digest + " ($" + resp.costUsd.toFixed(4) + ").";
    } catch (err) {
      digestNote = "AI digest skipped (" + err.message + "); showing deterministic stats.";
    }
  }

  digestSheet.clear();
  const rows = [
    ["Class Re-teach Digest — " + rubric.title, digestNote],
    ["Submissions Analyzed", aggregate.submissions_analyzed],
    ["Class Average Score", aggregate.class_average_score + " / " + aggregate.max_total_score],
    ["Students Flagged for Review", aggregate.students_needing_review.join("; ") || "None"],
    ["", ""],
    ["Criterion Breakdown", "Avg Score | Below Proficiency"],
  ];
  for (let i = 0; i < aggregate.criterion_stats.length; i += 1) {
    const cs = aggregate.criterion_stats[i];
    rows.push([
      cs.title + " (" + cs.criterion_id + ")",
      cs.average_score + " / " + cs.max_points + "  |  " +
        cs.count_below_proficiency + " student(s) (" + cs.pct_below_proficiency + "%)",
    ]);
  }
  rows.push(["", ""]);
  rows.push(["Top Misconceptions (Anonymized)", ""]);
  if (llmDigest && Array.isArray(llmDigest.top_misconceptions)) {
    for (let i = 0; i < llmDigest.top_misconceptions.length; i += 1) {
      const m = llmDigest.top_misconceptions[i];
      rows.push([
        m.criterion_id + " (" + m.affected_count + " affected)",
        formatMisconceptionRowText(m),
      ]);
    }
    rows.push(["", ""]);
    rows.push(["5-Minute Re-teach Plan", llmDigest.five_minute_reteach_plan || ""]);
  } else {
    rows.push(["Summary", "Run with a configured paid API key or Agent Mode URL to generate top 1-3 misconceptions and a 5-minute re-teach plan."]);
  }

  digestSheet.getRange(1, 1, rows.length, 2).setValues(rows).setWrap(true).setVerticalAlignment("top");
  digestSheet.getRange(1, 1, 1, 2).setFontWeight("bold").setBackground("#137333").setFontColor("#ffffff");
  digestSheet.getRange(6, 1, 1, 2).setFontWeight("bold").setBackground("#e8f0fe");
  digestSheet.setColumnWidth(1, 260);
  digestSheet.setColumnWidth(2, 620);
  ss.setActiveSheet(digestSheet);
}
