function requiredId(value, label) {
  const id = String(value ?? "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    throw new Error(`Invalid Apex ${label}`);
  }
  return id;
}

export function extractApexTests(response) {
  if (!Array.isArray(response?.items)) {
    throw new Error("Unexpected Apex test-list response");
  }
  return response.items;
}

export function getApexApiHeaders(token, deviceId, configuredHeaders = {}) {
  const bearerToken = String(token ?? "").trim().replace(/^Bearer\s+/i, "");
  if (!bearerToken) {
    throw new Error("RWA_API_TOKEN is required for Apex API v2");
  }
  const resolvedDeviceId = String(deviceId ?? "").trim();
  if (!resolvedDeviceId) {
    throw new Error("RWA_DEVICE_ID is required for Apex API v2");
  }

  const headers = {};
  for (const [name, value] of Object.entries(configuredHeaders)) {
    if (name.toLowerCase() !== "authorization") headers[name] = value;
  }
  headers.Accept = "application/json";
  headers.Authorization = `Bearer ${bearerToken}`;
  headers["x-app-build"] = "web";
  headers["x-app-version"] = "0.1.0";
  headers["x-device-hw-id"] = resolvedDeviceId;
  headers["x-device-id"] = resolvedDeviceId;
  headers["x-device-model"] = "Chrome 159";
  headers["x-os-version"] = "Windows 10";
  headers["x-platform"] = "web";
  return headers;
}

export function extractApexQuestionsUrl(response, assessmentId) {
  const id = requiredId(assessmentId, "assessment ID");
  if (String(response?.assessment?.id ?? "") !== id) {
    throw new Error(`Apex result does not match assessment ${id}`);
  }

  let url;
  try {
    url = new URL(response.questionsUrl);
  } catch {
    throw new Error(`Missing or invalid Apex questions URL for assessment ${id}`);
  }

  if (url.protocol !== "https:") {
    throw new Error(`Apex questions URL for assessment ${id} must use HTTPS; got ${url.protocol}`);
  }
  const apexDomain = "rojgarwithankit.co.in";
  const allowedAssetHosts = new Set([
    apexDomain,
    "testseries-assets-v3.classx.co.in",
  ]);
  if (
    !allowedAssetHosts.has(url.hostname) &&
    !url.hostname.endsWith(`.${apexDomain}`)
  ) {
    throw new Error(
      `Unexpected Apex questions host for assessment ${id}: ${url.hostname}; expected an RWA-owned *.${apexDomain} host or testseries-assets-v3.classx.co.in`,
    );
  }
  const validQuestionsPath =
    /^\/question-files\/[A-Za-z0-9_-]{1,128}\/[A-Za-z0-9._-]+\.json$/i.test(url.pathname) ||
    /^\/test_title_question\/rozgar_db\/[0-9]{1,128}\/[A-Za-z0-9._-]+\.json$/i.test(url.pathname) ||
    /^\/tests\/json\/[a-f0-9]{24}\/[a-f0-9]{24}\.bin$/i.test(url.pathname);
  if (!validQuestionsPath) {
    throw new Error(
      `Unexpected Apex questions path for assessment ${id}: ${url.pathname}; expected /question-files/{id}/{file}.json, /test_title_question/rozgar_db/{id}/{file}.json, or /tests/json/{24-hex-id}/{24-hex-file-id}.bin`,
    );
  }

  return url.href;
}

export function normalizeApexAssessment(assessment, testItem, testSeriesId) {
  const testId = requiredId(testItem?.id, "test ID");
  if (String(assessment?.id ?? "") !== testId) {
    throw new Error(`Apex assessment response does not match test ${testId}`);
  }
  if (!Array.isArray(assessment.sections)) {
    throw new Error(`Apex assessment ${testId} has no sections`);
  }

  const sectionMap = {};
  const sectionIdMap = {};
  for (const section of assessment.sections) {
    const sectionId = requiredId(section.id, "section ID");
    const canonicalSectionId = requiredId(section.cmsSectionId ?? sectionId, "CMS section ID");
    const title = String(section.title ?? canonicalSectionId);
    if (sectionMap[canonicalSectionId] && sectionMap[canonicalSectionId] !== title) {
      throw new Error(`Apex assessment ${testId} has conflicting CMS section ID ${canonicalSectionId}`);
    }
    sectionMap[canonicalSectionId] = title;

    for (const alias of [sectionId, canonicalSectionId]) {
      if (sectionIdMap[alias] && sectionIdMap[alias] !== canonicalSectionId) {
        throw new Error(`Apex assessment ${testId} has conflicting section ID ${alias}`);
      }
      sectionIdMap[alias] = canonicalSectionId;
    }
  }
  if (Object.keys(sectionMap).length === 0) {
    throw new Error(`Apex assessment ${testId} has no sections`);
  }

  const rawAttemptId = testItem?.myAttempt?.attemptId;
  const attemptId = rawAttemptId == null
    ? null
    : requiredId(rawAttemptId, "attempt ID");
  return {
    attemptId,
    test: {
      id: testId,
      title: String(assessment.title ?? testItem.title ?? testId),
      test_series_id: String(testSeriesId),
      free_flag: testItem.isFree ? 1 : 0,
      time: String(assessment.durationMinutes ?? testItem.durationMinutes ?? 0),
      questions: String(assessment.questionCount ?? testItem.questionCount ?? 0),
      marks: String(assessment.maxMarks ?? testItem.maxMarks ?? 0),
      is_completed: false,
      is_test_attempted: false,
    },
    sectionMap,
    sectionIdMap,
  };
}

export function normalizeApexQuestions(response, testId, testSeriesId, sectionMap, sectionIdMap = {}) {
  if (!Array.isArray(response) || response.length === 0) {
    throw new Error(`Apex returned no questions for test ${testId}`);
  }

  return response.map(question => {
    const id = requiredId(question?.id, "question ID");
    const sourceSectionId = requiredId(question?.section_id, "question section ID");
    const sectionId = sectionIdMap[sourceSectionId] ?? sourceSectionId;
    if (!sectionMap[sectionId]) {
      throw new Error(`Apex question ${id} references unknown section ${sourceSectionId}`);
    }

    const optionCount = Math.max(
      0,
      ...Object.keys(question)
        .map(key => /^option_(\d+)$/.exec(key))
        .filter(match => match && String(question[match[0]] ?? "").trim())
        .map(match => Number(match[1])),
    );
    if (optionCount > 26) {
      throw new Error(`Apex question ${id} has ${optionCount} options; the viewer supports up to 26`);
    }
    const options = Array.from({ length: optionCount }, (_, index) =>
      String(question[`option_${index + 1}`] ?? ""),
    );
    while (options.length && !options[options.length - 1].trim()) options.pop();
    if (options.length < 2 || options.some(option => !option.trim())) {
      throw new Error(`Apex question ${id} requires at least two contiguous options`);
    }
    const rawAnswer = String(question.answer ?? "");
    const answerIndex = Number(rawAnswer);
    if (!/^\d+$/.test(rawAnswer) || answerIndex < 1 || answerIndex > options.length) {
      throw new Error(`Invalid Apex answer for question ${id}`);
    }
    const answer = String(answerIndex);

    return {
      id,
      test_series_id: String(testSeriesId),
      test_id: String(testId),
      question: String(question.question ?? ""),
      options,
      ...Object.fromEntries(
        Array.from({ length: Math.max(options.length, 4) }, (_, index) => [
          `option_${index + 1}`,
          options[index] ?? "",
        ]),
      ),
      answer,
      solution_text: String(question.solution_text ?? ""),
      section_id: sectionId,
      positive_marks: String(question.positive_marks ?? "0"),
      negative_marks: String(question.negative_marks ?? "0"),
    };
  });
}

export function aggregateApexQuestionsBySection(questions) {
  const sectionQuestions = new Map();
  for (const question of questions) {
    const sectionId = requiredId(question?.section_id, "question section ID");
    const questionId = requiredId(question?.id, "question ID");
    const testId = requiredId(question?.test_id, "test ID");
    if (!sectionQuestions.has(sectionId)) {
      sectionQuestions.set(sectionId, new Map());
    }

    const section = sectionQuestions.get(sectionId);
    const baseId = `${testId}:${questionId}`;
    let aggregateId = baseId;
    let duplicateIndex = 1;
    while (section.has(aggregateId)) {
      duplicateIndex += 1;
      aggregateId = `${baseId}:${duplicateIndex}`;
    }
    section.set(aggregateId, {
      ...question,
      id: aggregateId,
      source_question_id: questionId,
    });
  }
  return sectionQuestions;
}
