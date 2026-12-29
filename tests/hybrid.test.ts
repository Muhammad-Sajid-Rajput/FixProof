import assert from "node:assert/strict";
import { test } from "node:test";
import { DiagnosisAgent, type ModelClient } from "../src/agent/agent.ts";
import { hybridDiagnose } from "../src/agent/hybrid.ts";

const tools = {
  async readFile() { return ""; },
  async searchCode() { return "no matches"; },
  async retrieveMemory() { return "none"; },
};

test("confident rules answer without calling the model", async () => {
  let calls = 0;
  const model: ModelClient = {
    name: "scripted",
    async complete() {
      calls++;
      throw new Error("model should not be called");
    },
  };
  const result = await hybridDiagnose(
    {
      logExcerpt: "src/api/users.ts:14:10 - error TS2305: Module has no exported member 'getSessionUser'.",
      failingCommand: "npm test",
    },
    new DiagnosisAgent(model, tools),
  );
  assert.equal(result.source, "rules");
  assert.equal(result.diagnosis.category, "type-error");
  assert.equal(calls, 0);
});

test("ambiguous cases go to the agent", async () => {
  const model: ModelClient = {
    name: "scripted",
    async complete() {
      return {
        toolCalls: [
          {
            id: "1",
            name: "submit_diagnosis",
            arguments: {
              category: "environment",
              confidence: 0.85,
              rootCause: "port already in use",
              evidence: ["EADDRINUSE"],
            },
          },
        ],
        usage: { inputTokens: 100, outputTokens: 20 },
      };
    },
  };
  const result = await hybridDiagnose(
    { logExcerpt: "listen EADDRINUSE: address already in use :::3000", failingCommand: "npm test" },
    new DiagnosisAgent(model, tools),
  );
  assert.equal(result.source, "agent");
  assert.equal(result.diagnosis.category, "environment");
});

test("agent failure falls back to the rules diagnosis and reports the error", async () => {
  const model: ModelClient = {
    name: "scripted",
    async complete() {
      throw new Error("Gemini request failed with status 429: quota exceeded");
    },
  };
  const result = await hybridDiagnose(
    {
      logExcerpt: "FAIL tests/db.test.ts\n  Error: connect ECONNREFUSED 127.0.0.1:5432",
      failingCommand: "npm test",
    },
    new DiagnosisAgent(model, tools),
  );
  assert.equal(result.source, "rules");
  assert.equal(result.diagnosis.category, "environment");
  assert.match(result.agentError ?? "", /429/);
});

test("agent failure with no rules diagnosis still propagates", async () => {
  const model: ModelClient = {
    name: "scripted",
    async complete() {
      throw new Error("provider down");
    },
  };
  await assert.rejects(
    hybridDiagnose(
      { logExcerpt: "listen EADDRINUSE: address already in use :::3000", failingCommand: "npm test" },
      new DiagnosisAgent(model, tools),
    ),
    /provider down/,
  );
});

test("requirePatch runs the agent for a patch but keeps the rules diagnosis", async () => {
  const model: ModelClient = {
    name: "scripted",
    async complete() {
      return {
        toolCalls: [
          {
            id: "1",
            name: "submit_diagnosis",
            arguments: {
              category: "runtime-error",
              confidence: 0.7,
              rootCause: "agent view",
              evidence: ["TS2305"],
              patch: { path: "src/api/users.ts", content: "export {};\n", summary: "add export" },
            },
          },
        ],
        usage: { inputTokens: 50, outputTokens: 10 },
      };
    },
  };
  const result = await hybridDiagnose(
    {
      logExcerpt: "src/api/users.ts:14:10 - error TS2305: Module has no exported member 'getSessionUser'.",
      failingCommand: "npm test",
    },
    new DiagnosisAgent(model, tools),
    { requirePatch: true },
  );
  assert.equal(result.source, "rules");
  assert.equal(result.diagnosis.category, "type-error");
  assert.equal(result.patch?.path, "src/api/users.ts");
});

test("agent patch is returned on the ambiguous path too", async () => {
  const model: ModelClient = {
    name: "scripted",
    async complete() {
      return {
        toolCalls: [
          {
            id: "1",
            name: "submit_diagnosis",
            arguments: {
              category: "environment",
              confidence: 0.85,
              rootCause: "port already in use",
              evidence: ["EADDRINUSE"],
              patch: { path: "src/server.ts", content: "export {};\n", summary: "use env port" },
            },
          },
        ],
        usage: { inputTokens: 50, outputTokens: 10 },
      };
    },
  };
  const result = await hybridDiagnose(
    { logExcerpt: "listen EADDRINUSE: address already in use :::3000", failingCommand: "npm test" },
    new DiagnosisAgent(model, tools),
    { requirePatch: true },
  );
  assert.equal(result.source, "agent");
  assert.equal(result.patch?.summary, "use env port");
});
