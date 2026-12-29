import assert from "node:assert/strict";
import { test } from "node:test";
import { AGENT_TOOLS } from "../src/agent/agent.ts";
import { estimateCostUsd } from "../src/agent/cost.ts";
import {
  GeminiClient,
  OpenAiCompatibleClient,
  createModelClientFromEnv,
  type FetchLike,
} from "../src/agent/providers.ts";

test("gemini adapter maps tool calls and usage", async () => {
  let seenBody = "";
  const fakeFetch: FetchLike = async (_url, init) => {
    seenBody = init.body;
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          candidates: [
            {
              content: {
                parts: [
                  {
                    functionCall: {
                      name: "submit_diagnosis",
                      args: { category: "type-error", confidence: 0.9 },
                    },
                    thoughtSignature: "sig-123",
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 40 },
        };
      },
    };
  };
  const client = new GeminiClient("test-key", "gemini-3.5-flash-lite", fakeFetch);
  const response = await client.complete(
    [{ role: "user", content: "log" }],
    AGENT_TOOLS,
  );
  assert.equal(response.toolCalls?.[0].name, "submit_diagnosis");
  assert.equal(response.toolCalls?.[0].providerData?.thoughtSignature, "sig-123");
  assert.equal(response.usage.inputTokens, 120);
  assert.ok(seenBody.includes("functionDeclarations"));
  assert.ok(!seenBody.includes("test-key"), "key never rides in the body");
});

test("openai-compatible adapter maps tool calls and usage", async () => {
  const fakeFetch: FetchLike = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  id: "call-1",
                  function: {
                    name: "search_code",
                    arguments: JSON.stringify({ query: "getSessionUser" }),
                  },
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 90, completion_tokens: 30 },
      };
    },
  });
  const client = new OpenAiCompatibleClient("test-key", "gpt-4o-mini", "https://api.openai.com/v1", fakeFetch);
  const response = await client.complete([{ role: "user", content: "log" }], AGENT_TOOLS);
  assert.equal(response.toolCalls?.[0].arguments.query, "getSessionUser");
  assert.equal(response.usage.outputTokens, 30);
});

test("provider selection fails clearly without a key", () => {
  assert.throws(() => createModelClientFromEnv({}), /GEMINI_API_KEY/);
  assert.throws(
    () => createModelClientFromEnv({ FIXPROOF_PROVIDER: "openai" }),
    /OPENAI_API_KEY/,
  );
  const client = createModelClientFromEnv({ GEMINI_API_KEY: "x" });
  assert.equal(client.name, "gemini-3.5-flash-lite");
});

test("cost estimation uses the price table and env overrides", () => {
  const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000 };
  assert.ok(Math.abs(estimateCostUsd("gemini-3.5-flash-lite", usage, {}) - 2.8) < 1e-9);
  assert.equal(
    estimateCostUsd("unknown-model", usage, {
      FIXPROOF_PRICE_INPUT_PER_MTOK: "1",
      FIXPROOF_PRICE_OUTPUT_PER_MTOK: "2",
    }),
    3,
  );
});

test("gemini adapter echoes thought signatures back on the next turn", async () => {
  let seenBody = "";
  const fakeFetch: FetchLike = async (_url, init) => {
    seenBody = init.body;
    return {
      ok: true,
      status: 200,
      async json() {
        return { candidates: [{ content: { parts: [{ text: "ok" }] } }], usageMetadata: {} };
      },
    };
  };
  const client = new GeminiClient("test-key", "gemini-3.5-flash-lite", fakeFetch);
  await client.complete(
    [
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "gemini-0",
            name: "search_code",
            arguments: { query: "x" },
            providerData: { thoughtSignature: "sig-123" },
          },
        ],
      },
      { role: "tool", content: "result", toolCallId: "gemini-0", toolName: "search_code" },
    ],
    AGENT_TOOLS,
  );
  assert.ok(seenBody.includes("thoughtSignature"));
  assert.ok(seenBody.includes("sig-123"));
});

test("openai-compatible adapter surfaces malformed tool JSON clearly", async () => {
  const fakeFetch: FetchLike = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  id: "call-1",
                  function: { name: "read_file", arguments: "{not-json" },
                },
              ],
            },
          },
        ],
        usage: {},
      };
    },
  });
  const client = new OpenAiCompatibleClient("test-key", "gpt-4o-mini", "https://api.openai.com/v1", fakeFetch);
  await assert.rejects(
    client.complete([{ role: "user", content: "log" }], AGENT_TOOLS),
    /invalid JSON arguments/,
  );
});
