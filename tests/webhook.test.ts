import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import {
  ingestWorkflowRun,
  verifyWebhookSignature,
  type WorkflowRunEvent,
} from "../src/github/webhook.ts";
import { createFixProofServer } from "../src/github/server.ts";
import { InMemoryIncidentStore } from "../src/memory/store.ts";

const secret = "test-webhook-secret";

function sign(body: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

const failureEvent: WorkflowRunEvent = {
  action: "completed",
  workflow_run: {
    id: 12345,
    name: "CI",
    head_sha: "abc123",
    status: "completed",
    conclusion: "failure",
    html_url: "https://github.com/owner/repo/actions/runs/12345",
  },
  repository: { full_name: "owner/repo" },
  installation: { id: 99 },
};

test("signature verification accepts valid and refuses invalid", () => {
  const body = JSON.stringify(failureEvent);
  assert.equal(verifyWebhookSignature(body, sign(body), secret), true);
  assert.equal(verifyWebhookSignature(body, sign(body), "wrong-secret"), false);
  assert.equal(verifyWebhookSignature(body, undefined, secret), false);
  assert.equal(verifyWebhookSignature(`${body} `, sign(body), secret), false);
});

test("failed workflow runs are recorded once, redelivery is a duplicate", async () => {
  const store = new InMemoryIncidentStore();
  const first = await ingestWorkflowRun(failureEvent, "error TS2305", "npm test", store);
  const again = await ingestWorkflowRun(failureEvent, "error TS2305", "npm test", store);
  assert.equal(first.status, "recorded");
  assert.equal(again.status, "duplicate");
  assert.equal(first.occurrenceId, again.occurrenceId);
});

test("webhook log ingestion scrubs token-shaped secrets", async () => {
  const store = new InMemoryIncidentStore();
  const result = await ingestWorkflowRun(
    failureEvent,
    "Error with token ghp_1234567890abcdef1234567890 and Bearer secretToken12345",
    "npm test",
    store,
  );
  assert.equal(result.status, "recorded");
  const patterns = await store.listPatterns("owner/repo");
  assert.equal(patterns.length, 0);
});

test("successful and non-completed runs are ignored", async () => {
  const store = new InMemoryIncidentStore();
  const success = {
    ...failureEvent,
    workflow_run: { ...failureEvent.workflow_run, conclusion: "success" },
  };
  assert.equal((await ingestWorkflowRun(success, "log", "npm test", store)).status, "ignored");
  const requested = { ...failureEvent, action: "requested" };
  assert.equal((await ingestWorkflowRun(requested, "log", "npm test", store)).status, "ignored");
});

test("server refuses unsigned webhooks and records signed failures", async () => {
  const store = new InMemoryIncidentStore();
  const server = createFixProofServer(store, secret);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as { port: number };
  const url = `http://127.0.0.1:${address.port}/webhooks/github`;
  const body = JSON.stringify({
    ...failureEvent,
    log_excerpt: "error TS2305",
    failing_command: "npm test",
  });
  try {
    const unsigned = await fetch(url, {
      method: "POST",
      headers: { "x-github-event": "workflow_run" },
      body,
    });
    assert.equal(unsigned.status, 401);

    const signed = await fetch(url, {
      method: "POST",
      headers: {
        "x-github-event": "workflow_run",
        "x-hub-signature-256": sign(body),
      },
      body,
    });
    assert.equal(signed.status, 200);
    const result = (await signed.json()) as { status: string };
    assert.equal(result.status, "recorded");
  } finally {
    server.close();
  }
});
