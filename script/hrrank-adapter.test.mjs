import test from "node:test";
import assert from "node:assert/strict";
import {
  extractSeries,
  getHRRankApiBase,
  getHRRankCredentials,
  normalizeQuestion,
  normalizeQuestionResponse,
} from "./hrrank-adapter.mjs";

const question = {
  _id: "question-1",
  quesType: "single_choice",
  answer_en: "3",
  question_en: "<p>Question?</p>",
  question_hi: "<p>प्रश्न?</p>",
  option_en_1: "<p>A</p>",
  option_hi_1: "<p>अ</p>",
  option_en_2: "<p>B</p>",
  option_hi_2: "<p>ब</p>",
  option_en_3: "<p>C</p>",
  option_hi_3: "<p>स</p>",
  option_en_4: "<p>D</p>",
  option_hi_4: "<p>द</p>",
  solution_en: "<p>Correct option 3</p>",
  solution_hi: "<p>सही उत्तर 3</p>",
  marks: "2.5",
  negative_marks: "0",
};

test("extracts HRRank series from the paginated response envelope", () => {
  const series = [{ _id: "series-1" }];
  assert.deepEqual(extractSeries({ state: 200, data: { series } }), series);
});

test("resolves credentials independently for each HRRank provider profile", () => {
  const credentials = getHRRankCredentials(
    { credentialEnvPrefix: "HRRANK_PROVIDER_A" },
    {
      HRRANK_PROVIDER_A_API_TOKEN: "token-a",
      HRRANK_PROVIDER_A_USER_ID: "user-a",
      HRRANK_PROVIDER_B_API_TOKEN: "token-b",
      HRRANK_PROVIDER_B_USER_ID: "user-b",
    },
  );

  assert.deepEqual(credentials, { token: "token-a", userId: "user-a" });
  assert.equal(getHRRankApiBase({ apiBase: "https://backend.example.test/" }), "https://backend.example.test");
  assert.throws(
    () => getHRRankCredentials({ credentialEnvPrefix: "HRRANK_PROVIDER_A" }, {}),
    /HRRANK_PROVIDER_A_API_TOKEN and HRRANK_PROVIDER_A_USER_ID/,
  );
  assert.throws(
    () => getHRRankApiBase({ apiBase: "http://backend.example.test" }),
    /HTTPS origin/,
  );
});

test("normalizes bilingual questions to the existing MCQ shape", () => {
  const normalized = normalizeQuestion(question, "section-1", "series-1", "package-1");

  assert.equal(normalized.id, "question-1");
  assert.equal(normalized.answer, "3");
  assert.equal(normalized.test_id, "series-1");
  assert.match(normalized.question, /प्रश्न/);
  assert.match(normalized.option_3, /स/);
  assert.match(normalized.solution_text, /सही उत्तर/);
});

test("extracts questions grouped by section", () => {
  const result = normalizeQuestionResponse({
    state: 200,
    data: [{
      section_name: "Reasoning",
      all_questions: { "section-1": [question] },
    }],
  }, "series-1", "package-1");

  assert.equal(result.questions.length, 1);
  assert.equal(result.sectionMap["section-1"], "Reasoning");
});

test("rejects unsupported question types and invalid answer indices", () => {
  assert.throws(
    () => normalizeQuestion({ ...question, quesType: "multiple_choice" }, "section-1", "series-1", "package-1"),
    /Unsupported HRRank question type/,
  );
  assert.throws(
    () => normalizeQuestion({ ...question, answer_en: "5" }, "section-1", "series-1", "package-1"),
    /Invalid HRRank answer/,
  );
});
