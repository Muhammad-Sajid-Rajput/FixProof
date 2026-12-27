import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { excerptLog, GitHubAppClient, type GitHubFetch } from "../src/github/client.ts";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;

test("fetchRunLogs returns failing step and error excerpt", async () => {
  const fakeFetch: GitHubFetch = async (url) => {
    if (url.includes("access_tokens")) {
      return { ok: true, status: 201, async json() { return { token: "t" }; } };
    }
    if (url.endsWith("/jobs")) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            jobs: [
              {
                id: 55,
                name: "build",
                conclusion: "failure",
                steps: [
                  { name: "npm ci", conclusion: "success" },
                  { name: "npm test", conclusion: "failure" },
                ],
              },
            ],
          };
        },
      };
    }
    return {
      ok: true,
      status: 200,
      async json() { return {}; },
      async text() {
        return [
          "2026-12-28T00:00:00.000Z setup ok",
          "2026-12-28T00:00:01.000Z FAIL pricing discount expected 89.99 received 90",
          "2026-12-28T00:00:02.000Z error: 1 test failed",
        ].join("\n");
      },
    };
  };
  const client = new GitHubAppClient("12345", privateKeyPem, fakeFetch);
  const result = await client.fetchRunLogs(99, "owner/repo", "777");
  assert.equal(result.failingCommand, "npm test");
  assert.ok(result.logExcerpt.includes("FAIL pricing discount"));
  assert.ok(!result.logExcerpt.includes("2026-12-28T"), "timestamps stripped");
});

test("excerptLog keeps the tail when no error signal exists", () => {
  const log = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n");
  const excerpt = excerptLog(log, 10);
  assert.ok(excerpt.includes("line 99"));
  assert.ok(!excerpt.includes("line 0\n"));
});
