import assert from "node:assert/strict";
import { test } from "node:test";
import { runAgentEvaluation } from "../src/agent/evaluate.ts";
import type { ModelClient } from "../src/agent/agent.ts";
import type { EvalCase } from "../src/types.ts";

const cases: EvalCase[] = [
  {
    id: "t-1",
    title: "type error",
    failingCommand: "npm test",
    logExcerpt: "error TS2305",
    groundTruth: { category: "type-error", rootCause: "x", files: [], fixSummary: "y" },
    verification: { targetedTests: [], regressionTests: [] },
  },
  {
    id: "t-2",
    title: "lint",
    failingCommand: "npm run lint",
    logExcerpt: "eslint no-unused-vars",
    groundTruth: { category: "lint", rootCause: "x", files: [], fixSummary: "y" },
    verification: { targetedTests: [], regressionTests: [] },
  },
];

const tools = {
  async readFile() {
    return "";
  },
  async searchCode() {
    return "no matches";
  },
  async retrieveMemory() {
    return "none";
  },
};

test("evaluation compares agent to baseline and measures cost", async () => {
  let call = 0;
  const model: ModelClient = {
    name: "gemini-3.5-flash-lite",
    async complete() {
      call++;
      return {
        toolCalls: [
          {
            id: "1",
            name: "submit_diagnosis",
            arguments: {
              category: call === 1 ? "type-error" : "lint",
              confidence: 0.9,
              rootCause: "scripted",
              evidence: ["log line"],
            },
          },
        ],
        usage: { inputTokens: 1000, outputTokens: 100 },
      };
    },
  };
  const result = await runAgentEvaluation(cases, model, tools);
  assert.equal(result.agent.rootCauseAccuracy, 1);
  assert.ok(result.totalCostUsd > 0);
  assert.ok(result.costPerIncidentUsd > 0);
  assert.equal(result.failures.length, 0);
});

test("agent errors count as wrong answers, not crashes", async () => {
  const model: ModelClient = {
    name: "gemini-3.5-flash-lite",
    async complete() {
      throw new Error("provider down");
    },
  };
  const result = await runAgentEvaluation(cases, model, tools);
  assert.equal(result.agent.rootCauseAccuracy, 0);
  assert.equal(result.failures.length, 2);
  assert.equal(result.beatsBaseline, false);
});
