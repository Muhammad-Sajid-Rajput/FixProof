import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { ModelClient } from "../src/agent/agent.ts";
import { ApprovalRegistry } from "../src/github/approval.ts";
import { processWorkflowRunIncident, type WorkerDeps } from "../src/github/worker.ts";
import type { WorkflowRunEvent } from "../src/github/webhook.ts";
import { InMemoryIncidentStore } from "../src/memory/store.ts";

const event: WorkflowRunEvent = {
  action: "completed",
  workflow_run: {
    id: 4242,
    name: "CI",
    head_sha: "abc123",
    head_branch: "main",
    status: "completed",
    conclusion: "failure",
    html_url: "https://github.com/owner/repo/actions/runs/4242",
  },
  repository: { full_name: "owner/repo" },
  installation: { id: 99 },
};

const logExcerpt =
  "FAIL tests/pricing.test.ts\nAssertionError: expected 89.99 received 90";

const correctPatch = {
  path: "src/pricing.ts",
  content: readFileSync("fixtures/pricing-discount/src/pricing.ts", "utf8").replace(
    "return Math.round(price * (1 - percent / 100));",
    "return Math.round(price * (1 - percent / 100) * 100) / 100;",
  ),
  summary: "round to cents, not whole units",
};

function scriptedModel(patch: typeof correctPatch | undefined): ModelClient {
  return {
    name: "scripted",
    async complete() {
      return {
        toolCalls: [
          {
            id: "1",
            name: "submit_diagnosis",
            arguments: {
              category: "test-assertion",
              confidence: 0.9,
              rootCause: "discount rounds to whole units",
              evidence: ["expected 89.99 received 90"],
              ...(patch ? { patch } : {}),
            },
          },
        ],
        usage: { inputTokens: 100, outputTokens: 20 },
      };
    },
  };
}

function makeDeps(model: ModelClient) {
  const store = new InMemoryIncidentStore();
  const registry = new ApprovalRegistry();
  let cleanedUp = false;
  const deps: WorkerDeps = {
    store,
    registry,
    async checkout() {
      return {
        dir: "fixtures/pricing-discount",
        cleanup() {
          cleanedUp = true;
        },
      };
    },
    createModelClient: () => model,
  };
  return { store, registry, deps, wasCleanedUp: () => cleanedUp };
}

test("proven patch registers an approval entry with PR routing fields", async () => {
  const { registry, deps, wasCleanedUp } = makeDeps(scriptedModel(correctPatch));
  const result = await processWorkflowRunIncident(event, logExcerpt, "npm test", deps);
  assert.equal(result.state, "awaiting-approval");
  assert.equal(result.registered, true);
  assert.equal(result.incident?.proof?.card.verdict, "proven");
  const entry = registry.get(result.occurrenceId ?? "");
  assert.ok(entry);
  assert.equal(entry.installationId, 99);
  assert.equal(entry.baseBranch, "main");
  assert.equal(entry.baseSha, "abc123");
  assert.equal(entry.workflowName, "CI");
  assert.equal(entry.failingCommand, "npm test");
  assert.equal(wasCleanedUp(), true);
});

test("no patch registers nothing and records the honest stop", async () => {
  const { registry, deps, wasCleanedUp } = makeDeps(scriptedModel(undefined));
  const result = await processWorkflowRunIncident(event, logExcerpt, "npm test", deps);
  assert.equal(result.state, "no-patch-proposed");
  assert.equal(result.registered, false);
  assert.equal(registry.list().length, 0);
  assert.equal(wasCleanedUp(), true);
});

test("agent failure falls back to rules honestly with no registry entry", async () => {
  const failingModel: ModelClient = {
    name: "scripted",
    async complete() {
      throw new Error("Gemini request failed with status 429: quota exceeded");
    },
  };
  const { registry, deps } = makeDeps(failingModel);
  const result = await processWorkflowRunIncident(event, logExcerpt, "npm test", deps);
  assert.equal(result.state, "no-patch-proposed");
  assert.equal(result.registered, false);
  assert.equal(result.source, "rules");
  assert.equal(result.diagnosis?.category, "test-assertion");
  assert.match(result.agentError ?? "", /429/);
  assert.equal(registry.list().length, 0);
});

test("falls back to repository default_branch when head_branch is omitted", async () => {
  const { registry, deps } = makeDeps(scriptedModel(correctPatch));
  const noHeadBranch: WorkflowRunEvent = {
    ...event,
    workflow_run: { ...event.workflow_run, head_branch: undefined },
    repository: { full_name: "owner/repo", default_branch: "develop" },
  };
  const result = await processWorkflowRunIncident(noHeadBranch, logExcerpt, "npm test", deps);
  assert.equal(result.registered, true);
  assert.equal(registry.get(result.occurrenceId ?? "")?.baseBranch, "develop");
});

test("check notification created with clean proof card link when configured", async () => {
  const { deps } = makeDeps(scriptedModel(correctPatch));
  let seen: any;
  deps.publicBaseUrl = "https://fixproof.example/";
  deps.notifyCheck = async (options) => { seen = options; };
  const result = await processWorkflowRunIncident(event, logExcerpt, "npm test", deps);
  assert.equal(result.checkNotification, "created");
  assert.equal(seen.headSha, "abc123");
  assert.equal(seen.detailsUrl, `https://fixproof.example/incidents/${result.occurrenceId}`);
  assert.ok(!seen.detailsUrl.includes("token"));
  assert.match(seen.summary, /test-assertion/);
  assert.match(seen.summary, /Reproduced before patch: pass/);
});

test("check notification skipped without public base url, incident still registers", async () => {
  const { registry, deps } = makeDeps(scriptedModel(correctPatch));
  const logs: string[] = [];
  deps.log = (message) => logs.push(message);
  deps.notifyCheck = async () => { throw new Error("must not be called"); };
  const result = await processWorkflowRunIncident(event, logExcerpt, "npm test", deps);
  assert.equal(result.registered, true);
  assert.equal(result.checkNotification, "skipped");
  assert.ok(registry.get(result.occurrenceId ?? ""));
  assert.equal(logs.length, 1);
});

test("check notification failure is logged scrubbed and incident still registers", async () => {
  const { registry, deps } = makeDeps(scriptedModel(correctPatch));
  const logs: string[] = [];
  deps.log = (message) => logs.push(message);
  deps.publicBaseUrl = "https://fixproof.example";
  deps.notifyCheck = async () => { throw new Error("403 Resource not accessible by integration"); };
  const result = await processWorkflowRunIncident(event, logExcerpt, "npm test", deps);
  assert.equal(result.registered, true);
  assert.equal(result.checkNotification, "failed");
  assert.ok(registry.get(result.occurrenceId ?? ""));
  assert.match(logs[0], /check notification failed/);
});
