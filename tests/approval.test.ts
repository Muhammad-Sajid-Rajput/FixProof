import assert from "node:assert/strict";
import { test } from "node:test";
import { ApprovalRegistry, escapeHtml, renderProofCardPage } from "../src/github/approval.ts";
import { InMemoryIncidentStore } from "../src/memory/store.ts";
import type { IncidentResult } from "../src/pipeline.ts";

const incident = {
  state: "awaiting-approval",
  occurrenceId: "occ-1",
  patternId: "pat-1",
  diagnosis: { category: "test-assertion", summary: "discount rounds to whole units", confidence: 0.9, evidence: [] },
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

const patch = {
  path: "src/pricing.ts",
  content: "export const x = '<script>alert(1)</script>';",
  summary: "round to cents",
};

test("proof card page shows verdict, three legs, and three decisions", () => {
  const html = renderProofCardPage({
    repository: "owner/repo",
    incident,
    patch,
    state: "awaiting-approval",
  });
  assert.ok(html.includes("PROVEN"));
  assert.ok(html.includes("Failure reproduced before the patch"));
  assert.ok(html.includes("Full suite passes after the patch"));
  assert.ok(html.includes("Approve and open draft PR"));
  assert.ok(html.includes("Reject: incorrect"));
  assert.ok(html.includes("Reject: preference"));
  assert.ok(!html.includes("—"), "no em dashes in UI copy");
});

test("untrusted patch content is escaped", () => {
  const html = renderProofCardPage({
    repository: "owner/repo",
    incident,
    patch,
    state: "awaiting-approval",
  });
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.equal(escapeHtml(`a&<>"'`), "a&amp;&lt;&gt;&quot;&#39;");
});

test("registry records one decision and refuses a second", async () => {
  const store = new InMemoryIncidentStore();
  const pattern = await store.upsertPattern({
    repository: "owner/repo",
    fingerprint: "fp-1",
    category: "test-assertion",
    rootCause: "rounding",
    embedding: [0.1],
    seenAt: new Date().toISOString(),
  });
  const liveIncident = { ...incident, patternId: pattern.id } as IncidentResult;
  const registry = new ApprovalRegistry();
  registry.add({ repository: "owner/repo", incident: liveIncident, patch, state: "awaiting-approval" });
  assert.equal(await registry.decide(store, "occ-1", "approve"), "approved");
  await assert.rejects(registry.decide(store, "occ-1", "approve"), /already decided/);
  const verified = await store.listPatterns("owner/repo", "verified");
  assert.equal(verified.length, 1);
});
