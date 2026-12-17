import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import nextEnv from "@next/env";
import {
  extractSeries,
  getHRRankApiBase,
  getHRRankCredentials,
  normalizeQuestionResponse,
} from "./hrrank-adapter.mjs";
import {
  aggregateApexQuestionsBySection,
  extractApexQuestionsUrl,
  extractApexTests,
  getApexApiHeaders,
  normalizeApexAssessment,
  normalizeApexQuestions,
} from "./apex-v2-adapter.mjs";
import { sourceCacheIsCurrent, writeSourceCache } from "./source-cache.mjs";

/* ======================================================
   PATHS
====================================================== */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOT = path.join(__dirname, "..");
const CONFIG_DIR = path.join(ROOT, "config");
const DATA_DIR = path.join(ROOT, "data");
const LIB_DIR = path.join(ROOT, "lib");
const PUBLIC_DATA_JSON_PATH = path.join(ROOT, "public", "data.json");

const SOURCES_PATH = path.join(CONFIG_DIR, "sources.json");
const MOCK_TS_PATH = path.join(LIB_DIR, "mock-data.ts");
console.log(MOCK_TS_PATH)


const sortById = (arr = []) =>
  [...arr].sort((a, b) => {
    const ai = Number(a.id);
    const bi = Number(b.id);

    // numeric ids → descending
    if (!Number.isNaN(ai) && !Number.isNaN(bi)) {
      return bi - ai;
    }

    // fallback to string compare → descending
    return String(b.id).localeCompare(String(a.id));
  });

/* ======================================================
   LOGGING
====================================================== */

const log = (t, m) => console.log(`[${t}] ${m}`);

/* ======================================================
   HELPERS
====================================================== */

const fetchJSON = async (url, headers = {}) => {
  const r = await fetch(url, { headers });
  if (!r.ok) throw new Error(`HTTP ${r.status} → ${url}`);
  return r.json();
};

const read = f => fs.promises.readFile(f, "utf8");
const write = (f, c) => fs.promises.writeFile(f, c);

const mergeTests = (existing = [], incoming = []) => {
  const map = new Map(existing.map(t => [String(t.id), t]));
  for (const t of incoming) {
    map.set(String(t.id), {
      ...map.get(String(t.id)),
      ...t,
      is_completed: false,
      is_test_attempted: false
    });
  }
  return [...map.values()];
};

/* ======================================================
   TS PARSING
====================================================== */

function extractInstitutes(ts) {
  const m = ts.match(
    /export const coachingInstitutes\s*:[^=]+=\s*(\[[\s\S]*?\]);/
  );

  if (!m) {
    throw new Error("coachingInstitutes not found — regex mismatch");
  }

  return {
    full: m[0],
    arr: m[1]
  };
}


const parseArray = txt => eval(txt);
const stringify = obj => JSON.stringify(obj, null, 2);

/* ======================================================
   UPDATE mock-data.ts
====================================================== */

async function updateMockTs(source, tests) {
  const ts = await read(MOCK_TS_PATH);
  const { full, arr } = extractInstitutes(ts);
  const institutes = parseArray(arr);

  const inst = institutes.find(i => i.folder_name === source.folder_name);
  if (!inst) return log("WARN", `Institute missing: ${source.folder_name}`);

  inst.tests = mergeTests(inst.tests, tests);

  const updated =
    `export const coachingInstitutes: CoachingInstitute[] = ${stringify(institutes)};`;

  await write(MOCK_TS_PATH, ts.replace(full, updated));
  log("WRITE", `mock-data.ts updated → ${source.folder_name}`);
}

/* ======================================================
   PROCESS SOURCE
====================================================== */

async function processHRRankSource(source) {
  const { token, userId } = getHRRankCredentials(source);
  const apiBase = getHRRankApiBase(source);
  const pageSize = 10;
  const allSeries = [];
  let start = 0;

  while (true) {
    const response = await fetch(`${apiBase}/api/series/package/test-series`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        packageId: source.packageId,
        start,
        limit: pageSize,
        customTag: "all",
        userId,
        status: "all",
        q: "",
        withCounts: true,
        stage: source.stage,
        kind: source.kind,
      }),
      signal: AbortSignal.timeout(30000),
    });

    if (!response.ok) {
      throw new Error(`HRRank series request failed with HTTP ${response.status}`);
    }

    const batch = extractSeries(await response.json());
    allSeries.push(...batch);
    if (batch.length < pageSize) break;
    start += batch.length;
  }

  if (allSeries.length === 0) {
    throw new Error(`HRRank returned no series for package ${source.packageId}`);
  }

  const base = path.join(DATA_DIR, source.folder_name);
  const sectionDir = path.join(base, "Section");
  await fs.promises.mkdir(sectionDir, { recursive: true });

  const tests = [];
  const sectionQuestions = new Map();
  const sectionMap = {};

  for (const series of allSeries) {
    const seriesId = String(series._id ?? "");
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(seriesId)) {
      throw new Error("HRRank returned an invalid series ID");
    }

    const response = await fetch(`${apiBase}/api/series/solution-questions/${encodeURIComponent(seriesId)}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) {
      throw new Error(`HRRank solution questions request failed for series ${seriesId} with HTTP ${response.status}`);
    }

    const { questions, sectionMap: discoveredSections } = normalizeQuestionResponse(
      await response.json(),
      seriesId,
      source.packageId,
    );
    const testFile = path.join(base, `${seriesId}.json`);
    await write(testFile, stringify(questions));
    log("FETCH", `HRRank series ${seriesId} (${questions.length} questions)`);

    Object.assign(sectionMap, discoveredSections);
    for (const question of questions) {
      const sectionId = question.section_id;
      if (!sectionQuestions.has(sectionId)) sectionQuestions.set(sectionId, new Map());
      sectionQuestions.get(sectionId).set(question.id, question);
    }

    tests.push({
      id: seriesId,
      title: String(series.series_name ?? seriesId),
      test_series_id: String(source.packageId),
      free_flag: series.isFree ? 1 : 0,
      time: String(series.series_time ?? 0),
      questions: String(series.totalquestion ?? series.totalQuestion ?? questions.length),
      marks: String(series.marks ?? 0),
      is_completed: false,
      is_test_attempted: false,
    });
  }

  source.sectionMap = sectionMap;
  await updateDataJson(source, tests);

  for (const [sectionId, questions] of sectionQuestions) {
    const sectionPath = path.join(sectionDir, `${sectionId}.json`);
    await write(sectionPath, stringify([...questions.values()]));
    log("WRITE", `HRRank section ${sectionId}`);
  }

  await updateSectionQuestionCounts(source);
  await writeSourceCache(source, DATA_DIR);
  log("DONE", source.name);
}

async function processApexV2Source(source) {
  const testSeriesId = String(source.testSeriesId ?? "");
  const apiBase = new URL(source.apiBase);
  const limit = Number(source.limit ?? 50);
  const apiHeaders = getApexApiHeaders(
    process.env.RWA_API_TOKEN,
    process.env.RWA_DEVICE_ID,
    source.headers,
  );
  if (
    apiBase.protocol !== "https:" ||
    apiBase.hostname !== "api-prod.rojgarwithankit.co.in" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(testSeriesId) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  ) {
    throw new Error(`Invalid Apex v${source.version} source configuration: ${source.name}`);
  }

  const testsUrl = new URL(
    `/api/v1/app/test-series/${encodeURIComponent(testSeriesId)}/tests`,
    apiBase,
  );
  testsUrl.searchParams.set("limit", String(limit));
  const items = extractApexTests(await fetchJSON(testsUrl.href, apiHeaders));
  if (items.length === 0) {
    throw new Error(`Apex returned no tests for series ${testSeriesId}`);
  }

  const base = path.join(DATA_DIR, source.folder_name);
  const sectionDir = path.join(base, "Section");
  await fs.promises.mkdir(sectionDir, { recursive: true });

  const existingData = fs.existsSync(DATA_JSON_PATH)
    ? JSON.parse(await read(DATA_JSON_PATH))
    : [];
  const existingInstitute = existingData.find(
    institute => institute.folder_name === source.folder_name,
  );
  const previousSectionMap = existingInstitute?.sectionMap || {};
  const previousTests = Array.isArray(existingInstitute?.tests)
    ? existingInstitute.tests
    : [];
  const tests = [];
  const sectionMap = {};
  const previousSectionIdMap = {};
  const canonicalSectionIdsByTitle = new Map();
  const normalizeSectionTitle = title =>
    String(title ?? "").trim().replace(/\s+/g, " ").toLocaleLowerCase();
  const previousSections = Object.entries(previousSectionMap).sort(([left], [right]) => {
    const leftNumber = Number(left);
    const rightNumber = Number(right);
    if (Number.isFinite(leftNumber) && Number.isFinite(rightNumber)) {
      return leftNumber - rightNumber;
    }
    return left.localeCompare(right);
  });
  for (const [sectionId, title] of previousSections) {
    const titleKey = normalizeSectionTitle(title);
    if (!titleKey) continue;
    const canonicalId = canonicalSectionIdsByTitle.get(titleKey) || sectionId;
    canonicalSectionIdsByTitle.set(titleKey, canonicalId);
    sectionMap[canonicalId] = String(title);
    previousSectionIdMap[sectionId] = canonicalId;
  }
  const addAssessmentSections = normalized => {
    const assessmentSectionIdMap = {};
    for (const [sectionId, title] of Object.entries(normalized.sectionMap)) {
      const titleKey = normalizeSectionTitle(title);
      const canonicalId = canonicalSectionIdsByTitle.get(titleKey) || sectionId;
      canonicalSectionIdsByTitle.set(titleKey, canonicalId);
      sectionMap[canonicalId] = sectionMap[canonicalId] || String(title);
      for (const [alias, mappedSectionId] of Object.entries(normalized.sectionIdMap)) {
        if (mappedSectionId === sectionId) {
          assessmentSectionIdMap[alias] = canonicalId;
        }
      }
      assessmentSectionIdMap[sectionId] = canonicalId;
    }
    return assessmentSectionIdMap;
  };
  const questionsForAggregation = [];
  const processedTestIds = new Set();

  for (const item of items) {
    const testId = String(item.id ?? "");
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(testId)) {
      throw new Error("Apex returned an invalid test ID");
    }

    const testPath = path.join(base, `${testId}.json`);
    const hasAvailableResult = Boolean(
      item.myAttempt?.attemptId && item.myAttempt?.resultAvailable,
    );
    if (!hasAvailableResult && !fs.existsSync(testPath)) {
      log("WARN", `Skipping Apex test ${testId}: no result or cached question file`);
      continue;
    }

    const assessment = await fetchJSON(
      `${apiBase.origin}/api/v1/app/assessments/${encodeURIComponent(testId)}`,
      apiHeaders,
    );
    const normalized = normalizeApexAssessment(assessment, item, testSeriesId);
    const assessmentSectionIdMap = addAssessmentSections(normalized);
    let rawQuestions;
    if (hasAvailableResult && normalized.attemptId) {
      const result = await fetchJSON(
        `${apiBase.origin}/api/v1/app/attempts/${encodeURIComponent(normalized.attemptId)}/result`,
        apiHeaders,
      );
      const questionsUrl = extractApexQuestionsUrl(result, testId);
      rawQuestions = await fetchJSON(questionsUrl);
    } else {
      rawQuestions = JSON.parse(await read(testPath));
      log("CACHE", `Reusing Apex test ${testId}: no available attempt result`);
    }
    const questions = normalizeApexQuestions(
      rawQuestions,
      testId,
      testSeriesId,
      sectionMap,
      assessmentSectionIdMap,
    );

    await write(testPath, stringify(questions));
    if (hasAvailableResult && normalized.attemptId) {
      log("FETCH", `Apex test ${testId} (${questions.length} questions)`);
    } else {
      log("WRITE", `Normalized cached Apex test ${testId} (${questions.length} questions)`);
    }

    questionsForAggregation.push(...questions);
    tests.push(normalized.test);
    processedTestIds.add(testId);
  }

  for (const test of previousTests) {
    const testId = String(test.id ?? "");
    const testPath = path.join(base, `${testId}.json`);
    if (
      !/^[A-Za-z0-9_-]{1,128}$/.test(testId) ||
      processedTestIds.has(testId) ||
      !fs.existsSync(testPath)
    ) {
      continue;
    }

    const cachedQuestions = JSON.parse(await read(testPath));
    const questions = normalizeApexQuestions(
      cachedQuestions,
      testId,
      testSeriesId,
      sectionMap,
      previousSectionIdMap,
    );
    await write(testPath, stringify(questions));
    questionsForAggregation.push(...questions);
    tests.push(test);
    processedTestIds.add(testId);
    log("CACHE", `Reusing indexed Apex test ${testId} (${questions.length} questions)`);
  }

  if (tests.length === 0) {
    throw new Error(`Apex series ${testSeriesId} has no tests with available question files`);
  }

  source.sectionMap = sectionMap;
  await updateDataJson(source, tests);

  const sectionQuestions = aggregateApexQuestionsBySection(questionsForAggregation);
  for (const [sectionId, questions] of sectionQuestions) {
    await write(
      path.join(sectionDir, `${sectionId}.json`),
      stringify([...questions.values()]),
    );
    log("WRITE", `Apex section ${sectionId}`);
  }

  const currentSectionFiles = new Set(
    [...sectionQuestions.keys()].map(sectionId => `${sectionId}.json`),
  );
  for (const entry of await fs.promises.readdir(sectionDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".json") && !currentSectionFiles.has(entry.name)) {
      await fs.promises.unlink(path.join(sectionDir, entry.name));
      log("CLEAN", `Stale Apex section ${entry.name.slice(0, -5)}`);
    }
  }

  await updateSectionQuestionCounts(source);
  await writeSourceCache(source, DATA_DIR);
  log("DONE", source.name);
}

async function processSource(source) {
  log("INFO", `Fetching tests → ${source.name}`);

  if (await sourceCacheIsCurrent(source, {
    dataDir: DATA_DIR,
    dataJsonPath: DATA_JSON_PATH,
    publicDataJsonPath: PUBLIC_DATA_JSON_PATH,
    sectionCountsPath: SECTION_QUESTION_COUNTS_PATH,
  })) {
    log("CACHE", `${source.name} version ${source.version} is already imported`);
    return;
  }

  if (source.type === "hrrank") {
    await processHRRankSource(source);
    return;
  }

  if (source.adapter === "apex-v2") {
    await processApexV2Source(source);
    return;
  }

  if (source.type === "minimock") {
    const subjectsRes = await fetchJSON(source.url, source.headers);
    if (!subjectsRes.data || !subjectsRes.data.length) {
      return log("WARN", `No subjects → ${source.name}`);
    }

    const testSeriesId = new URL(source.url).searchParams.get("testseries_id");
    let allTests = [];
    let subjectSources = [];

    const base = path.join(DATA_DIR, source.folder_name);
    const sectionDir = path.join(base, "Section");
    await fs.promises.mkdir(sectionDir, { recursive: true });

    const sections = {};

    for (const subject of subjectsRes.data) {
      if (!subject.subjectid || subject.subjectid === "-1") continue;

      log("INFO", `Fetching Minimock subject → ${subject.subject_name}`);
      const baseUrl = new URL(source.url).origin;
      const subjectUrl = `${baseUrl}/get/test_titlev2?testseriesid=${testSeriesId}&subject_id=${subject.subjectid}&userid=1010983&search=&start=-1`;

      const testData = await fetchJSON(subjectUrl, source.headers).catch(e => {
        log("WARN", `Failed to fetch subject ${subject.subject_name}: ` + e.message);
        return { test_titles: [] };
      });

      if (!testData.test_titles) continue;

      const subjectNameDecoded = subject.subject_name.trim();

      subjectSources.push({
        subject: subjectNameDecoded,
        test_series_id: String(testSeriesId),
        subject_id: String(subject.subjectid),
        logo: subject.subject_logo || "",
        count: testData.test_titles.length
      });

      for (const t of testData.test_titles) {
        if (!t.id || !t.test_questions_url) continue;

        t.subject = subjectNameDecoded;
        allTests.push(t);

        const testFile = path.join(base, `${t.id}.json`);

        if (!fs.existsSync(testFile)) {
          const questions = await fetchJSON(t.test_questions_url, source.headers).catch(e => {
            log("WARN", `Failed to fetch test ${t.id}: ` + e.message);
            return [];
          });
          await write(testFile, stringify(questions));
          log("FETCH", `Test ${t.id} (${subjectNameDecoded})`);

          // Aggregate questions by section_id for mini-mock
          for (const q of questions) {
            const sid = String(q.section_id ?? 0);
            sections[sid] ??= new Map();
            sections[sid].set(q.id, q);
          }
        } else {
          // If test file exists, still need to aggregate sections
          const questions = JSON.parse(await read(testFile));
          for (const q of questions) {
            const sid = String(q.section_id ?? 0);
            sections[sid] ??= new Map();
            sections[sid].set(q.id, q);
          }
        }
      }
    }

    // Write section files for mini-mock
    for (const [sid, map] of Object.entries(sections)) {
      const f = path.join(sectionDir, `${sid}.json`);
      const old = fs.existsSync(f) ? JSON.parse(await read(f)) : [];
      const merged = new Map(old.map(q => [q.id, q]));
      for (const [id, q] of map) merged.set(id, q);
      await write(f, stringify([...merged.values()]));
      log("WRITE", `Section ${sid} (MiniMock)`);
    }

    source.subjectSources = subjectSources;
    await updateDataJson(source, allTests);
    await updateSectionQuestionCounts(source);
    await writeSourceCache(source, DATA_DIR);
    log("DONE", source.name);
    return;
  }

  const data = await fetchJSON(source.url, source.headers);


  if (!Array.isArray(data.test_titles) || !data.test_titles.length) {
    return log("WARN", `No tests → ${source.name}`);
  }

  // await updateMockTs(source, data.test_titles);
  await updateDataJson(source, data.test_titles);


  const base = path.join(DATA_DIR, source.folder_name);
  const sectionDir = path.join(base, "Section");
  await fs.promises.mkdir(sectionDir, { recursive: true });

  const sections = {};

  for (const t of data.test_titles) {
    if (!t.id || !t.test_questions_url) continue;

    const testFile = path.join(base, `${t.id}.json`);
    const questions = fs.existsSync(testFile)
      ? JSON.parse(await read(testFile))
      : await fetchJSON(t.test_questions_url, source.headers);

    if (!fs.existsSync(testFile)) {
      await write(testFile, stringify(questions));
      log("FETCH", `Test ${t.id}`);
    }

    for (const q of questions) {
      const sid = String(q.section_id ?? 0);
      sections[sid] ??= new Map();
      sections[sid].set(q.id, q);
    }
  }

  for (const [sid, map] of Object.entries(sections)) {
    const f = path.join(sectionDir, `${sid}.json`);
    const old = fs.existsSync(f) ? JSON.parse(await read(f)) : [];
    const merged = new Map(old.map(q => [q.id, q]));
    for (const [id, q] of map) merged.set(id, q);
    await write(f, stringify([...merged.values()]));
    log("WRITE", `Section ${sid}`);
  }

  await updateSectionQuestionCounts(source);
  await writeSourceCache(source, DATA_DIR);
  log("DONE", source.name);
}


const DATA_JSON_PATH = path.join(LIB_DIR, "data.json");
const SECTION_QUESTION_COUNTS_PATH = path.join(LIB_DIR, "section-question-counts.json");

async function updateSectionQuestionCounts(source) {
  const data = JSON.parse(await read(DATA_JSON_PATH));
  const institute = data.find(i => i.folder_name === source.folder_name);

  if (!institute) {
    throw new Error(`Institute missing while counting questions: ${source.folder_name}`);
  }

  const counts = fs.existsSync(SECTION_QUESTION_COUNTS_PATH)
    ? JSON.parse(await read(SECTION_QUESTION_COUNTS_PATH))
    : {};
  const sectionCounts = {};
  const sectionDir = path.join(DATA_DIR, source.folder_name, "Section");

  for (const sectionId of Object.keys(institute.sectionMap || {})) {
    const sectionPath = path.join(sectionDir, `${sectionId}.json`);
    sectionCounts[sectionId] = fs.existsSync(sectionPath)
      ? JSON.parse(await read(sectionPath)).length
      : 0;
  }

  counts[String(institute.id)] = sectionCounts;
  await write(SECTION_QUESTION_COUNTS_PATH, stringify(counts));
  log("WRITE", `Section question counts updated → ${source.folder_name}`);
}

async function updateDataJson(source, tests) {
  const data = fs.existsSync(DATA_JSON_PATH)
    ? JSON.parse(await read(DATA_JSON_PATH))
    : [];

  let institute = data.find(
    i => i.folder_name === source.folder_name
  );

  if (!institute) {
    institute = {
      id: String(data.length + 1),
      name: source.name,
      logo: source.logo || "",
      test_series_id: String(source.packageId ?? source.test_series_id ?? ""),
      repository_url: "",
      folder_name: source.folder_name,
      sectionMap: source.sectionMap || {},
      tests: []
    };
    data.push(institute);
  }

  // Update sectionMap for existing institutes if provided in source
  if (source.sectionMap) {
    institute.sectionMap = source.sectionMap;
  }

  if (source.type === "minimock") {
    institute.type = "minimock";
    institute.subjectSources = source.subjectSources || [];
  }
  if (source.type === "hrrank") institute.type = "hrrank";

  if (source.testSeriesId !== undefined || source.packageId !== undefined) {
    institute.test_series_id = String(source.testSeriesId ?? source.packageId);
  }
  if (source.platform) institute.platform = source.platform;
  if (source.provider) institute.provider = source.provider;
  institute.tests = sortById(source.type === "hrrank" || source.adapter === "apex-v2"
    ? tests
    : mergeTests(institute.tests, tests));
  // Not Removing due to backward compatibility with coaching-list.tsx which is using test length to show number of tests available for each institute
  await write(DATA_JSON_PATH, stringify(data));
  await write(PUBLIC_DATA_JSON_PATH, stringify(data));
  log("WRITE", `data.json updated → ${source.folder_name}`);
}


/* ======================================================
   RUN
====================================================== */

async function run() {
  nextEnv.loadEnvConfig(ROOT);
  const sources = JSON.parse(await read(SOURCES_PATH));
  for (const s of sources) if (s.enabled) await processSource(s);
  log("DONE", "All sources processed");
}



run().catch(e => {
  log("ERROR", e.stack || e.message);
  process.exit(1);
});
