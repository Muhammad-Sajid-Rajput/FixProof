import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PersistentApprovalRegistry } from "../src/github/registry.ts";
import { createFixProofServer } from "../src/github/server.ts";
import { InMemoryIncidentStore } from "../src/memory/store.ts";
import type { IncidentResult } from "../src/pipeline.ts";

async function startServer() {
  const store = new InMemoryIncidentStore();
  const pattern = await store.upsertPattern({
    repository: "owner/repo",
    fingerprint: "fp-1",
    category: "test-assertion",
    rootCause: "rounding",
    embedding: [0.1],
    seenAt: new Date().toISOString(),
  });
  const incident = {
    state: "awaiting-approval",
    occurrenceId: "occ-1",
    patternId: pattern.id,
    diagnosis: { category: "test-assertion", summary: "rounding", confidence: 0.9, evidence: [] },
    proof: {
      card: { verdict: "proven", reproducedBefore: true, targetedPassAfter: true, regressionPassAfter: true },
      executionMode: "local-process",
    },
  } as unknown as IncidentResult;
  const file = join(mkdtempSync(join(tmpdir(), "fixproof-")), "registry.json");
  const registry = new PersistentApprovalRegistry(file);
  registry.add({
    repository: "owner/repo",
    incident,
    patch: { path: "src/pricing.ts", content: "fixed", summary: "round to cents" },
    state: "awaiting-approval",
    workflowName: "CI",
    failingCommand: "npm test",
    logExcerpt: "FAIL pricing",
  });
  const server = createFixProofServer(store, "webhook-secret", {
    registry,
    approvalToken: "approval-token",
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  return { store, registry, file, server, base: `http://127.0.0.1:${port}` };
}

test("incident routes refuse without the approval token", async () => {
  const { server, base } = await startServer();
  try {
    assert.equal((await fetch(`${base}/incidents/occ-1`)).status, 401);
    assert.equal(
      (await fetch(`${base}/incidents/occ-1`, { headers: { authorization: "Bearer wrong" } })).status,
      401,
    );
    const ok = await fetch(`${base}/incidents/occ-1`, {
      headers: { authorization: "Bearer approval-token" },
    });
    assert.equal(ok.status, 200);
    assert.ok((await ok.text()).includes("PROVEN"));
    const timeline = await fetch(`${base}/incidents/occ-1/timeline?token=approval-token`);
    assert.equal(timeline.status, 200);
    assert.ok((await timeline.text()).includes("Incident timeline"));
  } finally {
    server.close();
  }
});

test("decision endpoint approves once and persists across restart", async () => {
  const { store, file, server, base } = await startServer();
  try {
    const decision = await fetch(`${base}/incidents/occ-1/decision`, {
      method: "POST",
      headers: {
        authorization: "Bearer approval-token",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "decision=approve",
    });
    assert.equal(decision.status, 200);
    assert.ok((await decision.text()).includes("approved"));
    const verified = await store.listPatterns("owner/repo", "verified");
    assert.equal(verified.length, 1);
    const reloaded = new PersistentApprovalRegistry(file);
    assert.equal(reloaded.get("occ-1")?.state, "approved");
  } finally {
    server.close();
  }
});
