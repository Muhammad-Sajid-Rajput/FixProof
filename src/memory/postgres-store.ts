import type {
  FailurePattern,
  IncidentOccurrence,
  TrustLevel,
} from "../types.ts";
import {
  assertPromotionAllowed,
  assertProofRunValid,
  type IncidentStore,
  type ProofRunRecord,
  type RecordOccurrenceInput,
  type RecordProofRunInput,
  type UpsertPatternInput,
} from "./store.ts";
import type { ProofVerdict } from "../proof.ts";

/**
 * PostgreSQL incident store. All queries are parameterized; no string
 * interpolation of user data anywhere. The query executor is injected
 * so the SQL can be unit-tested with a fake, while production wiring
 * passes a pg Pool. Live-database verification needs a PostgreSQL host
 * with pgvector and is tracked separately in the roadmap.
 */

export type QueryExecutor = (
  text: string,
  params?: unknown[],
) => Promise<{ rows: Array<Record<string, unknown>> }>;

const OCCURRENCE_IDS_SUBQUERY = `(select coalesce(array_agg(o.id order by o.occurred_at asc), '{}') from incident_occurrences o where o.pattern_id = failure_patterns.id) as occurrence_ids`;

function toPattern(row: Record<string, unknown>): FailurePattern {
  return {
    id: String(row.id),
    repository: String(row.repository),
    fingerprint: String(row.fingerprint),
    category: row.category as FailurePattern["category"],
    rootCause: String(row.root_cause),
    verifiedFixSummary:
      row.verified_fix_summary == null ? undefined : String(row.verified_fix_summary),
    trustLevel: row.trust_level as TrustLevel,
    embedding:
      row.embedding == null
        ? undefined
        : String(row.embedding)
            .replace(/^\[|\]$/g, "")
            .split(",")
            .filter(Boolean)
            .map(Number),
    occurrenceIds: Array.isArray(row.occurrence_ids)
      ? row.occurrence_ids.map(String)
      : [],
    firstSeenAt: new Date(row.first_seen_at as string).toISOString(),
    lastSeenAt: new Date(row.last_seen_at as string).toISOString(),
  };
}

function toOccurrence(row: Record<string, unknown>): IncidentOccurrence {
  return {
    id: String(row.id),
    repository: String(row.repository),
    fingerprint: String(row.fingerprint),
    commitSha: String(row.commit_sha),
    workflowRunId: String(row.workflow_run_id),
    workflowName: String(row.workflow_name),
    failingCommand: String(row.failing_command),
    occurredAt: new Date(row.occurred_at as string).toISOString(),
    patternId: row.pattern_id == null ? undefined : String(row.pattern_id),
  };
}

export class PostgresIncidentStore implements IncidentStore {
  private query: QueryExecutor;

  constructor(query: QueryExecutor) {
    this.query = query;
  }

  async recordOccurrence(input: RecordOccurrenceInput) {
    const inserted = await this.query(
      `insert into incident_occurrences
         (repository, fingerprint, commit_sha, workflow_run_id,
          workflow_name, failing_command, log_excerpt, occurred_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (repository, workflow_run_id, fingerprint) do nothing
       returning *`,
      [
        input.repository,
        input.fingerprint,
        input.commitSha,
        input.workflowRunId,
        input.workflowName,
        input.failingCommand,
        input.logExcerpt,
        input.occurredAt,
      ],
    );
    if (inserted.rows.length > 0) {
      return { occurrence: toOccurrence(inserted.rows[0]), created: true };
    }
    const existing = await this.query(
      `select * from incident_occurrences
        where repository = $1 and workflow_run_id = $2 and fingerprint = $3`,
      [input.repository, input.workflowRunId, input.fingerprint],
    );
    return { occurrence: toOccurrence(existing.rows[0]), created: false };
  }

  async upsertPattern(input: UpsertPatternInput) {
    const embedding = input.embedding ? `[${input.embedding.join(",")}]` : null;
    const result = await this.query(
      `insert into failure_patterns
         (repository, fingerprint, category, root_cause, embedding,
          first_seen_at, last_seen_at)
       values ($1, $2, $3, $4, $5::vector, $6, $6)
       on conflict (repository, fingerprint) do update set
         last_seen_at = excluded.last_seen_at,
         root_cause = case
           when failure_patterns.trust_level = 'verified'
           then failure_patterns.root_cause else excluded.root_cause end,
         category = case
           when failure_patterns.trust_level = 'verified'
           then failure_patterns.category else excluded.category end,
         embedding = coalesce(excluded.embedding, failure_patterns.embedding)
       returning *`,
      [
        input.repository,
        input.fingerprint,
        input.category,
        input.rootCause,
        embedding,
        input.seenAt,
      ],
    );
    return toPattern(result.rows[0]);
  }

  async linkOccurrenceToPattern(occurrenceId: string, patternId: string) {
    await this.query(
      `update incident_occurrences set pattern_id = $2 where id = $1`,
      [occurrenceId, patternId],
    );
  }

  async recordProofRun(input: RecordProofRunInput): Promise<ProofRunRecord> {
    assertProofRunValid(input);
    const result = await this.query(
      `insert into proof_runs
         (occurrence_id, pattern_id, verdict, reproduced_before,
          targeted_pass_after, regression_pass_after, execution_mode,
          patch_summary, human_rejection_kind)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       returning *`,
      [
        input.occurrenceId,
        input.patternId ?? null,
        input.verdict,
        input.reproducedBefore,
        input.targetedPassAfter,
        input.regressionPassAfter,
        input.executionMode,
        input.patchSummary,
        input.humanRejectionKind ?? null,
      ],
    );
    const row = result.rows[0];
    return { ...input, id: String(row.id), createdAt: new Date(row.created_at as string).toISOString() };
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
    const result = await this.query(
      `update failure_patterns
          set trust_level = 'verified', verified_fix_summary = $2
        where id = $1
        returning *`,
      [patternId, options.verifiedFixSummary],
    );
    if (result.rows.length === 0) throw new Error(`unknown pattern ${patternId}`);
    return toPattern(result.rows[0]);
  }

  async rejectPattern(patternId: string, kind: "incorrect" | "preference" | "other") {
    if (kind !== "incorrect") {
      const current = await this.query(
        `select * from failure_patterns where id = $1`,
        [patternId],
      );
      if (current.rows.length === 0) throw new Error(`unknown pattern ${patternId}`);
      return toPattern(current.rows[0]);
    }
    const result = await this.query(
      `update failure_patterns set trust_level = 'rejected'
        where id = $1 returning *`,
      [patternId],
    );
    if (result.rows.length === 0) throw new Error(`unknown pattern ${patternId}`);
    return toPattern(result.rows[0]);
  }

  async getPatternByFingerprint(repository: string, fingerprint: string) {
    const result = await this.query(
      `select *, ${OCCURRENCE_IDS_SUBQUERY} from failure_patterns where repository = $1 and fingerprint = $2`,
      [repository, fingerprint],
    );
    return result.rows.length === 0 ? null : toPattern(result.rows[0]);
  }

  async listOccurrences(patternId: string) {
    const result = await this.query(
      `select * from incident_occurrences
        where pattern_id = $1 order by occurred_at asc`,
      [patternId],
    );
    return result.rows.map(toOccurrence);
  }

  async listPatterns(repository: string, trustLevel?: TrustLevel) {
    const result =
      trustLevel === undefined
        ? await this.query(
            `select *, ${OCCURRENCE_IDS_SUBQUERY} from failure_patterns where repository = $1
              order by last_seen_at desc`,
            [repository],
          )
        : await this.query(
            `select *, ${OCCURRENCE_IDS_SUBQUERY} from failure_patterns
              where repository = $1 and trust_level = $2
              order by last_seen_at desc`,
            [repository, trustLevel],
          );
    return result.rows.map(toPattern);
  }

  /**
   * pgvector cosine similarity search over pattern embeddings.
   * Rejected patterns are excluded unless explicitly requested.
   */
  async searchPatternsByEmbedding(
    repository: string,
    embedding: number[],
    limit = 5,
    includeRejected = false,
  ): Promise<Array<{ pattern: FailurePattern; score: number }>> {
    const result = await this.query(
      `select *, ${OCCURRENCE_IDS_SUBQUERY}, 1 - (embedding <=> $2::vector) as score
         from failure_patterns
        where repository = $1
          and embedding is not null
          and ($3::boolean or trust_level <> 'rejected')
        order by embedding <=> $2::vector
        limit $4`,
      [repository, `[${embedding.join(",")}]`, includeRejected, limit],
    );
    return result.rows.map((row) => ({
      pattern: toPattern(row),
      score: Number(row.score),
    }));
  }
}

/** Production wiring. Connection string comes from the environment. */
export async function createPostgresStore(
  connectionString: string,
): Promise<PostgresIncidentStore> {
  const pg = await import("pg");
  const Pool = pg.default?.Pool ?? (pg as unknown as { Pool: typeof pg.Pool }).Pool;
  const pool = new Pool({ connectionString });
  return new PostgresIncidentStore((text, params) => pool.query(text, params));
}
