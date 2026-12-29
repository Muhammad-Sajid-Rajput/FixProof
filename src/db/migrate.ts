import { MIGRATIONS, readMigrationSql } from "./schema.ts";

/**
 * Idempotent PostgreSQL migration runner.
 * Applies migrations in order inside transactions and verifies pgvector
 * is enabled. Never logs connection strings or secrets.
 */

export type SqlRunner = (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;

export async function applyMigrations(query: SqlRunner): Promise<{
  applied: string[];
  skipped: string[];
  tables: string[];
  hasVector: boolean;
}> {
  await query(
    `create table if not exists schema_migrations (
       id text primary key,
       applied_at timestamptz not null default now()
     )`,
  );
  const existing = await query(`select id from schema_migrations`);
  const alreadyApplied = new Set(existing.rows.map((row) => String(row.id)));

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const migration of MIGRATIONS) {
    if (alreadyApplied.has(migration.id)) {
      skipped.push(migration.id);
      continue;
    }
    const sql = readMigrationSql(migration);
    await query("begin");
    try {
      await query(sql);
      await query(`insert into schema_migrations (id) values ($1) on conflict (id) do nothing`, [
        migration.id,
      ]);
      await query("commit");
      applied.push(migration.id);
    } catch (error) {
      await query("rollback").catch(() => {});
      throw error;
    }
  }

  const ext = await query(`select extname from pg_extension where extname = 'vector'`);
  const tablesResult = await query(
    `select table_name from information_schema.tables
      where table_schema = 'public' order by table_name`,
  );

  return {
    applied,
    skipped,
    hasVector: ext.rows.length > 0,
    tables: tablesResult.rows.map((row) => String(row.table_name)),
  };
}

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error("fixproof migrate: DATABASE_URL is not set");
    process.exit(1);
  }
  const pg = await import("pg");
  const Pool = pg.default?.Pool ?? (pg as unknown as { Pool: typeof pg.Pool }).Pool;
  const pool = new Pool({ connectionString });
  try {
    const result = await applyMigrations((text, params) => pool.query(text, params));
    console.log(
      `Applied migrations: ${result.applied.length ? result.applied.join(", ") : "none (already up to date)"}`,
    );
    if (result.skipped.length) {
      console.log(`Skipped (already applied): ${result.skipped.join(", ")}`);
    }
    console.log(`pgvector enabled: ${result.hasVector ? "yes" : "no"}`);
    console.log(`Public tables: ${result.tables.join(", ")}`);
  } finally {
    await pool.end();
  }
}

if (process.argv[1]?.endsWith("migrate.ts")) {
  void main().catch((error) => {
    console.error("fixproof migrate failed:", error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
