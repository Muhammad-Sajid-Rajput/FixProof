import assert from "node:assert/strict";
import { test } from "node:test";
import { compareMemory, computeMetrics } from "../src/metrics.ts";
import type { CaseOutcome } from "../src/types.ts";

function outcome(partial: Partial<CaseOutcome>): CaseOutcome {
  return {
    caseId: "x",
    expectedCategory: "type-error",
    predictedCategory: "type-error",
    categoryCorrect: true,
    confidence: 0.9,
    evidenceLines: 1,
    ...partial,
  };
}

test("rates with no denominator are null, never zero", () => {
  const metrics = computeMetrics([outcome({})]);
  assert.equal(metrics.rootCauseAccuracy, 1);
  assert.equal(metrics.verifiedFixRate, null);
  assert.equal(metrics.falseFixRate, null);
  assert.equal(metrics.meanCostUsd, null);
  assert.equal(metrics.meanConfidenceWhenWrong, null);
});

test("verified, false-fix, and regression rates", () => {
  const proven = { reproducedBefore: true, targetedPassAfter: true, regressionPassAfter: true };
  const metrics = computeMetrics([
    outcome({ fix: proven, costUsd: 0.02 }),
    outcome({ fix: { ...proven, humanRejected: true }, costUsd: 0.04 }),
    outcome({
      categoryCorrect: false,
      confidence: 0.8,
      fix: { reproducedBefore: true, targetedPassAfter: true, regressionPassAfter: false },
    }),
    outcome({ categoryCorrect: false, confidence: 0.4 }),
  ]);
  assert.equal(metrics.rootCauseAccuracy, 0.5);
  assert.equal(metrics.verifiedFixRate, 1 / 3);
  assert.equal(metrics.falseFixRate, 0.5);
  assert.equal(metrics.regressionRate, 1 / 3);
  assert.equal(metrics.meanCostUsd, 0.03);
  assert.ok(Math.abs((metrics.meanConfidenceWhenWrong ?? 0) - 0.6) < 1e-9);
});

test("memory comparison reports the delta, positive or negative", () => {
  const withMemory = [outcome({}), outcome({})];
  const withoutMemory = [outcome({}), outcome({ categoryCorrect: false })];
  const comparison = compareMemory(withMemory, withoutMemory);
  assert.equal(comparison.accuracyDelta, 0.5);
  assert.equal(comparison.verifiedFixDelta, null);
});

test("zero outcomes is an error, not a perfect score", () => {
  assert.throws(() => computeMetrics([]));
});

test("preference rejection is not a false fix, and rates stay separate", () => {
  const proven = { reproducedBefore: true, targetedPassAfter: true, regressionPassAfter: true };
  const metrics = computeMetrics([
    outcome({ fix: { ...proven, humanRejected: true, humanRejectionKind: "preference" as const, merged: false } }),
    outcome({ fix: { ...proven, merged: true, postMergeRegression: true } }),
    outcome({ fix: { reproducedBefore: true, targetedPassAfter: false, regressionPassAfter: false } }),
  ]);
  assert.equal(metrics.falseFixRate, 0);
  assert.equal(metrics.humanRejectionRate, 1 / 3);
  assert.equal(metrics.proofFailureRate, 1 / 3);
  assert.equal(metrics.postMergeRegressionRate, 1);
});
