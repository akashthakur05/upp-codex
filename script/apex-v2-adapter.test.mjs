import test from "node:test";
import assert from "node:assert/strict";
import {
  aggregateApexQuestionsBySection,
  extractApexQuestionsUrl,
  extractApexTests,
  getApexApiHeaders,
  normalizeApexAssessment,
  normalizeApexQuestions,
} from "./apex-v2-adapter.mjs";

const item = {
  id: "2935074",
  title: "UPP SI",
  isFree: true,
  durationMinutes: 120,
  questionCount: 160,
  maxMarks: 400,
  myAttempt: { attemptId: "53751217" },
};

const assessment = {
  id: "2935074",
  title: "UPP SI",
  durationMinutes: 120,
  questionCount: 160,
  maxMarks: 400,
  sections: [
    { id: "1198421", cmsSectionId: "223", title: "Hindi" },
    { id: "1198422", cmsSectionId: "215", title: "Basic Law" },
    { id: "1198423", cmsSectionId: "222", title: "Numerical Ability" },
    { id: "1198424", cmsSectionId: "224", title: "Reasoning" },
    { id: "1198425", cmsSectionId: "225", title: "General Knowledge" },
  ],
};

const question = {
  id: "34128892",
  question: "<p>Question?</p>",
  option_1: "<p>A</p>",
  option_2: "<p>B</p>",
  option_3: "<p>C</p>",
  option_4: "<p>D</p>",
  answer: "4",
  solution_text: "<p>Solution</p>",
  section_id: "1198421",
  positive_marks: "2.50",
  negative_marks: "0.00",
};

test("extracts RWA test items", () => {
  assert.deepEqual(extractApexTests({ items: [item] }), [item]);
  assert.throws(() => extractApexTests({ data: [] }), /Unexpected Apex test-list/);
});

test("uses the env bearer token instead of a stale configured authorization header", () => {
  const headers = getApexApiHeaders("Bearer fresh-token", "device-1", {
    authorization: "stale-token",
    "auth-key": "appxapi",
  });
  assert.equal(headers.Authorization, "Bearer fresh-token");
  assert.equal(headers["auth-key"], "appxapi");
  assert.equal(headers["x-device-id"], "device-1");
  assert.equal(headers["x-device-hw-id"], "device-1");
  assert.equal(headers["x-platform"], "web");
  assert.throws(() => getApexApiHeaders("", {}), /RWA_API_TOKEN is required/);
  assert.throws(() => getApexApiHeaders("token", "", {}), /RWA_DEVICE_ID is required/);
});

test("validates questions URL from the result response", () => {
  const url = "https://media-legacy.rojgarwithankit.co.in/question-files/2935074/81cd08848890cc3ace1ef331fe8fc1a9.json";
  assert.equal(extractApexQuestionsUrl({ assessment, questionsUrl: url }, "2935074"), url);
  const alternateCdnUrl = "https://cdn.rojgarwithankit.co.in/question-files/2678913/test-file.json";
  assert.equal(
    extractApexQuestionsUrl({
      assessment: { ...assessment, id: "2678913" },
      questionsUrl: alternateCdnUrl,
    }, "2678913"),
    alternateCdnUrl,
  );
  assert.equal(
    extractApexQuestionsUrl({
      assessment: { ...assessment, id: "2678913" },
      questionsUrl: url,
    }, "2678913"),
    url,
  );
  const classxAssetUrl = "https://testseries-assets-v3.classx.co.in/question-files/2678913/test-file.json";
  assert.equal(
    extractApexQuestionsUrl({
      assessment: { ...assessment, id: "2678913" },
      questionsUrl: classxAssetUrl,
    }, "2678913"),
    classxAssetUrl,
  );
  const legacyAssetUrl =
    "https://testseries-assets-v3.classx.co.in/test_title_question/rozgar_db/53110/53110_questions0.24105221946027333.json";
  assert.equal(
    extractApexQuestionsUrl({
      assessment: { ...assessment, id: "2678913" },
      questionsUrl: legacyAssetUrl,
    }, "2678913"),
    legacyAssetUrl,
  );
  const hashedAssetUrl =
    "https://testseries-assets-v3.classx.co.in/tests/json/78946428395289ccabbb4cc6/f6533ee443bb63be1a9d6e9d.bin";
  assert.equal(
    extractApexQuestionsUrl({
      assessment: { ...assessment, id: "1236430" },
      questionsUrl: hashedAssetUrl,
    }, "1236430"),
    hashedAssetUrl,
  );
  assert.throws(
    () => extractApexQuestionsUrl({
      assessment,
      questionsUrl: "https://example.test/question-files/2935074/file.json?secret=hidden",
    }, "2935074"),
    error => error.message.includes("Unexpected Apex questions host") &&
      error.message.includes("example.test") &&
      !error.message.includes("secret"),
  );
  assert.throws(
    () => extractApexQuestionsUrl({
      assessment,
      questionsUrl: "https://media-legacy.rojgarwithankit.co.in/questions/file.txt",
    }, "2935074"),
    /Unexpected Apex questions path/,
  );
});

test("normalizes assessment metadata and sections", () => {
  const normalized = normalizeApexAssessment(assessment, item, "549");
  assert.equal(normalized.attemptId, "53751217");
  assert.equal(normalized.test.id, "2935074");
  assert.equal(normalized.test.test_series_id, "549");
  assert.deepEqual(normalized.sectionMap, {
    "215": "Basic Law",
    "222": "Numerical Ability",
    "223": "Hindi",
    "224": "Reasoning",
    "225": "General Knowledge",
  });
  assert.deepEqual(normalized.sectionIdMap, {
    "1198421": "223",
    "1198422": "215",
    "1198423": "222",
    "1198424": "224",
    "1198425": "225",
    "223": "223",
    "215": "215",
    "222": "222",
    "224": "224",
    "225": "225",
  });

  const assessmentWithoutAttempt = normalizeApexAssessment(
    assessment,
    { ...item, myAttempt: undefined },
    "549",
  );
  assert.equal(assessmentWithoutAttempt.attemptId, null);
});

test("normalizes RWA question records to the current viewer shape", () => {
  const [normalized] = normalizeApexQuestions([question], "2935074", "549", {
    "1198421": "Hindi",
  });
  assert.equal(normalized.answer, "4");
  assert.equal(normalized.section_id, "1198421");
  assert.equal(normalized.option_4, "<p>D</p>");
  assert.equal(normalized.test_id, "2935074");

  const [cmsSectionQuestion] = normalizeApexQuestions(
    [{ ...question, section_id: "223" }],
    "2935074",
    "549",
    { "223": "Hindi" },
    { "223": "223", "1198421": "223" },
  );
  assert.equal(cmsSectionQuestion.section_id, "223");

  const nextAssessment = normalizeApexAssessment({
    ...assessment,
    id: "2678913",
    sections: [{ id: "1054736", cmsSectionId: "223", title: "Hindi" }],
  }, { ...item, id: "2678913" }, "549");
  assert.deepEqual(nextAssessment.sectionMap, { "223": "Hindi" });
  assert.equal(nextAssessment.sectionIdMap["1054736"], "223");
});

test("normalizes questions with five options and a fifth correct answer", () => {
  const [normalized] = normalizeApexQuestions(
    [{ ...question, option_5: "<p>E</p>", answer: "5" }],
    "2935074",
    "549",
    { "1198421": "Hindi" },
  );
  assert.deepEqual(normalized.options, ["<p>A</p>", "<p>B</p>", "<p>C</p>", "<p>D</p>", "<p>E</p>"]);
  assert.equal(normalized.option_5, "<p>E</p>");
  assert.equal(normalized.answer, "5");
});

test("normalizes questions with three contiguous options", () => {
  const [normalized] = normalizeApexQuestions(
    [{ ...question, option_3: "<p>C</p>", option_4: "", answer: "1" }],
    "2935074",
    "549",
    { "1198421": "Hindi" },
  );
  assert.deepEqual(normalized.options, ["<p>A</p>", "<p>B</p>", "<p>C</p>"]);
  assert.equal(normalized.option_4, "");
  assert.equal(normalized.answer, "1");
});

test("rejects gaps in question option numbering", () => {
  assert.throws(
    () => normalizeApexQuestions(
      [{ ...question, option_2: "", answer: "1" }],
      "2935074",
      "549",
      { "1198421": "Hindi" },
    ),
    /requires at least two contiguous options/,
  );
});

test("aggregates repeated question IDs separately for each test", () => {
  const grouped = aggregateApexQuestionsBySection([
    { ...question, id: "shared-question", test_id: "test-1", section_id: "213" },
    { ...question, id: "shared-question", test_id: "test-2", section_id: "213" },
    { ...question, id: "shared-question", test_id: "test-1", section_id: "213" },
  ]);
  const aggregated = [...grouped.get("213").values()];

  assert.equal(aggregated.length, 3);
  assert.deepEqual(aggregated.map(entry => entry.id), [
    "test-1:shared-question",
    "test-2:shared-question",
    "test-1:shared-question:2",
  ]);
  assert.deepEqual(aggregated.map(entry => entry.source_question_id), [
    "shared-question",
    "shared-question",
    "shared-question",
  ]);
});
