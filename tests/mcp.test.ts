import assert from "node:assert/strict";
import { test } from "node:test";
import { McpServer, MCP_TOOLS } from "../src/mcp/server.ts";
import { HashingEmbedder } from "../src/memory/retrieval.ts";
import { InMemoryIncidentStore } from "../src/memory/store.ts";
import { fingerprint } from "../src/fingerprint.ts";

async function seededServer(): Promise<McpServer> {
  const store = new InMemoryIncidentStore();
  const log = "FAIL pricing discount expected 89.99 received 90";
  const pattern = await store.upsertPattern({
    repository: "owner/repo",
    fingerprint: fingerprint(log),
    category: "test-assertion",
    rootCause: "discount rounds to whole units",
    embedding: new HashingEmbedder().embed(log),
    seenAt: new Date().toISOString(),
  });
  await store.promotePatternToVerified(pattern.id, {
    verifiedFixSummary: "round to cents, not whole units",
    proofVerdict: "proven",
    humanApproved: true,
  });
  return new McpServer(store);
}

test("initialize and tools/list expose exactly three read-only tools", async () => {
  const server = await seededServer();
  const init = await server.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  assert.equal((init?.result as any).serverInfo.name, "fixproof");
  const list = await server.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const names = (list?.result as any).tools.map((tool: any) => tool.name);
  assert.deepEqual(names, ["search_incidents", "get_verified_fix", "list_patterns"]);
  assert.equal(MCP_TOOLS.length, 3);
});

test("get_verified_fix returns the verified fix for an exact recurrence", async () => {
  const server = await seededServer();
  const response = await server.handle({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: "get_verified_fix",
      arguments: {
        repository: "owner/repo",
        log_excerpt: "FAIL pricing discount expected 89.99 received 90",
      },
    },
  });
  const data = JSON.parse((response?.result as any).content[0].text);
  assert.equal(data.found, true);
  assert.equal(data.verified_fix, "round to cents, not whole units");
});

test("get_verified_fix never guesses for an unknown failure", async () => {
  const server = await seededServer();
  const response = await server.handle({
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: {
      name: "get_verified_fix",
      arguments: { repository: "owner/repo", log_excerpt: "completely different failure xyz" },
    },
  });
  const data = JSON.parse((response?.result as any).content[0].text);
  assert.equal(data.found, false);
});

test("write attempts are refused as unknown tools", async () => {
  const server = await seededServer();
  const response = await server.handle({
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: { name: "promote_pattern", arguments: {} },
  });
  assert.equal((response?.result as any).isError, true);
  assert.ok((response?.result as any).content[0].text.includes("read-only"));
});

test("missing required inputs and invalid trust_level are rejected", async () => {
  const server = await seededServer();
  const missingRepo = await server.handle({
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: { name: "search_incidents", arguments: { log_excerpt: "boom" } },
  });
  assert.equal((missingRepo?.result as any).isError, true);
  assert.match((missingRepo?.result as any).content[0].text, /repository/);

  const badTrust = await server.handle({
    jsonrpc: "2.0",
    id: 7,
    method: "tools/call",
    params: {
      name: "list_patterns",
      arguments: { repository: "owner/repo", trust_level: "magic" },
    },
  });
  assert.equal((badTrust?.result as any).isError, true);
  assert.match((badTrust?.result as any).content[0].text, /trust_level/);
});
