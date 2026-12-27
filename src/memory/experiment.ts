import { baselineDiagnoser } from "../classifier.ts";
import { fingerprint } from "../fingerprint.ts";
import { compareMemory, type MemoryComparison } from "../metrics.ts";
import type { CaseOutcome, Diagnoser, EvalCase } from "../types.ts";
import { HashingEmbedder, PatternRetriever } from "./retrieval.ts";
import { InMemoryIncidentStore } from "./store.ts";

/**
 * The memory on/off experiment.
 *
 * Same diagnoser, same dataset, once with incident-memory retrieval and
 * once without. Memory earns its place only if the delta is positive.
 *
 * Seeding is leave-one-out: when case N is diagnosed, memory holds
 * patterns from every other case and never from case N itself, so no
 * case can retrieve its own answer. Seeded patterns are marked verified
 * to simulate memory that passed the proof gate and human approval;
 * that simulation is stated wherever results are reported.
 */

export const EXPERIMENT_REPOSITORY = "fixproof/evaluation";

export function memoryDiagnoser(
  retriever: PatternRetriever,
  repository: string,
  threshold = 0.35,
): Diagnoser {
  return async (evalCase: EvalCase) => {
    const baseline = baselineDiagnoser(evalCase);
    const results = await retriever.retrieve({
      repository,
      logExcerpt: evalCase.logExcerpt,
      limit: 1,
    });
    const top = results[0];
    // Policy, learned from the first experiment run where similarity
    // retrieval overrode correct rule-based answers and accuracy fell:
    // similarity memory may only fill in when the baseline is unsure.
    // An exact fingerprint recurrence may always override, because
    // that is the same failure seen before, not a similar one.
    const mayOverride =
      top?.matchType === "exact-fingerprint" || baseline.confidence < 0.7;
    if (top && top.score >= threshold && mayOverride) {
      return {
        category: top.pattern.category,
        confidence:
          top.matchType === "exact-fingerprint"
            ? 0.95
            : Math.min(0.9, 0.55 + 0.4 * top.score),
        evidence: [
          `memory ${top.matchType} score ${top.score.toFixed(2)}: ${top.pattern.rootCause}`,
        ],
        summary: `Retrieved incident pattern: ${top.pattern.rootCause}`,
      };
    }
    return baseline;
  };
}

async function seedStore(
  cases: EvalCase[],
  excludeId: string,
  embedder: HashingEmbedder,
): Promise<InMemoryIncidentStore> {
  const store = new InMemoryIncidentStore();
  for (const evalCase of cases) {
    if (evalCase.id === excludeId) continue;
    const pattern = await store.upsertPattern({
      repository: EXPERIMENT_REPOSITORY,
      fingerprint: fingerprint(evalCase.logExcerpt),
      category: evalCase.groundTruth.category,
      rootCause: evalCase.groundTruth.rootCause,
      embedding: embedder.embed(evalCase.logExcerpt),
      seenAt: "2026-12-27T00:00:00Z",
    });
    await store.promotePatternToVerified(pattern.id, {
      verifiedFixSummary: evalCase.groundTruth.fixSummary,
      proofVerdict: "proven",
      humanApproved: true,
    });
  }
  return store;
}

export interface MemoryExperimentResult {
  comparison: MemoryComparison;
  baselineOutcomes: CaseOutcome[];
  memoryOutcomes: CaseOutcome[];
}

export async function runMemoryExperiment(
  cases: EvalCase[],
  threshold = 0.35,
): Promise<MemoryExperimentResult> {
  const embedder = new HashingEmbedder();
  const baselineOutcomes: CaseOutcome[] = [];
  const memoryOutcomes: CaseOutcome[] = [];

  for (const evalCase of cases) {
    const baseline = baselineDiagnoser(evalCase);
    baselineOutcomes.push({
      caseId: evalCase.id,
      expectedCategory: evalCase.groundTruth.category,
      predictedCategory: baseline.category,
      categoryCorrect: baseline.category === evalCase.groundTruth.category,
      confidence: baseline.confidence,
      evidenceLines: baseline.evidence.length,
    });

    const store = await seedStore(cases, evalCase.id, embedder);
    const diagnoser = memoryDiagnoser(
      new PatternRetriever(store, embedder),
      EXPERIMENT_REPOSITORY,
      threshold,
    );
    const withMemory = await diagnoser(evalCase);
    memoryOutcomes.push({
      caseId: evalCase.id,
      expectedCategory: evalCase.groundTruth.category,
      predictedCategory: withMemory.category,
      categoryCorrect: withMemory.category === evalCase.groundTruth.category,
      confidence: withMemory.confidence,
      evidenceLines: withMemory.evidence.length,
    });
  }

  return {
    comparison: compareMemory(memoryOutcomes, baselineOutcomes),
    baselineOutcomes,
    memoryOutcomes,
  };
}

export function formatMemoryExperiment(result: MemoryExperimentResult): string {
  const { comparison } = result;
  const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
  const lines = [
    "# FixProof memory on/off experiment",
    "",
    "Leave-one-out seeding: each case is diagnosed with memory holding",
    "patterns from every other case, never itself. Seeded patterns are",
    "marked verified to simulate proof-gated, human-approved memory.",
    "Embedder: deterministic hashing embedder, lexical overlap only.",
    "Policy: similarity memory fills in only when the baseline is unsure;",
    "exact fingerprint recurrence may always override.",
    "",
    `- Cases: ${comparison.withMemory.totalCases}`,
    `- Accuracy without memory: ${pct(comparison.withoutMemory.rootCauseAccuracy)}`,
    `- Accuracy with memory: ${pct(comparison.withMemory.rootCauseAccuracy)}`,
    `- Accuracy delta: ${comparison.accuracyDelta >= 0 ? "+" : ""}${pct(comparison.accuracyDelta)}`,
    "",
    "## Cases where memory changed the answer",
    "",
  ];
  let changed = 0;
  for (let i = 0; i < result.baselineOutcomes.length; i++) {
    const before = result.baselineOutcomes[i];
    const after = result.memoryOutcomes[i];
    if (before.predictedCategory !== after.predictedCategory) {
      changed++;
      lines.push(
        `- ${before.caseId}: expected ${before.expectedCategory}, without memory ${before.predictedCategory}, with memory ${after.predictedCategory} (${after.categoryCorrect ? "fixed" : "still wrong"})`,
      );
    }
  }
  if (changed === 0) lines.push("- None. Memory changed no diagnosis at this threshold.");
  lines.push(
    "",
    "Seeded dataset, simulated verified memory. This measures whether",
    "retrieval can help at all; it is not a real-world accuracy claim.",
    "",
  );
  return lines.join("\n");
}
