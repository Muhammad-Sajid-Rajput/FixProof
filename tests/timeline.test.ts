import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTimeline, renderTimelinePage } from "../src/github/timeline.ts";
import type { IncidentResult } from "../src/pipeline.ts";

const incident = {
  state: "awaiting-approval",
  occurrenceId: "occ-1",
  patternId: "pat-1",
  diagnosis: { category: "test-assertion", summary: "discount rounds to whole units", confidence: 0.9, evidence: [] },
  proof: {
    card: { verdict: "proven", reproducedBefore: true, targetedPassAfter: true, regressionPassAfter: true },
    executionMode: "local-process",
  },
} as unknown as IncidentResult;

test("timeline stages run failure to decision in order", () => {
  const events = buildTimeline({
    repository: "owner/repo",
    workflowName: "CI",
    failingCommand: "npm test",
    logExcerpt: "FAIL <script>alert(1)</script>",
    incident,
    patch: { path: "src/pricing.ts", content: "fixed", summary: "round to cents" },
    state: "awaiting-approval",
  });
  assert.deepEqual(
    events.map((event) => event.stage),
    ["failure", "diagnosis", "memory", "patch", "proof", "decision"],
  );
  const html = renderTimelinePage({ repository: "owner/repo", occurrenceId: "occ-1", events });
  assert.ok(html.includes("Proof verdict: proven"));
  assert.ok(html.includes("Awaiting human decision"));
  assert.ok(!html.includes("<script>alert(1)</script>"), "log excerpt must be escaped");
  assert.ok(!html.includes("—"), "no em dashes in UI copy");
});

test("timeline without memory matches says so honestly", () => {
  const events = buildTimeline({
    repository: "owner/repo",
    workflowName: "CI",
    failingCommand: "npm test",
    logExcerpt: "FAIL",
    incident,
    state: "approved",
  });
  const memory = events.find((event) => event.stage === "memory");
  assert.ok(memory?.detail.includes("No prior pattern matched"));
  const decision = events.find((event) => event.stage === "decision");
  assert.ok(decision?.title.includes("approved"));
});
