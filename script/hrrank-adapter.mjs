const asHtml = value => String(value ?? "").trim();

function bilingualHtml(english, hindi) {
  const en = asHtml(english);
  const hi = asHtml(hindi);

  if (!en) return hi;
  if (!hi || hi === en) return en;
  return `<div>${en}</div><div>${hi}</div>`;
}

function validateId(value, label) {
  const id = String(value ?? "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    throw new Error(`Invalid HRRank ${label}`);
  }
  return id;
}

export function getHRRankCredentials(source, env = process.env) {
  const prefix = String(source?.credentialEnvPrefix ?? "");
  if (!/^[A-Z][A-Z0-9_]*$/.test(prefix)) {
    throw new Error("Invalid HRRank credential environment prefix");
  }

  const tokenKey = `${prefix}_API_TOKEN`;
  const userIdKey = `${prefix}_USER_ID`;
  const token = env[tokenKey];
  const userId = env[userIdKey];
  if (!token || !userId) {
    throw new Error(`HRRank credentials are missing; configure ${tokenKey} and ${userIdKey}`);
  }

  return { token, userId };
}

export function getHRRankApiBase(source) {
  let url;
  try {
    url = new URL(source?.apiBase);
  } catch {
    throw new Error("Invalid HRRank API base URL");
  }

  if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("HRRank API base URL must be an HTTPS origin");
  }

  return url.origin;
}

export function extractSeries(response) {
  if (Number(response?.state) !== 200 || !Array.isArray(response?.data?.series)) {
    throw new Error("Unexpected HRRank series response");
  }
  return response.data.series;
}

export function normalizeQuestion(question, sectionId, seriesId, packageId) {
  if (question?.quesType !== "single_choice") {
    throw new Error(`Unsupported HRRank question type for ${question?._id ?? "unknown question"}`);
  }

  const id = validateId(question._id ?? question.qid, "question ID");
  const answer = String(question.answer_en || question.answer_hi || "");
  if (!/^[1-4]$/.test(answer)) {
    throw new Error(`Invalid HRRank answer for question ${id}`);
  }

  const options = [1, 2, 3, 4].map(optionNumber => {
    const option = bilingualHtml(
      question[`option_en_${optionNumber}`],
      question[`option_hi_${optionNumber}`],
    );
    if (!option) {
      throw new Error(`Missing HRRank option ${optionNumber} for question ${id}`);
    }
    return option;
  });

  const prompt = bilingualHtml(
    `${asHtml(question.comprehensive_en)}${asHtml(question.question_en)}`,
    `${asHtml(question.comprehensive_hi)}${asHtml(question.question_hi)}`,
  );
  if (!prompt) {
    throw new Error(`Missing HRRank prompt for question ${id}`);
  }

  return {
    id,
    test_series_id: String(packageId),
    test_id: String(seriesId),
    question: prompt,
    options,
    option_1: options[0],
    option_2: options[1],
    option_3: options[2],
    option_4: options[3],
    answer,
    solution_text: bilingualHtml(question.solution_en, question.solution_hi),
    section_id: validateId(sectionId, "section ID"),
    positive_marks: String(question.marks ?? "0"),
    negative_marks: String(question.negative_marks ?? "0"),
  };
}

export function normalizeQuestionResponse(response, seriesId, packageId) {
  if (Number(response?.state) !== 200 || !Array.isArray(response?.data)) {
    throw new Error(`Unexpected HRRank questions response for series ${seriesId}`);
  }

  const questions = [];
  const sectionMap = {};

  for (const section of response.data) {
    if (!section?.all_questions || typeof section.all_questions !== "object") continue;

    for (const [sectionKey, sectionQuestions] of Object.entries(section.all_questions)) {
      if (!Array.isArray(sectionQuestions)) {
        throw new Error(`Invalid HRRank questions list for section ${sectionKey}`);
      }

      const sectionId = validateId(sectionKey, "section ID");
      const sectionName = String(section.section_name ?? sectionId);
      for (const question of sectionQuestions) {
        const questionSectionId = validateId(
          question.sec_id ?? sectionId,
          "section ID",
        );
        sectionMap[questionSectionId] = sectionName;
        questions.push(normalizeQuestion(
          question,
          questionSectionId,
          seriesId,
          packageId,
        ));
      }
    }
  }

  if (questions.length === 0) {
    throw new Error(`HRRank returned no questions for series ${seriesId}`);
  }

  return { questions, sectionMap };
}
