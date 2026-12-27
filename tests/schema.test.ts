import assert from "node:assert/strict";
import { test } from "node:test";
import { MIGRATIONS, TABLES, readMigrationSql } from "../src/db/schema.ts";
import { FAILURE_CATEGORIES } from "../src/types.ts";

const sql = MIGRATIONS.map(readMigrationSql).join("\n").toLowerCase();

test("migration creates occurrences, patterns, and proof runs", () => {
  for (const table of Object.values(TABLES)) {
    assert.ok(sql.includes(`create table if not exists ${table}`), table);
  }
  assert.ok(sql.includes("create extension if not exists vector"));
  assert.ok(sql.includes("embedding vector(1536)"));
});

test("occurrences are idempotent per workflow run and fingerprint", () => {
  assert.ok(sql.includes("unique (repository, workflow_run_id, fingerprint)"));
  assert.ok(sql.includes("unique (repository, fingerprint)"));
});

test("trust levels and categories are constrained in the database", () => {
  for (const trust of ["verified", "rejected", "unverified"]) {
    assert.ok(sql.includes(`'${trust}'`), trust);
  }
  for (const category of FAILURE_CATEGORIES) {
    assert.ok(sql.includes(`'${category}'`), category);
  }
  assert.ok(sql.includes("trust_level <> 'verified' or verified_fix_summary is not null"));
});

test("the database enforces the proof gate", () => {
  assert.ok(sql.includes("verdict <> 'proven'"));
  assert.ok(
    sql.includes("reproduced_before and targeted_pass_after and regression_pass_after"),
  );
});

test("migrations never drop tables", () => {
  assert.ok(!sql.includes("drop table"));
});
