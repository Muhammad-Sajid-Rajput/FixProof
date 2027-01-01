import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Database schema registry. Migrations are plain SQL files applied in
 * order; this module is the single place that names them, so the
 * application and the tests agree on what the schema is.
 */

export const EMBEDDING_DIMENSIONS = 1536;

export const TABLES = {
  failurePatterns: "failure_patterns",
  incidentOccurrences: "incident_occurrences",
  proofRuns: "proof_runs",
  approvals: "approvals",
  approvalEntries: "approval_entries",
  evalRuns: "eval_runs",
} as const;

export interface Migration {
  id: string;
  file: string;
}

export const MIGRATIONS: readonly Migration[] = [
  { id: "001_incident_memory", file: "001_incident_memory.sql" },
  { id: "002_approvals_and_eval_runs", file: "002_approvals_and_eval_runs.sql" },
  { id: "003_approval_entries", file: "003_approval_entries.sql" },
] as const;

const migrationsDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "db",
  "migrations",
);

export function readMigrationSql(migration: Migration): string {
  return readFileSync(join(migrationsDir, migration.file), "utf8");
}
