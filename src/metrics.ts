import { judgeFix } from "./proof.ts";
import type { CaseOutcome, EvalMetrics } from "./types.ts";

/**
 * Evaluation metrics. Every rate that has no denominator is null, never
 * zero: "no fix attempts yet" and "every fix failed" are different facts
 * and must not publish as the same number.
 */

function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function rate(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

export function computeMetrics(outcomes: CaseOutcome[]): EvalMetrics {
  if (outcomes.length === 0) {
    throw new Error("cannot compute metrics over zero outcomes");
  }
  const correct = outcomes.filter((outcome) => outcome.categoryCorrect);
  const wrong = outcomes.filter((outcome) => !outcome.categoryCorrect);
  const attempts = outcomes.filter((outcome) => outcome.fix !== undefined);
  const proven = attempts.filter(
    (outcome) => judgeFix(outcome.fix!).verdict === "proven",
  );
  // A false fix passed the proof gate and a human judged it incorrect.
  // A preference rejection of a working patch is tracked separately and
  // never counted here.
  const falseFixes = attempts.filter(
    (outcome) =>
      outcome.fix!.reproducedBefore &&
      outcome.fix!.targetedPassAfter &&
      outcome.fix!.regressionPassAfter &&
      outcome.fix!.humanRejected &&
      outcome.fix!.humanRejectionKind !== "preference",
  );
  const humanRejections = attempts.filter((outcome) => outcome.fix!.humanRejected);
  const proofFailures = attempts.filter(
    (outcome) => judgeFix(outcome.fix!).verdict !== "proven",
  );
  const merged = attempts.filter((outcome) => outcome.fix!.merged);
  const postMergeRegressions = merged.filter(
    (outcome) => outcome.fix!.postMergeRegression,
  );
  const regressions = attempts.filter(
    (outcome) => !outcome.fix!.regressionPassAfter,
  );
  const costs = outcomes
    .map((outcome) => outcome.costUsd)
    .filter((cost): cost is number => cost !== undefined);

  return {
    totalCases: outcomes.length,
    rootCauseAccuracy: correct.length / outcomes.length,
    verifiedFixRate: rate(proven.length, attempts.length),
    falseFixRate: rate(falseFixes.length, proven.length + falseFixes.length),
    humanRejectionRate: rate(humanRejections.length, attempts.length),
    proofFailureRate: rate(proofFailures.length, attempts.length),
    postMergeRegressionRate: rate(postMergeRegressions.length, merged.length),
    regressionRate: rate(regressions.length, attempts.length),
    meanCostUsd: mean(costs),
    meanConfidence: mean(outcomes.map((outcome) => outcome.confidence)) ?? 0,
    meanConfidenceWhenWrong: mean(wrong.map((outcome) => outcome.confidence)),
  };
}

export interface MemoryComparison {
  withMemory: EvalMetrics;
  withoutMemory: EvalMetrics;
  /** Accuracy gain from incident memory. Negative means memory hurts. */
  accuracyDelta: number;
  verifiedFixDelta: number | null;
}

/**
 * The memory on/off experiment: the same diagnoser, the same dataset,
 * once with incident-memory retrieval and once without. Memory earns its
 * place only if this delta is positive; it never replaces verification.
 */
export function compareMemory(
  withMemory: CaseOutcome[],
  withoutMemory: CaseOutcome[],
): MemoryComparison {
  const on = computeMetrics(withMemory);
  const off = computeMetrics(withoutMemory);
  return {
    withMemory: on,
    withoutMemory: off,
    accuracyDelta: on.rootCauseAccuracy - off.rootCauseAccuracy,
    verifiedFixDelta:
      on.verifiedFixRate !== null && off.verifiedFixRate !== null
        ? on.verifiedFixRate - off.verifiedFixRate
        : null,
  };
}
