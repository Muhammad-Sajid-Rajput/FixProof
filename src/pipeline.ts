import { baselineDiagnoser } from "./classifier.ts";
import { fingerprint } from "./fingerprint.ts";
import { HashingEmbedder } from "./memory/retrieval.ts";
import type { IncidentStore } from "./memory/store.ts";
import { runProof, type ProofRunResult } from "./proof-runner.ts";
import { mayProposeToHuman } from "./proof.ts";
import { localProcessRunner, type SandboxRunner } from "./sandbox.ts";
import type { Diagnosis, EvalCase } from "./types.ts";
import type { ProposedPatch } from "./agent/agent.ts";

/**
 * Incident pipeline: occurrence to diagnosis to memory to proof to
 * human decision. Each stage records what it did, and the state
 * machine has exactly one path to a proposal: a proven verdict.
 * Everything else ends in a recorded, honest stop.
 */

export type IncidentState =
  | "awaiting-approval"
  | "not-proven"
  | "no-patch-proposed"
  | "approved"
  | "rejected-incorrect"
  | "rejected-preference";

export interface IncidentInput {
  repository: string;
  commitSha: string;
  workflowRunId: string;
  workflowName: string;
  failingCommand: string;
  logExcerpt: string;
  occurredAt?: string;
  /** Proposed patch, from the agent or a human. Optional. */
  patch?: ProposedPatch;
  /** Repository checkout for proof execution. Required with a patch. */
  fixtureDir?: string;
  targetedTests?: string[];
  /** Full-suite command. Defaults to node --test tests/*.test.ts. */
  fullSuiteCommand?: string[];
  /**
   * Skip dependency installation. Defaults to true, the fixture
   * behaviour. Live checkouts pass false when a lockfile exists so
   * dependencies install in the sandbox, and true when there is no
   * lockfile to install from.
   */
  skipInstall?: boolean;
}

export interface IncidentResult {
  state: IncidentState;
  occurrenceId: string;
  patternId: string;
  diagnosis: Diagnosis;
  proof?: ProofRunResult;
}

export interface PipelineDeps {
  store: IncidentStore;
  runner?: SandboxRunner;
  diagnose?: (input: IncidentInput) => Promise<Diagnosis>;
}

export async function processIncident(
  input: IncidentInput,
  deps: PipelineDeps,
): Promise<IncidentResult> {
  const { store } = deps;
  const fp = fingerprint(input.logExcerpt);
  const { occurrence } = await store.recordOccurrence({
    repository: input.repository,
    fingerprint: fp,
    commitSha: input.commitSha,
    workflowRunId: input.workflowRunId,
    workflowName: input.workflowName,
    failingCommand: input.failingCommand,
    logExcerpt: input.logExcerpt,
    occurredAt: input.occurredAt ?? new Date().toISOString(),
  });

  const diagnosis = deps.diagnose
    ? await deps.diagnose(input)
    : baselineDiagnoser({
        logExcerpt: input.logExcerpt,
        failingCommand: input.failingCommand,
      } as EvalCase);

  const pattern = await store.upsertPattern({
    repository: input.repository,
    fingerprint: fp,
    category: diagnosis.category,
    rootCause: diagnosis.summary,
    embedding: new HashingEmbedder().embed(input.logExcerpt),
    seenAt: input.occurredAt ?? new Date().toISOString(),
  });
  await store.linkOccurrenceToPattern(occurrence.id, pattern.id);

  if (!input.patch) {
    return {
      state: "no-patch-proposed",
      occurrenceId: occurrence.id,
      patternId: pattern.id,
      diagnosis,
    };
  }
  if (!input.fixtureDir || !input.targetedTests?.length) {
    throw new Error("a patch requires fixtureDir and targetedTests for proof");
  }

  const proof = await runProof({
    fixtureDir: input.fixtureDir,
    patch: {
      summary: input.patch.summary,
      files: [{ path: input.patch.path, content: input.patch.content }],
    },
    targetedTests: input.targetedTests,
    fullSuiteCommand: input.fullSuiteCommand,
    runner: deps.runner ?? localProcessRunner(),
    skipInstall: input.skipInstall ?? true,
  });

  await store.recordProofRun({
    occurrenceId: occurrence.id,
    patternId: pattern.id,
    verdict: proof.card.verdict,
    reproducedBefore: proof.card.reproducedBefore,
    targetedPassAfter: proof.card.targetedPassAfter,
    regressionPassAfter: proof.card.regressionPassAfter,
    executionMode: proof.executionMode,
    patchSummary: input.patch.summary,
  });

  return {
    state: mayProposeToHuman(proof.card) ? "awaiting-approval" : "not-proven",
    occurrenceId: occurrence.id,
    patternId: pattern.id,
    diagnosis,
    proof,
  };
}

/**
 * Human decision. Approval promotes the pattern to verified, and only
 * when the proof verdict was proven. Incorrect rejection marks the
 * pattern rejected. Preference rejection changes nothing about trust.
 */
export async function applyApprovalDecision(
  store: IncidentStore,
  result: IncidentResult,
  decision: "approve" | "reject-incorrect" | "reject-preference",
  verifiedFixSummary?: string,
): Promise<IncidentState> {
  if (decision === "approve") {
    if (result.state !== "awaiting-approval" || !result.proof) {
      throw new Error("only a proven incident awaiting approval can be approved");
    }
    await store.promotePatternToVerified(result.patternId, {
      verifiedFixSummary: verifiedFixSummary ?? result.diagnosis.summary,
      proofVerdict: result.proof.card.verdict,
      humanApproved: true,
    });
    return "approved";
  }
  if (decision === "reject-incorrect") {
    await store.rejectPattern(result.patternId, "incorrect");
    return "rejected-incorrect";
  }
  await store.rejectPattern(result.patternId, "preference");
  return "rejected-preference";
}
