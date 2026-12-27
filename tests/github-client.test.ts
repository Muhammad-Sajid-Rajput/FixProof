import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { createAppJwt, GitHubAppClient, type GitHubFetch } from "../src/github/client.ts";
import type { IncidentResult } from "../src/pipeline.ts";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;

const provenIncident = {
  occurrenceId: "12345678-aaaa-bbbb-cccc-dddddddddddd",
  proof: { card: { verdict: "proven" } },
} as unknown as IncidentResult;

test("app JWT is RS256 with a short expiry", () => {
  const jwt = createAppJwt("12345", privateKeyPem, 1_800_000_000);
  const [header, payload] = jwt.split(".");
  assert.equal(JSON.parse(Buffer.from(header, "base64url").toString()).alg, "RS256");
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
  assert.equal(claims.iss, "12345");
  assert.ok(claims.exp - claims.iat <= 10 * 60);
});

test("draft PR flow creates branch, commit, and draft PR in order", async () => {
  const calls: string[] = [];
  const fakeFetch: GitHubFetch = async (url, init) => {
    calls.push(`${init.method} ${url}`);
    return {
      ok: true,
      status: 201,
      async json() {
        if (url.includes("access_tokens")) return { token: "install-token" };
        if (url.endsWith("/pulls")) return { html_url: "https://github.com/owner/repo/pull/7" };
        return {};
      },
    };
  };
  const client = new GitHubAppClient("12345", privateKeyPem, fakeFetch);
  const result = await client.createDraftPullRequest({
    installationId: 99,
    repository: "owner/repo",
    baseBranch: "main",
    baseSha: "abc123",
    patch: { path: "src/pricing.ts", content: "fixed", summary: "round to cents" },
    incident: provenIncident,
    state: "approved",
    proofCardMarkdown: "proof card",
  });
  assert.equal(result.url, "https://github.com/owner/repo/pull/7");
  assert.equal(calls.length, 4);
  assert.ok(calls[1].includes("/git/refs"));
  assert.ok(calls[2].includes("/contents/src/pricing.ts"));
  assert.ok(calls[3].endsWith("/pulls"));
});

test("draft PR is refused before approval without any API call", async () => {
  let calls = 0;
  const fakeFetch: GitHubFetch = async () => {
    calls++;
    return { ok: true, status: 200, async json() { return {}; } };
  };
  const client = new GitHubAppClient("12345", privateKeyPem, fakeFetch);
  await assert.rejects(
    client.createDraftPullRequest({
      installationId: 99,
      repository: "owner/repo",
      baseBranch: "main",
      baseSha: "abc123",
      patch: { path: "src/pricing.ts", content: "fixed", summary: "x" },
      incident: provenIncident,
      state: "awaiting-approval",
      proofCardMarkdown: "proof card",
    }),
    /not approved/,
  );
  assert.equal(calls, 0);
});
