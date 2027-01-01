import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { InMemoryIncidentStore } from "../src/memory/store.ts";
import { applyApprovalDecision, processIncident } from "../src/pipeline.ts";

const baseInput = {
  repository: "owner/repo",
  commitSha: "abc123",
  workflowRunId: "run-1",
  workflowName: "CI",
  failingCommand: "npm test",
  logExcerpt: "FAIL pricing discount expected 89.99 received 90",
};

const correctPatch = {
  path: "src/pricing.ts",
  content: readFileSync("fixtures/pricing-discount/src/pricing.ts", "utf8").replace(
    "return Math.round(price * (1 - percent / 100));",
    "return Math.round(price * (1 - percent / 100) * 100) / 100;",
  ),
  summary: "round to cents, not whole units",
};

test("incident without a patch stops at no-patch-proposed with memory recorded", async () => {
  const store = new InMemoryIncidentStore();
  const result = await processIncident(baseInput, { store });
  assert.equal(result.state, "no-patch-proposed");
  const patterns = await store.listPatterns("owner/repo");
  assert.equal(patterns.length, 1);
  const occurrences = await store.listOccurrences(result.patternId);
  assert.equal(occurrences.length, 1);
});

test("proven patch awaits approval, approval promotes pattern to verified", async () => {
  const store = new InMemoryIncidentStore();
  const result = await processIncident(
    {
      ...baseInput,
      patch: correctPatch,
      fixtureDir: "fixtures/pricing-discount",
      targetedTests: ["tests/pricing.test.ts"],
    },
    { store },
  );
  assert.equal(result.state, "awaiting-approval");
  assert.equal(result.proof?.card.verdict, "proven");
  const state = await applyApprovalDecision(store, result, "approve", correctPatch.summary);
  assert.equal(state, "approved");
  const patterns = await store.listPatterns("owner/repo", "verified");
  assert.equal(patterns.length, 1);
});

test("incorrect patch is not proven and cannot be approved", async () => {
  const store = new InMemoryIncidentStore();
  const result = await processIncident(
    {
      ...baseInput,
      workflowRunId: "run-2",
      patch: {
        ...correctPatch,
        content:
          "export function applyDiscount(price: number, percent: number): number {\n  return price;\n}\n\nexport function formatPrice(price: number): string {\n  return `$${price.toFixed(2)}`;\n}\n",
      },
      fixtureDir: "fixtures/pricing-discount",
      targetedTests: ["tests/pricing.test.ts"],
    },
    { store },
  );
  assert.equal(result.state, "not-proven");
  await assert.rejects(applyApprovalDecision(store, result, "approve"), /only a proven/);
  const state = await applyApprovalDecision(store, result, "reject-incorrect");
  assert.equal(state, "rejected-incorrect");
  const rejected = await store.listPatterns("owner/repo", "rejected");
  assert.equal(rejected.length, 1);
});
