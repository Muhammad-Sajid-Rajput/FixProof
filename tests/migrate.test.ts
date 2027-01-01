import assert from "node:assert/strict";
import { test } from "node:test";
import { applyMigrations } from "../src/db/migrate.ts";

test("applyMigrations skips already-applied migrations and runs pending ones in a transaction", async () => {
  const calls: string[] = [];
  const result = await applyMigrations(async (text, params) => {
    calls.push(text.trim().split(/\s+/)[0].toLowerCase());
    if (text.includes("select id from schema_migrations")) {
      return { rows: [{ id: "001_incident_memory" }] };
    }
    if (text.includes("pg_extension")) {
      return { rows: [{ extname: "vector" }] };
    }
    if (text.includes("information_schema.tables")) {
      return {
        rows: [
          { table_name: "approvals" },
          { table_name: "eval_runs" },
          { table_name: "failure_patterns" },
          { table_name: "incident_occurrences" },
          { table_name: "proof_runs" },
          { table_name: "schema_migrations" },
        ],
      };
    }
    if (text.includes("insert into schema_migrations")) {
      assert.ok(["002_approvals_and_eval_runs", "003_approval_entries"].includes(String(params?.[0])));
    }
    return { rows: [] };
  });

  assert.deepEqual(result.skipped, ["001_incident_memory"]);
  assert.deepEqual(result.applied, ["002_approvals_and_eval_runs", "003_approval_entries"]);
  assert.equal(result.hasVector, true);
  assert.ok(result.tables.includes("approvals"));
  assert.ok(calls.includes("begin"));
  assert.ok(calls.includes("commit"));
});
