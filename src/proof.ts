import type { FixOutcome } from "./types.ts";

/**
 * The proof gate: the core promise of FixProof.
 *
 * A patch is "proven" only when all three hold:
 *   1. the failure was reproduced in the sandbox before patching,
 *   2. the targeted tests pass after the patch,
 *   3. the regression tests still pass after the patch.
 *
 * Anything else is not proven, and a not-proven patch must never reach a
 * human as a proposed fix. Green tests without reproduction prove
 * nothing: the test may never have exercised the failure at all.
 */

export type ProofVerdict = "proven" | "not-proven" | "rejected";

export interface ProofCard {
  verdict: ProofVerdict;
  reproducedBefore: boolean;
  targetedPassAfter: boolean;
  regressionPassAfter: boolean;
  /** Human-readable reasons, shown on the approval card. */
  reasons: string[];
}

export function judgeFix(fix: FixOutcome): ProofCard {
  const reasons: string[] = [];
  if (!fix.reproducedBefore) {
    reasons.push("Failure was not reproduced before patching, so green tests prove nothing.");
  }
  if (!fix.targetedPassAfter) {
    reasons.push("Targeted tests still fail after the patch.");
  }
  if (!fix.regressionPassAfter) {
    reasons.push("Regression tests broke after the patch.");
  }
  if (fix.humanRejected) {
    reasons.push("A human reviewer rejected this fix.");
  }

  let verdict: ProofVerdict;
  if (fix.humanRejected || !fix.regressionPassAfter) {
    verdict = "rejected";
  } else if (fix.reproducedBefore && fix.targetedPassAfter) {
    verdict = "proven";
    reasons.push("Failure reproduced before the patch; targeted and regression tests pass after it.");
  } else {
    verdict = "not-proven";
  }

  return {
    verdict,
    reproducedBefore: fix.reproducedBefore,
    targetedPassAfter: fix.targetedPassAfter,
    regressionPassAfter: fix.regressionPassAfter,
    reasons,
  };
}

/** Only a proven fix may be offered to a human for approval. */
export function mayProposeToHuman(card: ProofCard): boolean {
  return card.verdict === "proven";
}
