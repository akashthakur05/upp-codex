import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { sourceCacheIsCurrent, writeSourceCache } from "./source-cache.mjs";

async function createCacheFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "source-cache-test-"));
  const paths = {
    dataDir: path.join(root, "data"),
    dataJsonPath: path.join(root, "lib", "data.json"),
    publicDataJsonPath: path.join(root, "public", "data.json"),
    sectionCountsPath: path.join(root, "lib", "section-question-counts.json"),
  };
  const source = { folder_name: "provider", version: 2 };
  const sourceDir = path.join(paths.dataDir, source.folder_name);
  await fs.mkdir(path.join(sourceDir, "Section"), { recursive: true });
  await fs.mkdir(path.dirname(paths.dataJsonPath), { recursive: true });
  await fs.mkdir(path.dirname(paths.publicDataJsonPath), { recursive: true });
  await fs.writeFile(path.join(sourceDir, "test-1.json"), "[]");
  await fs.writeFile(path.join(sourceDir, "Section", "section-1.json"), "[]");
  const institutes = [{
    id: "1",
    folder_name: source.folder_name,
    tests: [{ id: "test-1" }],
    sectionMap: { "section-1": "Section One" },
  }];
  await fs.writeFile(paths.dataJsonPath, JSON.stringify(institutes));
  await fs.writeFile(paths.publicDataJsonPath, JSON.stringify(institutes));
  await fs.writeFile(paths.sectionCountsPath, JSON.stringify({ "1": { "section-1": 1 } }));
  await writeSourceCache(source, paths.dataDir);
  return { root, paths, source };
}

test("reuses complete cached data for the same source version", async () => {
  const fixture = await createCacheFixture();
  try {
    assert.equal(await sourceCacheIsCurrent(fixture.source, fixture.paths), true);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

test("invalidates cache when source version changes or files are missing", async () => {
  const fixture = await createCacheFixture();
  try {
    assert.equal(
      await sourceCacheIsCurrent({ ...fixture.source, version: 3 }, fixture.paths),
      false,
    );
    await fs.rm(
      path.join(fixture.paths.dataDir, fixture.source.folder_name, "test-1.json"),
    );
    assert.equal(await sourceCacheIsCurrent(fixture.source, fixture.paths), false);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});
