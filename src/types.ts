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
  /** A human reviewer rejected the proposed fix. */
  humanRejected?: boolean;
  /**
   * Why a human rejected it. Rejecting a working patch because another
   * implementation is preferred is not a false fix, so the reason is
   * recorded and the metrics keep the two apart.
   */
  humanRejectionKind?: "incorrect" | "preference" | "other";
  /** The fix was merged by a human. */
  merged?: boolean;
  /** After merging, the fix caused a regression or had to be reverted. */
  postMergeRegression?: boolean;
}

export interface EvalMetrics {
  totalCases: number;
  /** Share of cases whose predicted category matched ground truth. */
  rootCauseAccuracy: number;
  /** Of cases with a fix attempt, share proven by the proof gate. */
  verifiedFixRate: number | null;
  /**
   * Of proven fixes, share a human later rejected as incorrect.
   * Preference rejections do not count here. The dangerous number.
   */
  falseFixRate: number | null;
  /** Of fix attempts, share a human rejected for any reason. */
  humanRejectionRate: number | null;
  /** Of fix attempts, share that failed the proof gate. */
  proofFailureRate: number | null;
  /** Of merged fixes, share that later regressed or were reverted. */
  postMergeRegressionRate: number | null;
  /** Of fix attempts, share that broke regression tests. */
  regressionRate: number | null;
  meanCostUsd: number | null;
  meanConfidence: number;
  /** Mean confidence on wrong answers. High is bad: confident and wrong. */
  meanConfidenceWhenWrong: number | null;
}

/**
 * Incident memory separates occurrences from reusable knowledge.
 *
 * An occurrence is one concrete GitHub failure: a workflow run at a
 * commit at a time. Occurrences are append-only and never overwritten,
 * so the same failure happening five times keeps all five records and
 * their proof histories.
 *
 * A failure pattern is the reusable knowledge distilled from one or
 * more occurrences: root cause, verified fix, and trust level. Retrieval
 * reads patterns; provenance links back to the occurrences that support
 * them. One pattern, many occurrences.
 */
export interface IncidentOccurrence {
  id: string;
  /** Repository in owner/name form. */
  repository: string;
  fingerprint: string;
  commitSha: string;
  workflowRunId: string;
  workflowName: string;
  failingCommand: string;
  occurredAt: string;
  /** The pattern this occurrence was matched to, once known. */
  patternId?: string;
}

export interface FailurePattern {
  id: string;
  repository: string;
  fingerprint: string;
  category: FailureCategory;
  rootCause: string;
  /** Small patch summary or diff reference, never the full codebase. */
  verifiedFixSummary?: string;
  trustLevel: TrustLevel;
  /** Embedding of the failure signal, for similarity retrieval. */
  embedding?: number[];
  /** Occurrences that support this pattern. At least one. */
  occurrenceIds: string[];
  firstSeenAt: string;
  lastSeenAt: string;
}
