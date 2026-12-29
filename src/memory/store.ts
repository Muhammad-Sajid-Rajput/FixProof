import { randomUUID } from "node:crypto";
import type {
  FailureCategory,
  FailurePattern,
  IncidentOccurrence,
  TrustLevel,
} from "../types.ts";
import type { ProofVerdict } from "../proof.ts";
import type { ExecutionMode } from "../sandbox.ts";

/**
 * Incident store: the write and read contract for incident memory.
 *
 * Rules enforced here, not left to callers:
 * - Occurrences are append-only and idempotent per workflow run, so a
 *   redelivered webhook cannot double-count a failure.
 * - One pattern per repository and fingerprint. Repeat occurrences
 *   update last-seen, never overwrite verified knowledge.
 * - A pattern becomes verified only with a proven verdict and human
 *   approval. Repetition alone never promotes trust.
 * - A preference rejection does not demote a pattern. An incorrect
 *   rejection does.
 */

export interface RecordOccurrenceInput {
  repository: string;
  fingerprint: string;
  commitSha: string;
  workflowRunId: string;
  workflowName: string;
  failingCommand: string;
  logExcerpt: string;
  occurredAt: string;
}

export interface UpsertPatternInput {
  repository: string;
  fingerprint: string;
  category: FailureCategory;
  rootCause: string;
  embedding?: number[];
  seenAt: string;
}

export interface RecordProofRunInput {
  occurrenceId: string;
  patternId?: string;
  verdict: ProofVerdict;
  reproducedBefore: boolean;
  targetedPassAfter: boolean;
  regressionPassAfter: boolean;
  executionMode: ExecutionMode;
  patchSummary: string;
  humanRejectionKind?: "incorrect" | "preference" | "other";
}

export interface ProofRunRecord extends RecordProofRunInput {
  id: string;
  createdAt: string;
}

export interface IncidentStore {
  recordOccurrence(
    input: RecordOccurrenceInput,
  ): Promise<{ occurrence: IncidentOccurrence; created: boolean }>;
  upsertPattern(input: UpsertPatternInput): Promise<FailurePattern>;
  linkOccurrenceToPattern(occurrenceId: string, patternId: string): Promise<void>;
  recordProofRun(input: RecordProofRunInput): Promise<ProofRunRecord>;
  promotePatternToVerified(
    patternId: string,
    options: {
      verifiedFixSummary: string;
      proofVerdict: ProofVerdict;
      humanApproved: boolean;
    },
  ): Promise<FailurePattern>;
  rejectPattern(
    patternId: string,
    kind: "incorrect" | "preference" | "other",
  ): Promise<FailurePattern>;
  getPatternByFingerprint(
    repository: string,
    fingerprint: string,
  ): Promise<FailurePattern | null>;
  listOccurrences(patternId: string): Promise<IncidentOccurrence[]>;
  listPatterns(repository: string, trustLevel?: TrustLevel): Promise<FailurePattern[]>;
  searchPatternsByEmbedding?(
    repository: string,
    embedding: number[],
    limit?: number,
    includeRejected?: boolean,
  ): Promise<Array<{ pattern: FailurePattern; score: number }>>;
}

export function assertProofRunValid(input: RecordProofRunInput): void {
  if (
    input.verdict === "proven" &&
    !(input.reproducedBefore && input.targetedPassAfter && input.regressionPassAfter)
  ) {
    throw new Error("a proven verdict requires all three proof legs");
  }
}

export function assertPromotionAllowed(options: {
  proofVerdict: ProofVerdict;
  humanApproved: boolean;
  verifiedFixSummary: string;
}): void {
  if (options.proofVerdict !== "proven") {
    throw new Error("only a proven fix can promote a pattern to verified");
  }
  if (!options.humanApproved) {
    throw new Error("human approval is required to promote a pattern to verified");
  }
  if (!options.verifiedFixSummary.trim()) {
    throw new Error("a verified pattern must carry its verified fix summary");
  }
}

/**
 * In-memory store for tests and local development. Same rules as the
 * PostgreSQL store, no persistence. Never present it as the database.
 */
export class InMemoryIncidentStore implements IncidentStore {
  private occurrences = new Map<string, IncidentOccurrence & { logExcerpt: string }>();
  private patterns = new Map<string, FailurePattern>();
  private proofRuns: ProofRunRecord[] = [];

  async recordOccurrence(input: RecordOccurrenceInput) {
    for (const existing of this.occurrences.values()) {
      if (
        existing.repository === input.repository &&
        existing.workflowRunId === input.workflowRunId &&
        existing.fingerprint === input.fingerprint
      ) {
        return { occurrence: existing, created: false };
      }
    }
    const occurrence = { id: randomUUID(), ...input };
    this.occurrences.set(occurrence.id, occurrence);
    return { occurrence, created: true };
  }

  async upsertPattern(input: UpsertPatternInput) {
    const existing = await this.getPatternByFingerprint(
      input.repository,
      input.fingerprint,
    );
    if (existing) {
      existing.lastSeenAt = input.seenAt;
      if (existing.trustLevel !== "verified") {
        existing.rootCause = input.rootCause;
        existing.category = input.category;
      }
      if (input.embedding) existing.embedding = input.embedding;
      return existing;
    }
    const pattern: FailurePattern = {
      id: randomUUID(),
      repository: input.repository,
      fingerprint: input.fingerprint,
      category: input.category,
      rootCause: input.rootCause,
      trustLevel: "unverified",
      embedding: input.embedding,
      occurrenceIds: [],
      firstSeenAt: input.seenAt,
      lastSeenAt: input.seenAt,
    };
    this.patterns.set(pattern.id, pattern);
    return pattern;
  }

  async linkOccurrenceToPattern(occurrenceId: string, patternId: string) {
    const occurrence = this.occurrences.get(occurrenceId);
    const pattern = this.patterns.get(patternId);
    if (!occurrence) throw new Error(`unknown occurrence ${occurrenceId}`);
    if (!pattern) throw new Error(`unknown pattern ${patternId}`);
    occurrence.patternId = patternId;
    if (!pattern.occurrenceIds.includes(occurrenceId)) {
      pattern.occurrenceIds.push(occurrenceId);
    }
  }

  async recordProofRun(input: RecordProofRunInput) {
    assertProofRunValid(input);
    const record: ProofRunRecord = {
      ...input,
      id: randomUUID(),
      createdAt: new Date().toISOString(),
    };
    this.proofRuns.push(record);
    return record;
  }

  async promotePatternToVerified(
    patternId: string,
    options: {
      verifiedFixSummary: string;
      proofVerdict: ProofVerdict;
      humanApproved: boolean;
    },
  ) {
    assertPromotionAllowed(options);
    const pattern = this.patterns.get(patternId);
    if (!pattern) throw new Error(`unknown pattern ${patternId}`);
    pattern.trustLevel = "verified";
    pattern.verifiedFixSummary = options.verifiedFixSummary;
    return pattern;
  }

  async rejectPattern(patternId: string, kind: "incorrect" | "preference" | "other") {
    const pattern = this.patterns.get(patternId);
    if (!pattern) throw new Error(`unknown pattern ${patternId}`);
    if (kind === "incorrect") pattern.trustLevel = "rejected";
    return pattern;
  }

  async getPatternByFingerprint(repository: string, fingerprint: string) {
    for (const pattern of this.patterns.values()) {
      if (pattern.repository === repository && pattern.fingerprint === fingerprint) {
        return pattern;
      }
    }
    return null;
  }

  async listOccurrences(patternId: string) {
    return [...this.occurrences.values()].filter(
      (occurrence) => occurrence.patternId === patternId,
    );
  }

  async listPatterns(repository: string, trustLevel?: TrustLevel) {
    return [...this.patterns.values()].filter(
      (pattern) =>
        pattern.repository === repository &&
        (trustLevel === undefined || pattern.trustLevel === trustLevel),
    );
  }
}
