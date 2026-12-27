/**
 * Optional Google Classroom v1 + Drive v3 integration.
 *
 * HARD SAFETY INVARIANT:
 * This module ONLY ever patches draftGrade on coursework created by this script.
 * It NEVER writes final grades and NEVER sends submissions back to students.
 * Teachers always review, finalize, and send work back manually inside Classroom.
 */

const _TOOL_CREATED_PROP_KEY = "TOOL_CREATED_COURSEWORK_IDS";

function _getToolCreatedCourseWorkIds() {
  const raw = PropertiesService.getDocumentProperties().getProperty(_TOOL_CREATED_PROP_KEY);
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

function _recordToolCreatedCourseWorkId(courseWorkId) {
  const existing = _getToolCreatedCourseWorkIds();
  const idStr = String(courseWorkId);
  if (existing.indexOf(idStr) === -1) {
    existing.push(idStr);
    PropertiesService.getDocumentProperties().setProperty(
      _TOOL_CREATED_PROP_KEY,
      JSON.stringify(existing)
    );
  }
}

function listActiveCourses() {
  const res = Classroom.Courses.list({
    teacherId: "me",
    courseStates: ["ACTIVE"],
    pageSize: 50,
  });
  const courses = res.courses || [];
  return courses.map(function (c) {
    return {
      id: c.id,
      name: c.name,
      section: c.section || "",
    };
  });
}

function listCourseWorkForCourse(courseId) {
  const ownedIds = _getToolCreatedCourseWorkIds();
  const res = Classroom.Courses.CourseWork.list(courseId, { pageSize: 50 });
  const items = res.courseWork || [];
  return items.map(function (cw) {
    return {
      id: cw.id,
      title: cw.title,
      workType: cw.workType,
      maxPoints: cw.maxPoints,
      state: cw.state,
      toolCreatedAssignment: ownedIds.indexOf(String(cw.id)) !== -1,
    };
  });
}

function createAssignmentFromSheet(courseId, rubric) {
  let totalMaxPoints = 0;
  for (let i = 0; i < rubric.criteria.length; i += 1) {
    totalMaxPoints += Number(rubric.criteria[i].max_points);
  }
  const descriptionLines = [
    rubric.prompt,
    "",
    "Rubric Criteria (total " + totalMaxPoints + " pts):",
  ];
  for (let i = 0; i < rubric.criteria.length; i += 1) {
    const c = rubric.criteria[i];
    descriptionLines.push("- " + c.title + " (" + c.max_points + " pts): " + c.description);
  }

  const created = Classroom.Courses.CourseWork.create(
    {
      title: rubric.title,
      description: descriptionLines.join("\n"),
      workType: "ASSIGNMENT",
      maxPoints: totalMaxPoints,
      state: "PUBLISHED",
    },
    courseId
  );
  _recordToolCreatedCourseWorkId(created.id);

  return {
    courseId: courseId,
    courseWorkId: created.id,
    title: created.title,
    alternateLink: created.alternateLink || "",
  };
}

function extractGoogleDocText(driveFileId) {
  try {
    const blob = Drive.Files.export(driveFileId, "text/plain");
    return { text: blob.getDataAsString("UTF-8").trim(), warning: "" };
  } catch (exportErr) {
    try {
      const doc = DocumentApp.openById(driveFileId);
      return { text: doc.getBody().getText().trim(), warning: "" };
    } catch (docErr) {
      return {
        text: "",
        warning: "Could not read attached Doc (" + driveFileId + "): " + docErr.message,
      };
    }
  }
}

function pullClassroomSubmissions(courseId, courseWorkId) {
  const ownedIds = _getToolCreatedCourseWorkIds();
  const isToolCreated = ownedIds.indexOf(String(courseWorkId)) !== -1;

  const rosterRes = Classroom.Courses.Students.list(courseId, { pageSize: 100 });
  const studentsById = {};
  const students = rosterRes.students || [];
  for (let i = 0; i < students.length; i += 1) {
    const s = students[i];
    studentsById[s.userId] =
      (s.profile && s.profile.name && s.profile.name.fullName) || s.userId;
  }

  const subRes = Classroom.Courses.CourseWork.StudentSubmissions.list(courseId, courseWorkId, {
    pageSize: 100,
  });
  const submissions = subRes.studentSubmissions || [];
  const rows = [];

  for (let i = 0; i < submissions.length; i += 1) {
    const sub = submissions[i];
    const studentLabel = studentsById[sub.userId] || ("Student " + (i + 1));
    let answerText = "";
    let driveFileId = "";
    let warning = "";

    if (sub.shortAnswerSubmission && sub.shortAnswerSubmission.answer) {
      answerText = String(sub.shortAnswerSubmission.answer).trim();
    } else if (sub.assignmentSubmission && Array.isArray(sub.assignmentSubmission.attachments)) {
      const attachments = sub.assignmentSubmission.attachments;
      for (let a = 0; a < attachments.length; a += 1) {
        const df = attachments[a].driveFile;
        if (df && df.id) {
          driveFileId = df.id;
          const extracted = extractGoogleDocText(df.id);
          answerText = extracted.text;
          warning = extracted.warning;
          break;
        }
      }
    }

    rows.push({
      submissionId: "cls_" + sub.id,
      studentLabel: studentLabel,
      answerText: answerText,
      source: "classroom",
      courseId: courseId,
      courseWorkId: courseWorkId,
      classroomSubmissionId: sub.id,
      driveFileId: driveFileId,
      toolCreatedAssignment: isToolCreated,
      warning: warning,
    });
  }
  return rows;
}

function pushSingleApprovedDraftGrade(row, finalScore, feedbackText, options) {
  const guard = validateDraftPushAllowed(row);
  if (!guard.allowed) {
    return {
      pushed: false,
      mode: guard.mode,
      commentPosted: false,
      warning: guard.reason,
    };
  }

  let classroomPatched = false;
  let commentPosted = false;
  const warnings = [];

  if (guard.mode === "classroom_draft_grade") {
    Classroom.Courses.CourseWork.StudentSubmissions.patch(
      { draftGrade: Number(finalScore) },
      row.courseId,
      row.courseWorkId,
      row.classroomSubmissionId,
      { updateMask: "draftGrade" }
    );
    classroomPatched = true;
  }

  const opts = options || {};
  if (opts.postDriveComment === true && row.driveFileId && feedbackText) {
    try {
      Drive.Comments.create(
        { content: feedbackText },
        row.driveFileId,
        { fields: "id" }
      );
      commentPosted = true;
    } catch (err) {
      warnings.push(
        "Drive comment skipped (use Copy_Ready_Feedback column): " + err.message
      );
    }
  }

  return {
    pushed: true,
    classroomPatched: classroomPatched,
    mode: guard.mode,
    commentPosted: commentPosted,
    warning: warnings.join(" | "),
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    listActiveCourses,
    listCourseWorkForCourse,
    createAssignmentFromSheet,
    extractGoogleDocText,
    pullClassroomSubmissions,
    pushSingleApprovedDraftGrade,
  };
}
