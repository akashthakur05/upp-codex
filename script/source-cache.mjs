import fs from "node:fs";
import path from "node:path";

const readJson = async filePath => JSON.parse(await fs.promises.readFile(filePath, "utf8"));

export async function sourceCacheIsCurrent(source, paths) {
  if (source.version === undefined || source.version === null) return false;

  const cachePath = path.join(paths.dataDir, source.folder_name, ".source-cache");
  const requiredPaths = [
    cachePath,
    paths.dataJsonPath,
    paths.publicDataJsonPath,
    paths.sectionCountsPath,
  ];
  if (requiredPaths.some(filePath => !fs.existsSync(filePath))) return false;

  const cache = await readJson(cachePath);
  if (String(cache.version) !== String(source.version)) return false;

  const [data, publicData, counts] = await Promise.all([
    readJson(paths.dataJsonPath),
    readJson(paths.publicDataJsonPath),
    readJson(paths.sectionCountsPath),
  ]);
  const institute = data.find(item => item.folder_name === source.folder_name);
  const publicInstitute = publicData.find(item => item.folder_name === source.folder_name);
  if (
    !institute ||
    !publicInstitute ||
    !Array.isArray(institute.tests) ||
    institute.tests.length === 0 ||
    !Array.isArray(publicInstitute.tests) ||
    publicInstitute.tests.length !== institute.tests.length ||
    publicInstitute.tests.some((test, index) => test.id !== institute.tests[index].id)
  ) {
    return false;
  }

  const base = path.join(paths.dataDir, source.folder_name);
  if (institute.tests.some(test =>
    !fs.existsSync(path.join(base, `${test.id}.json`))
  )) {
    return false;
  }

  const sectionDir = path.join(base, "Section");
  if (Object.keys(institute.sectionMap || {}).some(sectionId =>
    !fs.existsSync(path.join(sectionDir, `${sectionId}.json`))
  )) {
    return false;
  }

  const sectionCounts = counts[String(institute.id)];
  return Boolean(sectionCounts) &&
    Object.keys(institute.sectionMap || {}).every(sectionId =>
      Number.isInteger(sectionCounts[sectionId])
    );
}

export async function writeSourceCache(source, dataDir) {
  const sourceDir = path.join(dataDir, source.folder_name);
  await fs.promises.mkdir(sourceDir, { recursive: true });
  await fs.promises.writeFile(
    path.join(sourceDir, ".source-cache"),
    JSON.stringify({ version: String(source.version) }, null, 2),
  );
}
