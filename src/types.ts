/**
 * Core domain types for FixProof.
 *
 * Phase 1 scope: the evaluation foundation. These types are the contract
 * every later layer (GitHub ingestion, incident memory, diagnosis agent,
 * sandbox verifier, approval UI, MCP retrieval) must speak, so the
 * evaluation harness can score any diagnoser against the same labelled
 * dataset without caring how the diagnosis was produced.
 */

export type FailureCategory =
  | "type-error"
  | "syntax-error"
  | "test-assertion"
  | "snapshot-mismatch"
  | "missing-dependency"
  | "lint"
  | "build-config"
  | "runtime-error"
  | "environment"
  | "timeout"
  | "unknown";

export const FAILURE_CATEGORIES: readonly FailureCategory[] = [
  "type-error",
  "syntax-error",
  "test-assertion",
  "snapshot-mismatch",
  "missing-dependency",
  "lint",
  "build-config",
  "runtime-error",
  "environment",
  "timeout",
  "unknown",
] as const;

/** Trust level of an incident-memory record. Never collapse these. */
export type TrustLevel = "verified" | "rejected" | "unverified";

/** One labelled, seeded CI failure in the evaluation dataset. */
export interface EvalCase {
  id: string;
  title: string;
  /** The command CI ran when it failed, e.g. "npm test". */
  failingCommand: string;
  /** Trimmed CI log excerpt containing the failure signal. */
  logExcerpt: string;
  groundTruth: {
    category: FailureCategory;
    rootCause: string;
    /** Files a correct fix is expected to touch. */
    files: string[];
    /** Plain-words summary of the known-good fix. Not shown to diagnosers. */
    fixSummary: string;
  };
  verification: {
    /** Tests that must fail before the fix and pass after it. */
    targetedTests: string[];
    /** Tests that must keep passing after the fix. */
    regressionTests: string[];
  };
}

export interface Diagnosis {
  category: FailureCategory;
  /** 0 to 1. A diagnoser that is unsure must say so, not guess loudly. */
  confidence: number;
  /** Log lines that support this diagnosis. Empty evidence is a red flag. */
  evidence: string[];
  summary: string;
}

/** Anything that can diagnose a case: the baseline, later the agent. */
export type Diagnoser = (evalCase: EvalCase) => Diagnosis | Promise<Diagnosis>;

export interface CaseOutcome {
  caseId: string;
  expectedCategory: FailureCategory;
  predictedCategory: FailureCategory;
  categoryCorrect: boolean;
  confidence: number;
  evidenceLines: number;
  /** Filled in once a patch exists and the sandbox has run. */
  fix?: FixOutcome;
  /** Cost of producing this outcome, in USD, when known. */
  costUsd?: number;
}

export interface FixOutcome {
  /** The failure was reproduced in the sandbox before patching. */
  reproducedBefore: boolean;
  /** Targeted tests passed after the patch. */
  targetedPassAfter: boolean;
  /** Regression tests still passed after the patch. */
  regressionPassAfter: boolean;
  /** A human reviewer later judged the fix wrong despite green tests. */
  humanRejected?: boolean;
}

export interface EvalMetrics {
  totalCases: number;
  /** Share of cases whose predicted category matched ground truth. */
  rootCauseAccuracy: number;
  /** Of cases with a fix attempt, share proven by the proof gate. */
  verifiedFixRate: number | null;
  /** Of proven fixes, share a human later rejected. The dangerous number. */
  falseFixRate: number | null;
  /** Of fix attempts, share that broke regression tests. */
  regressionRate: number | null;
  meanCostUsd: number | null;
  meanConfidence: number;
  /** Mean confidence on wrong answers. High is bad: confident and wrong. */
  meanConfidenceWhenWrong: number | null;
}
