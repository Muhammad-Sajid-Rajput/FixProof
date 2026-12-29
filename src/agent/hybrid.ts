import { baselineDiagnoser } from "../classifier.ts";
import type { Diagnosis, EvalCase } from "../types.ts";
import type { DiagnosisAgent, ProposedPatch } from "./agent.ts";

/**
 * Hybrid diagnosis: deterministic rules first, agent for ambiguity.
 *
 * Measured motivation, 2026-12-28: the lite-model agent alone scored
 * 60.0 percent against the rule baseline at 83.3 percent, but it
 * correctly diagnosed cases the baseline called unknown. Rules are
 * precise on clear signals and free; the agent earns its cost only
 * where rules are unsure. Same policy the memory experiment taught:
 * a weaker signal never overrides a confident stronger one.
 */

export const HYBRID_CONFIDENCE_THRESHOLD = 0.8;

export interface HybridResult {
  diagnosis: Diagnosis;
  source: "rules" | "agent";
  usage: { inputTokens: number; outputTokens: number };
  /** Agent-proposed patch, when the agent ran and proposed one. */
  patch?: ProposedPatch;
  /** Set when the agent failed and the rules diagnosis was used instead. */
  agentError?: string;
}

export interface HybridOptions {
  /**
   * Run the agent even when rules are confident, because a live fix
   * needs a patch and rules cannot propose one. The diagnosis
   * category still follows hybrid policy: a confident rules call is
   * not overridden by the agent that was only asked for a patch.
   */
  requirePatch?: boolean;
}

export async function hybridDiagnose(
  evalCase: Pick<EvalCase, "logExcerpt" | "failingCommand">,
  agent: DiagnosisAgent,
  options: HybridOptions = {},
): Promise<HybridResult> {
  const baseline = baselineDiagnoser(evalCase as EvalCase);
  const rulesConfident =
    baseline.category !== "unknown" &&
    baseline.confidence >= HYBRID_CONFIDENCE_THRESHOLD;
  if (rulesConfident && !options.requirePatch) {
    return {
      diagnosis: baseline,
      source: "rules",
      usage: { inputTokens: 0, outputTokens: 0 },
    };
  }
  try {
    const result = await agent.diagnose(evalCase.logExcerpt, evalCase.failingCommand);
    if (rulesConfident) {
      return {
        diagnosis: baseline,
        source: "rules",
        usage: result.usage,
        patch: result.patch,
      };
    }
    return {
      diagnosis: result.diagnosis,
      source: "agent",
      usage: result.usage,
      patch: result.patch,
    };
  } catch (error) {
    // A provider failure (for example a 429 quota error) must not
    // discard a rules diagnosis that already exists: the hybrid is
    // never worse than its own baseline because the model was down.
    // The error is carried on the result so evaluation reports still
    // show the failure instead of hiding it behind the fallback.
    // With no rules diagnosis to fall back to, the error propagates.
    if (baseline.category === "unknown") throw error;
    return {
      diagnosis: baseline,
      source: "rules",
      usage: { inputTokens: 0, outputTokens: 0 },
      agentError: error instanceof Error ? error.message : String(error),
    };
  }
}
