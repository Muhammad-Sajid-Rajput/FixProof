import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { baselineDiagnoser } from "../src/classifier.ts";
import { DatasetError, validateDataset } from "../src/dataset.ts";
import { runEvaluation } from "../src/runner.ts";

const here = dirname(fileURLToPath(import.meta.url));
const raw: unknown = JSON.parse(
  readFileSync(join(here, "..", "eval", "cases.json"), "utf8"),
);

test("the shipped dataset is valid and covers the main categories", () => {
  const cases = validateDataset(raw);
  assert.ok(cases.length >= 30);
  const categories = new Set(cases.map((c) => c.groundTruth.category));
  for (const required of ["type-error", "missing-dependency", "test-assertion", "environment"]) {
    assert.ok(categories.has(required as never), `missing category ${required}`);
  }
});

test("duplicate ids are rejected", () => {
  const cases = validateDataset(raw);
  assert.throws(() => validateDataset([cases[0], cases[0]]), DatasetError);
});

test("unknown categories and empty targeted tests are rejected", () => {
  const cases = validateDataset(raw);
  const badCategory = structuredClone(cases[0]) as unknown as Record<string, any>;
  badCategory.groundTruth.category = "vibes";
  assert.throws(() => validateDataset([badCategory]), DatasetError);

  const noTests = structuredClone(cases[0]) as unknown as Record<string, any>;
  noTests.verification.targetedTests = [];
  assert.throws(() => validateDataset([noTests]), DatasetError);
});

test("baseline evaluation runs end to end over the dataset", async () => {
  const cases = validateDataset(raw);
  const report = await runEvaluation(cases, baselineDiagnoser, "test baseline");
  assert.equal(report.metrics.totalCases, cases.length);
  assert.ok(report.metrics.rootCauseAccuracy > 0.75);
  assert.ok(report.metrics.rootCauseAccuracy < 1, "dataset keeps honest misses");
  for (const outcome of report.outcomes) {
    assert.match(outcome.fingerprint, /^[0-9a-f]{16}$/);
  }
});
