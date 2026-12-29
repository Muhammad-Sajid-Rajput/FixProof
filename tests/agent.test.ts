import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DiagnosisAgent,
  validateDiagnosis,
  type ModelClient,
  type ModelResponse,
} from "../src/agent/agent.ts";
import { RepositoryTools } from "../src/agent/tools.ts";

function scriptedModel(responses: ModelResponse[]): ModelClient {
  let index = 0;
  return {
    name: "scripted",
    async complete() {
      const response = responses[Math.min(index, responses.length - 1)];
      index++;
      return response;
    },
  };
}

const tools = {
  async readFile(path: string) {
    return `contents of ${path}`;
  },
  async searchCode() {
    return "src/api/users.ts:14: getSessionUser";
  },
  async retrieveMemory() {
    return "no similar past incidents found";
  },
};

const submit = (args: Record<string, unknown>): ModelResponse => ({
  toolCalls: [{ id: "1", name: "submit_diagnosis", arguments: args }],
  usage: { inputTokens: 100, outputTokens: 50 },
});

test("agent investigates with tools then submits a structured diagnosis", async () => {
  const model = scriptedModel([
    {
      toolCalls: [{ id: "a", name: "search_code", arguments: { query: "getSessionUser" } }],
      usage: { inputTokens: 100, outputTokens: 20 },
    },
    submit({
      category: "type-error",
      confidence: 0.9,
      rootCause: "renamed export",
      evidence: ["error TS2305", "src/api/users.ts:14"],
      patch: { path: "src/api/users.ts", content: "fixed", summary: "update import" },
    }),
  ]);
  const agent = new DiagnosisAgent(model, tools);
  const result = await agent.diagnose("error TS2305", "npm test");
  assert.equal(result.diagnosis.category, "type-error");
  assert.equal(result.patch?.path, "src/api/users.ts");
  assert.equal(result.steps, 2);
  assert.equal(result.usage.inputTokens, 200);
});

test("agent that never submits fails at the step budget", async () => {
  const model = scriptedModel([
    {
      toolCalls: [{ id: "a", name: "search_code", arguments: { query: "x" } }],
      usage: { inputTokens: 10, outputTokens: 10 },
    },
  ]);
  const agent = new DiagnosisAgent(model, tools, {
    maxSteps: 3,
    maxToolCalls: 12,
    maxTotalTokens: 60_000,
    timeoutMs: 120_000,
  });
  await assert.rejects(agent.diagnose("log", "npm test"), /step budget/);
});

test("token budget is enforced", async () => {
  const model = scriptedModel([
    {
      toolCalls: [{ id: "a", name: "search_code", arguments: { query: "x" } }],
      usage: { inputTokens: 999_999, outputTokens: 10 },
    },
  ]);
  const agent = new DiagnosisAgent(model, tools);
  await assert.rejects(agent.diagnose("log", "npm test"), /token budget/);
});

test("invalid category, empty evidence, and workflow patches are refused", () => {
  assert.throws(
    () =>
      validateDiagnosis({
        category: "vibes",
        confidence: 0.5,
        rootCause: "x",
        evidence: ["y"],
      }),
    /invalid diagnosis category/,
  );
  assert.throws(
    () =>
      validateDiagnosis({
        category: "type-error",
        confidence: 0.5,
        rootCause: "x",
        evidence: [],
      }),
    /evidence/,
  );
  assert.throws(
    () =>
      validateDiagnosis({
        category: "type-error",
        confidence: 0.5,
        rootCause: "x",
        evidence: ["y"],
        patch: { path: ".github/workflows/ci.yml", content: "x", summary: "y" },
      }),
    /may not modify/,
  );
  assert.throws(
    () =>
      validateDiagnosis({
        category: "type-error",
        confidence: 0.5,
        rootCause: "x",
        evidence: ["y"],
        patch: { path: "../outside.ts", content: "x", summary: "y" },
      }),
    /escapes/,
  );
});

test("repository tools confine paths and search real files", async () => {
  const repoTools = new RepositoryTools("fixtures/pricing-discount");
  const content = await repoTools.readFile("src/pricing.ts");
  assert.ok(content.includes("applyDiscount"));
  const sliced = await repoTools.readFile("src/pricing.ts", 1, 2);
  assert.equal(sliced.split("\n").length, 2);
  await assert.rejects(repoTools.readFile("../../package.json"), /escapes/);
  await assert.rejects(repoTools.readFile(".env"), /secret file/);
  await assert.rejects(repoTools.readFile(".env.production"), /secret file/);
  const hits = await repoTools.searchCode("applyDiscount");
  assert.ok(hits.includes("pricing"));
});

test("validateDiagnosis refuses Windows workflow paths and drive-letter escapes", () => {
  assert.throws(
    () =>
      validateDiagnosis({
        category: "type-error",
        confidence: 0.5,
        rootCause: "x",
        evidence: ["y"],
        patch: { path: ".github\\workflows\\ci.yml", content: "x", summary: "y" },
      }),
    /may not modify/,
  );
  assert.throws(
    () =>
      validateDiagnosis({
        category: "type-error",
        confidence: 0.5,
        rootCause: "x",
        evidence: ["y"],
        patch: { path: "C:\\Windows\\win.ini", content: "x", summary: "y" },
      }),
    /escapes/,
  );
});
