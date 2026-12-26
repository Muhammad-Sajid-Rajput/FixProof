import { fingerprint } from "./fingerprint.ts";
import { computeMetrics } from "./metrics.ts";
import type {
  CaseOutcome,
  Diagnoser,
  EvalCase,
  EvalMetrics,
} from "./types.ts";

/**
 * Runs a diagnoser over the labelled dataset and scores it.
 * The diagnoser sees only the case a real incident would show; the
 * ground truth stays on this side of the line.
 */

export interface EvalReport {
  diagnoserName: string;
  generatedAt: string;
  metrics: EvalMetrics;
  outcomes: Array<CaseOutcome & { fingerprint: string; title: string }>;
}

export async function runEvaluation(
  cases: EvalCase[],
  diagnoser: Diagnoser,
  diagnoserName: string,
): Promise<EvalReport> {
  const outcomes: EvalReport["outcomes"] = [];
  for (const evalCase of cases) {
    const diagnosis = await diagnoser(evalCase);
    outcomes.push({
      caseId: evalCase.id,
      title: evalCase.title,
      fingerprint: fingerprint(evalCase.logExcerpt),
      expectedCategory: evalCase.groundTruth.category,
      predictedCategory: diagnosis.category,
      categoryCorrect: diagnosis.category === evalCase.groundTruth.category,
      confidence: diagnosis.confidence,
      evidenceLines: diagnosis.evidence.length,
    });
  }
  return {
    diagnoserName,
    generatedAt: new Date().toISOString(),
    metrics: computeMetrics(outcomes),
    outcomes,
  };
}

function percent(value: number | null): string {
  return value === null ? "n/a (no data yet)" : `${(value * 100).toFixed(1)}%`;
}

export function formatReport(report: EvalReport): string {
  const { metrics } = report;
  const lines = [
    `# FixProof evaluation: ${report.diagnoserName}`,
    "",
    `Generated: ${report.generatedAt}`,
    `Cases: ${metrics.totalCases}`,
    "",
    `- Root-cause accuracy: ${percent(metrics.rootCauseAccuracy)}`,
    `- Verified-fix rate: ${percent(metrics.verifiedFixRate)}`,
    `- False-fix rate: ${percent(metrics.falseFixRate)}`,
    `- Human rejection rate: ${percent(metrics.humanRejectionRate)}`,
    `- Proof failure rate: ${percent(metrics.proofFailureRate)}`,
    `- Post-merge regression rate: ${percent(metrics.postMergeRegressionRate)}`,
    `- Regression rate: ${percent(metrics.regressionRate)}`,
    `- Mean confidence: ${metrics.meanConfidence.toFixed(2)}`,
    `- Mean confidence when wrong: ${
      metrics.meanConfidenceWhenWrong === null
        ? "n/a (no wrong answers)"
        : metrics.meanConfidenceWhenWrong.toFixed(2)
    }`,
    `- Mean cost per incident: ${
      metrics.meanCostUsd === null ? "n/a (not measured)" : `$${metrics.meanCostUsd.toFixed(4)}`
    }`,
    "",
    "## Per case",
    "",
  ];
  for (const outcome of report.outcomes) {
    const mark = outcome.categoryCorrect ? "PASS" : "MISS";
    lines.push(
      `- [${mark}] ${outcome.caseId} (${outcome.title}): expected ${outcome.expectedCategory}, predicted ${outcome.predictedCategory}, confidence ${outcome.confidence.toFixed(2)}, fingerprint ${outcome.fingerprint}`,
    );
  }
  lines.push(
    "",
    "Note: seeded cases with clear log signals. A high score here is a",
    "sanity check on the harness, not a claim about real-world accuracy.",
    "Real claims wait for a larger dataset, fixture-backed sandbox runs,",
    "and failures the dataset authors did not seed.",
    "",
  );
  return lines.join("\n");
}
