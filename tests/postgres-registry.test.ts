import assert from "node:assert/strict";
import { test } from "node:test";
import type { PendingIncident } from "../src/github/approval.ts";
import { PostgresApprovalRegistry } from "../src/github/postgres-registry.ts";
import { serializeEntry } from "../src/github/registry.ts";
import { InMemoryIncidentStore } from "../src/memory/store.ts";
import type { IncidentResult } from "../src/pipeline.ts";

function makeEntry(occurrenceId = "occ-1", patternId = "pat-1"): PendingIncident {
  const incident = {
    state: "awaiting-approval",
    occurrenceId,
    patternId,
    diagnosis: {
      category: "test-assertion",
      summary: "discount rounds to whole units",
      confidence: 0.9,
      evidence: [],
    },
    proof: {
      card: {
        verdict: "proven",
        reproducedBefore: true,
        targetedPassAfter: true,
        regressionPassAfter: true,
      },
      executionMode: "local-process",
    },
  } as unknown as IncidentResult;
  return {
    repository: "owner/repo",
    incident,
    patch: { path: "src/pricing.ts", content: "export const x = 1;", summary: "round to cents" },
    state: "awaiting-approval",
    installationId: 42,
    baseBranch: "main",
    baseSha: "abc123",
  };
}

/** Fake approval_entries table keyed by occurrence id. */
function fakeDb() {
  const rows = new Map<string, string>();
  const query = async (text: string, params?: unknown[]) => {
    if (text.includes("insert into approval_entries")) {
      rows.set(String(params?.[0]), String(params?.[1]));
      return { rows: [] };
    }
    if (text.includes("select entry from approval_entries")) {
      return { rows: [...rows.values()].map((entry) => ({ entry: JSON.parse(entry) })) };
    }
    throw new Error(`unexpected query: ${text}`);
  };
  return { rows, query };
}

test("init restores stored entries after a restart", async () => {
  const { rows, query } = fakeDb();
  rows.set("occ-1", JSON.stringify(serializeEntry(makeEntry())));
  const registry = new PostgresApprovalRegistry(query);
  assert.equal(await registry.init(), 1);
  const entry = registry.get("occ-1");
  assert.equal(entry?.repository, "owner/repo");
  assert.equal(entry?.state, "awaiting-approval");
  assert.equal(entry?.incident.proof?.card.verdict, "proven");
  assert.equal(entry?.baseBranch, "main");
});

test("add upserts the entry", async () => {
  const { rows, query } = fakeDb();
  const registry = new PostgresApprovalRegistry(query);
  registry.add(makeEntry());
  await registry.flush();
  const stored = JSON.parse(rows.get("occ-1") ?? "{}");
  assert.equal(stored.state, "awaiting-approval");
  assert.equal(stored.patch.path, "src/pricing.ts");
  assert.equal(stored.incident.proofCard.verdict, "proven");
});

test("decide persists the decided state", async () => {
  const { rows, query } = fakeDb();
  const store = new InMemoryIncidentStore();
  const pattern = await store.upsertPattern({
    repository: "owner/repo",
    fingerprint: "fp-1",
    category: "test-assertion",
    rootCause: "rounding",
    embedding: [0.1],
    seenAt: new Date().toISOString(),
  });
  const registry = new PostgresApprovalRegistry(query);
  registry.add(makeEntry("occ-1", pattern.id));
  await registry.flush();
  assert.equal(await registry.decide(store, "occ-1", "approve"), "approved");
  await registry.flush();
  assert.equal(JSON.parse(rows.get("occ-1") ?? "{}").state, "approved");
});

test("setPrUrl persists the draft PR link", async () => {
  const { rows, query } = fakeDb();
  const registry = new PostgresApprovalRegistry(query);
  registry.add(makeEntry());
  registry.setPrUrl("occ-1", "https://github.com/owner/repo/pull/2");
  await registry.flush();
  assert.equal(
    JSON.parse(rows.get("occ-1") ?? "{}").prUrl,
    "https://github.com/owner/repo/pull/2",
  );
});

test("write failure is logged scrubbed and never throws", async () => {
  const logs: string[] = [];
  const registry = new PostgresApprovalRegistry(
    async () => {
      throw new Error("auth failed with token ghp_1234567890abcdefghij");
    },
    (message) => logs.push(message),
  );
  registry.add(makeEntry());
  await registry.flush();
  assert.equal(registry.get("occ-1")?.state, "awaiting-approval");
  assert.equal(logs.length, 1);
  assert.ok(logs[0].includes("approval registry write failed"));
  assert.ok(!logs[0].includes("ghp_1234567890abcdefghij"), "secret scrubbed from log");
});
