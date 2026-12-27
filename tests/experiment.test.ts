import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validateDataset } from "../src/dataset.ts";
import { runMemoryExperiment } from "../src/memory/experiment.ts";

const here = dirname(fileURLToPath(import.meta.url));
const cases = validateDataset(
  JSON.parse(readFileSync(join(here, "..", "eval", "cases.json"), "utf8")),
);

test("memory experiment runs leave-one-out over the full dataset", async () => {
  const result = await runMemoryExperiment(cases);
  assert.equal(result.baselineOutcomes.length, cases.length);
  assert.equal(result.memoryOutcomes.length, cases.length);
  assert.equal(
    result.comparison.withoutMemory.rootCauseAccuracy,
    result.baselineOutcomes.filter((o) => o.categoryCorrect).length / cases.length,
  );
});

test("no case retrieves itself: exact fingerprint never fires in the experiment", async () => {
  const result = await runMemoryExperiment(cases.slice(0, 6));
  for (const outcome of result.memoryOutcomes) {
    assert.ok(outcome.confidence <= 0.9, "exact-match confidence would mean self-retrieval");
  }
});
