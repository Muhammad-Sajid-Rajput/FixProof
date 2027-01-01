import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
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
    const timeline = await fetch(`${base}/incidents/occ-1/timeline?token=approval-token`, {
      redirect: "manual",
    });
    assert.equal(timeline.status, 302);
    assert.equal(timeline.headers.get("location"), "/incidents/occ-1/timeline");
    const cookie = timeline.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie?.startsWith("fixproof_session="));
    const timelinePage = await fetch(`${base}/incidents/occ-1/timeline`, {
      headers: { cookie: cookie! },
    });
    assert.equal(timelinePage.status, 200);
    assert.ok((await timelinePage.text()).includes("Incident timeline"));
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

test("browser session cookie from ?token= authorizes subsequent POST decision", async () => {
  let prOpened = false;
  const store = new InMemoryIncidentStore();
  const pattern = await store.upsertPattern({
    repository: "owner/repo",
    fingerprint: "fp-cookie",
    category: "test-assertion",
    rootCause: "rounding",
    embedding: [0.1],
    seenAt: new Date().toISOString(),
  });
  const incident = {
    state: "awaiting-approval",
    occurrenceId: "occ-cookie",
    patternId: pattern.id,
    diagnosis: { category: "test-assertion", summary: "rounding", confidence: 0.9, evidence: [] },
    proof: {
      card: { verdict: "proven", reproducedBefore: true, targetedPassAfter: true, regressionPassAfter: true },
      executionMode: "local-process",
    },
  } as unknown as IncidentResult;
  const registry = new PersistentApprovalRegistry(
    join(mkdtempSync(join(tmpdir(), "fixproof-cookie-")), "registry.json"),
  );
  registry.add({
    repository: "owner/repo",
    incident,
    patch: { path: "src/pricing.ts", content: "fixed", summary: "round to cents" },
    state: "awaiting-approval",
  });
  const server = createFixProofServer(store, "webhook-secret", {
    registry,
    approvalToken: "approval-token",
    async onApproved() {
      prOpened = true;
      return { url: "https://github.com/owner/repo/pull/42", branch: "fixproof/occ-cook" };
    },
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const page = await fetch(`${base}/incidents/occ-cookie?token=approval-token`, {
      redirect: "manual",
    });
    assert.equal(page.status, 302);
    const location = page.headers.get("location");
    assert.equal(location, "/incidents/occ-cookie");
    assert.ok(!location?.includes("approval-token"));
    const setCookie = page.headers.get("set-cookie") ?? "";
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Lax/);
    assert.match(setCookie, /Path=\//);
    assert.match(setCookie, /Max-Age=604800/);
    assert.ok(!setCookie.includes("Secure"), "no Secure over plain http");
    const cookie = setCookie.split(";")[0];
    assert.ok(cookie?.startsWith("fixproof_session="));

    const cleanPage = await fetch(`${base}/incidents/occ-cookie`, {
      headers: { cookie: cookie! },
    });
    assert.equal(cleanPage.status, 200);
    assert.ok((await cleanPage.text()).includes("PROVEN"));

    const post = await fetch(`${base}/incidents/occ-cookie/decision`, {
      method: "POST",
      headers: {
        cookie: cookie!,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "decision=approve",
    });
    assert.equal(post.status, 200);
    const html = await post.text();
    assert.ok(html.includes("Draft PR opened"));
    assert.equal(prOpened, true);
  } finally {
    server.close();
  }
});

test("cookie login: invalid token refused without cookie, list redirects, Secure behind https", async () => {
  const { server, base } = await startServer();
  try {
    const invalid = await fetch(`${base}/incidents?token=wrong`, { redirect: "manual" });
    assert.equal(invalid.status, 401);
    assert.equal(invalid.headers.get("set-cookie"), null);

    assert.equal((await fetch(`${base}/incidents`, { redirect: "manual" })).status, 401);

    const list = await fetch(`${base}/incidents?token=approval-token`, {
      redirect: "manual",
      headers: { "x-forwarded-proto": "https" },
    });
    assert.equal(list.status, 302);
    assert.equal(list.headers.get("location"), "/incidents");
    assert.match(list.headers.get("set-cookie") ?? "", /; Secure/);
    const cookie = list.headers.get("set-cookie")?.split(";")[0];
    const cleanList = await fetch(`${base}/incidents`, { headers: { cookie: cookie! } });
    assert.equal(cleanList.status, 200);
    const html = await cleanList.text();
    assert.ok(html.includes("/incidents/occ-1"));
    assert.ok(!html.includes("approval-token"), "links must not embed the token");

    const crossOrigin = await fetch(`${base}/incidents/occ-1/decision`, {
      method: "POST",
      headers: {
        cookie: cookie!,
        origin: "https://evil.example",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "decision=approve",
    });
    assert.equal(crossOrigin.status, 403);
  } finally {
    server.close();
  }
});

test("onIncident fires once for a recorded failure, never for duplicates or ignored events", async () => {
  const store = new InMemoryIncidentStore();
  const calls: Array<{ repo: string; log: string; command: string }> = [];
  const server = createFixProofServer(store, "webhook-secret", {
    async onIncident(event, logExcerpt, failingCommand) {
      calls.push({ repo: event.repository.full_name, log: logExcerpt, command: failingCommand });
    },
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const url = `http://127.0.0.1:${port}/webhooks/github`;
  const payload = (conclusion: string) =>
    JSON.stringify({
      action: "completed",
      workflow_run: {
        id: 777,
        name: "CI",
        head_sha: "abc123",
        head_branch: "main",
        status: "completed",
        conclusion,
        html_url: "https://github.com/owner/repo/actions/runs/777",
      },
      repository: { full_name: "owner/repo" },
      installation: { id: 99 },
      log_excerpt: "FAIL tests/pricing.test.ts expected 89.99 received 90",
      failing_command: "npm test",
    });
  const post = async (body: string, delivery: string) => {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "x-github-event": "workflow_run",
        "x-github-delivery": delivery,
        "x-hub-signature-256": `sha256=${createHmac("sha256", "webhook-secret").update(body).digest("hex")}`,
      },
      body,
    });
    assert.equal(response.status, 200);
    return (await response.json()) as { status: string };
  };
  try {
    assert.equal((await post(payload("failure"), "delivery-1")).status, "recorded");
    // Same run redelivered under a new delivery id: store duplicate.
    assert.equal((await post(payload("failure"), "delivery-2")).status, "duplicate");
    // Ignored conclusion never reaches the worker.
    assert.equal((await post(payload("success"), "delivery-3")).status, "ignored");
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].repo, "owner/repo");
    assert.equal(calls[0].command, "npm test");
    assert.match(calls[0].log, /pricing/);
  } finally {
    server.close();
  }
});

test("worker errors do not crash the server or change the webhook response", async () => {
  const store = new InMemoryIncidentStore();
  const server = createFixProofServer(store, "webhook-secret", {
    async onIncident() {
      throw new Error("worker exploded");
    },
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const body = JSON.stringify({
    action: "completed",
    workflow_run: {
      id: 888,
      name: "CI",
      head_sha: "abc123",
      status: "completed",
      conclusion: "failure",
      html_url: "https://github.com/owner/repo/actions/runs/888",
    },
    repository: { full_name: "owner/repo" },
    installation: { id: 99 },
    log_excerpt: "error TS2305",
    failing_command: "npm test",
  });
  try {
    const response = await fetch(`http://127.0.0.1:${port}/webhooks/github`, {
      method: "POST",
      headers: {
        "x-github-event": "workflow_run",
        "x-hub-signature-256": `sha256=${createHmac("sha256", "webhook-secret").update(body).digest("hex")}`,
      },
      body,
    });
    assert.equal(response.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(health.status, 200);
  } finally {
    server.close();
  }
});

test("GET /incidents requires approval token and lists registered incidents", async () => {
  const { server, base } = await startServer();
  try {
    assert.equal((await fetch(`${base}/incidents`)).status, 401);
    const list = await fetch(`${base}/incidents`, {
      headers: { authorization: "Bearer approval-token" },
    });
    assert.equal(list.status, 200);
    const html = await list.text();
    assert.ok(html.includes("/incidents/occ-1"));
    assert.ok(html.includes("owner/repo"));
  } finally {
    server.close();
  }
});

test("fetchRunLogs is not called for passing workflow runs", async () => {
  const store = new InMemoryIncidentStore();
  let fetchLogsCalls = 0;
  const server = createFixProofServer(store, "webhook-secret", {
    async fetchRunLogs() {
      fetchLogsCalls++;
      return { logExcerpt: "ok", failingCommand: "npm test" };
    },
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const body = JSON.stringify({
    action: "completed",
    workflow_run: {
      id: 999,
      name: "CI",
      head_sha: "abc123",
      status: "completed",
      conclusion: "success",
      html_url: "https://github.com/owner/repo/actions/runs/999",
    },
    repository: { full_name: "owner/repo" },
    installation: { id: 99 },
  });
  try {
    const response = await fetch(`http://127.0.0.1:${port}/webhooks/github`, {
      method: "POST",
      headers: {
        "x-github-event": "workflow_run",
        "x-hub-signature-256": `sha256=${createHmac("sha256", "webhook-secret").update(body).digest("hex")}`,
      },
      body,
    });
    assert.equal(response.status, 200);
    assert.equal(fetchLogsCalls, 0);
  } finally {
    server.close();
  }
});
