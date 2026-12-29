import assert from "node:assert/strict";
import { test } from "node:test";
import { InMemoryIncidentStore } from "../src/memory/store.ts";
import { PostgresIncidentStore } from "../src/memory/postgres-store.ts";

const occurrenceInput = {
  repository: "owner/repo",
  fingerprint: "abc123",
  commitSha: "deadbeef",
  workflowRunId: "run-1",
  workflowName: "CI",
  failingCommand: "npm test",
  logExcerpt: "error TS2305",
  occurredAt: "2026-12-27T00:00:00Z",
};

test("occurrence ingestion is idempotent per workflow run", async () => {
  const store = new InMemoryIncidentStore();
  const first = await store.recordOccurrence(occurrenceInput);
  const again = await store.recordOccurrence(occurrenceInput);
  assert.equal(first.created, true);
  assert.equal(again.created, false);
  assert.equal(first.occurrence.id, again.occurrence.id);
});

test("five occurrences share one pattern and all five are kept", async () => {
  const store = new InMemoryIncidentStore();
  const pattern = await store.upsertPattern({
    repository: "owner/repo",
    fingerprint: "abc123",
    category: "type-error",
    rootCause: "renamed export",
    seenAt: "2026-12-27T00:00:00Z",
  });
  for (let i = 1; i <= 5; i++) {
    const { occurrence } = await store.recordOccurrence({
      ...occurrenceInput,
      workflowRunId: `run-${i}`,
    });
    await store.linkOccurrenceToPattern(occurrence.id, pattern.id);
  }
  const occurrences = await store.listOccurrences(pattern.id);
  assert.equal(occurrences.length, 5);
  const patterns = await store.listPatterns("owner/repo");
  assert.equal(patterns.length, 1);
});

test("promotion requires a proven verdict and human approval", async () => {
  const store = new InMemoryIncidentStore();
  const pattern = await store.upsertPattern({
    repository: "owner/repo",
    fingerprint: "abc123",
    category: "type-error",
    rootCause: "renamed export",
    seenAt: "2026-12-27T00:00:00Z",
  });
  await assert.rejects(
    store.promotePatternToVerified(pattern.id, {
      verifiedFixSummary: "update import",
      proofVerdict: "not-proven",
      humanApproved: true,
    }),
    /only a proven fix/,
  );
  await assert.rejects(
    store.promotePatternToVerified(pattern.id, {
      verifiedFixSummary: "update import",
      proofVerdict: "proven",
      humanApproved: false,
    }),
    /human approval/,
  );
  const promoted = await store.promotePatternToVerified(pattern.id, {
    verifiedFixSummary: "update import",
    proofVerdict: "proven",
    humanApproved: true,
  });
  assert.equal(promoted.trustLevel, "verified");
});

test("preference rejection does not demote, incorrect rejection does", async () => {
  const store = new InMemoryIncidentStore();
  const pattern = await store.upsertPattern({
    repository: "owner/repo",
    fingerprint: "abc123",
    category: "type-error",
    rootCause: "renamed export",
    seenAt: "2026-12-27T00:00:00Z",
  });
  await store.promotePatternToVerified(pattern.id, {
    verifiedFixSummary: "update import",
    proofVerdict: "proven",
    humanApproved: true,
  });
  const afterPreference = await store.rejectPattern(pattern.id, "preference");
  assert.equal(afterPreference.trustLevel, "verified");
  const afterIncorrect = await store.rejectPattern(pattern.id, "incorrect");
  assert.equal(afterIncorrect.trustLevel, "rejected");
});

test("a proven proof run with a false leg is refused", async () => {
  const store = new InMemoryIncidentStore();
  await assert.rejects(
    store.recordProofRun({
      occurrenceId: "occ-1",
      verdict: "proven",
      reproducedBefore: false,
      targetedPassAfter: true,
      regressionPassAfter: true,
      executionMode: "local-process",
      patchSummary: "x",
    }),
    /all three proof legs/,
  );
});

test("postgres store parameterizes queries and maps rows", async () => {
  const calls: Array<{ text: string; params?: unknown[] }> = [];
  const store = new PostgresIncidentStore(async (text, params) => {
    calls.push({ text, params });
    return {
      rows: [
        {
          id: "pattern-1",
          repository: "owner/repo",
          fingerprint: "abc123",
          category: "type-error",
          root_cause: "renamed export",
          verified_fix_summary: null,
          trust_level: "unverified",
          first_seen_at: "2026-12-27T00:00:00Z",
          last_seen_at: "2026-12-27T00:00:00Z",
          occurrence_ids: ["occ-1", "occ-2"],
        },
      ],
    };
  });
  const pattern = await store.getPatternByFingerprint("owner/repo", "abc123");
  assert.equal(pattern?.rootCause, "renamed export");
  assert.deepEqual(pattern?.occurrenceIds, ["occ-1", "occ-2"]);
  assert.ok(calls[0].text.includes("$1"));
  assert.deepEqual(calls[0].params, ["owner/repo", "abc123"]);
  assert.ok(!calls[0].text.includes("abc123"), "no string interpolation of values");
  await assert.rejects(
    store.recordProofRun({
      occurrenceId: "occ-1",
      verdict: "proven",
      reproducedBefore: false,
      targetedPassAfter: true,
      regressionPassAfter: true,
      executionMode: "local-process",
      patchSummary: "x",
    }),
    /all three proof legs/,
  );
});
