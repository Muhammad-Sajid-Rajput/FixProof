import { baselineDiagnoser } from "../classifier.ts";
import { computeMetrics } from "../metrics.ts";
import type { EvalMetrics } from "../types.ts";
import type { CaseOutcome, EvalCase } from "../types.ts";
import { DiagnosisAgent, type AgentTools, type ModelClient } from "./agent.ts";
import { estimateCostUsd } from "./cost.ts";
import { hybridDiagnose } from "./hybrid.ts";

/**
 * Agent evaluation against the rule-based baseline on the labelled
 * dataset. The agent ships only if it beats the baseline; this harness
 * is the gate, and cost per incident is reported beside accuracy so a
 * win bought at absurd cost is visible.
 *
 * Leakage guard: callers must give the agent tools over a fixture or
 * empty directory, never the repository root, because the dataset with
 * ground-truth answers lives in the repo. An agent that can read
 * eval/cases.json is not being evaluated, it is copying.
 */

export interface AgentEvalResult {
  model: string;
  baseline: EvalMetrics;
  agent: EvalMetrics;
  accuracyDelta: number;
  beatsBaseline: boolean;
  totalCostUsd: number;
  costPerIncidentUsd: number;
  failures: Array<{ caseId: string; error: string }>;
  outcomes: CaseOutcome[];
}

export interface AgentEvalOptions {
  /** Rules first when confident, agent only for ambiguous cases. */
  hybrid?: boolean;
  concurrency?: number;
  onProgress?: (done: number, total: number, caseId: string) => void;
}

export async function runAgentEvaluation(
  cases: EvalCase[],
  model: ModelClient,
  tools: AgentTools,
  options: AgentEvalOptions = {},
): Promise<AgentEvalResult> {
  const outcomes: CaseOutcome[] = new Array(cases.length);
  const failures: AgentEvalResult["failures"] = [];
  let totalCostUsd = 0;
  let done = 0;
  let nextIndex = 0;

  const runCase = async (index: number) => {
    const evalCase = cases[index];
    const agent = new DiagnosisAgent(model, tools);
    try {
      const result = options.hybrid
        ? await hybridDiagnose(evalCase, agent)
        : await agent.diagnose(evalCase.logExcerpt, evalCase.failingCommand);
      if ("agentError" in result && result.agentError) {
        failures.push({ caseId: evalCase.id, error: result.agentError });
      }
      totalCostUsd += estimateCostUsd(model.name, result.usage);
      outcomes[index] = {
        caseId: evalCase.id,
        expectedCategory: evalCase.groundTruth.category,
        predictedCategory: result.diagnosis.category,
        categoryCorrect: result.diagnosis.category === evalCase.groundTruth.category,
        confidence: result.diagnosis.confidence,
        evidenceLines: result.diagnosis.evidence.length,
      };
    } catch (error) {
      failures.push({
        caseId: evalCase.id,
        error: error instanceof Error ? error.message : String(error),
      });
      outcomes[index] = {
        caseId: evalCase.id,
        expectedCategory: evalCase.groundTruth.category,
        predictedCategory: "unknown",
        categoryCorrect: false,
        confidence: 0,
        evidenceLines: 0,
      };
    }
    done++;
    options.onProgress?.(done, cases.length, evalCase.id);
  };

  const concurrency = Math.max(1, Math.min(options.concurrency ?? 1, cases.length));
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (nextIndex < cases.length) {
        const index = nextIndex++;
        await runCase(index);
      }
    }),
  );

  const baselineOutcomes: CaseOutcome[] = cases.map((evalCase) => {
    const diagnosis = baselineDiagnoser(evalCase);
    return {
      caseId: evalCase.id,
      expectedCategory: evalCase.groundTruth.category,
      predictedCategory: diagnosis.category,
      categoryCorrect: diagnosis.category === evalCase.groundTruth.category,
      confidence: diagnosis.confidence,
      evidenceLines: diagnosis.evidence.length,
    };
  });

  const baseline = computeMetrics(baselineOutcomes);
  const agentMetrics = computeMetrics(outcomes);
  return {
    model: model.name,
    baseline,
    agent: agentMetrics,
    accuracyDelta: agentMetrics.rootCauseAccuracy - baseline.rootCauseAccuracy,
    beatsBaseline: agentMetrics.rootCauseAccuracy > baseline.rootCauseAccuracy,
    totalCostUsd,
    costPerIncidentUsd: cases.length === 0 ? 0 : totalCostUsd / cases.length,
    failures,
    outcomes,
  };
}

export function formatAgentEvaluation(result: AgentEvalResult): string {
  const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
  const lines = [
    "# FixProof agent evaluation",
    "",
    `- Model: ${result.model}`,
    `- Cases: ${result.agent.totalCases}`,
    `- Baseline accuracy: ${pct(result.baseline.rootCauseAccuracy)}`,
    `- Agent accuracy: ${pct(result.agent.rootCauseAccuracy)}`,
    `- Accuracy delta: ${result.accuracyDelta >= 0 ? "+" : ""}${pct(result.accuracyDelta)}`,
    `- Beats baseline: ${result.beatsBaseline ? "yes" : "no"}`,
    `- Estimated cost: $${result.totalCostUsd.toFixed(4)} total, $${result.costPerIncidentUsd.toFixed(4)} per incident`,
    "",
    "## Misses and failures",
    "",
  ];
  const misses = result.outcomes.filter((outcome) => !outcome.categoryCorrect);
  if (misses.length === 0) lines.push("- None.");
  for (const miss of misses) {
    const failure = result.failures.find((f) => f.caseId === miss.caseId);
    lines.push(
      `- ${miss.caseId}: expected ${miss.expectedCategory}, predicted ${miss.predictedCategory}` +
        (failure ? ` (agent error: ${failure.error})` : ""),
    );
  }
  const hiddenFailures = result.failures.filter(
    (failure) => !misses.some((miss) => miss.caseId === failure.caseId),
  );
  if (hiddenFailures.length > 0) {
    lines.push("", "## Agent failures covered by the rules fallback", "");
    for (const failure of hiddenFailures) {
      lines.push(`- ${failure.caseId}: ${failure.error}`);
    }
  }
  lines.push(
    "",
    "Seeded dataset. Cost is estimated from the price table in",
    "src/agent/cost.ts. This is a gate against the baseline, not a",
    "real-world accuracy claim.",
    "",
  );
  return lines.join("\n");
}
