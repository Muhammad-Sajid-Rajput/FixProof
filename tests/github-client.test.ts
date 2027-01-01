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

test("draft PR flow creates branch, fetches file sha, commits, and opens draft PR", async () => {
  const calls: string[] = [];
  let putBody = "";
  const fakeFetch: GitHubFetch = async (url, init) => {
    calls.push(`${init.method} ${url}`);
    if (init.method === "PUT") putBody = init.body ?? "";
    return {
      ok: true,
      status: 201,
      async json() {
        if (url.includes("access_tokens")) return { token: "install-token" };
        if (init.method === "GET" && url.includes("/contents/")) return { sha: "existing-blob-sha" };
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
  assert.equal(calls.length, 5);
  assert.ok(calls[1].includes("/git/refs"));
  assert.ok(calls[2].startsWith("GET ") && calls[2].includes("/contents/src/pricing.ts"));
  assert.ok(calls[3].startsWith("PUT ") && calls[3].includes("/contents/src/pricing.ts"));
  assert.ok(putBody.includes("existing-blob-sha"));
  assert.ok(calls[4].endsWith("/pulls"));
});

test("draft PR refuses workflow patch paths before any API call", async () => {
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
      patch: { path: ".github/workflows/ci.yml", content: "fixed", summary: "x" },
      incident: provenIncident,
      state: "approved",
      proofCardMarkdown: "proof card",
    }),
    /may not modify/,
  );
  assert.equal(calls, 0);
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

test("archive download uses the installation token and caps size", async () => {
  const calls: string[] = [];
  const payload = Buffer.from("tarball-bytes");
  const fakeFetch: GitHubFetch = async (url, init) => {
    calls.push(`${init.method} ${url} ${init.headers.authorization}`);
    return {
      ok: true,
      status: 200,
      async json() { return { token: "install-token" }; },
      async arrayBuffer() {
        return payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.length);
      },
    };
  };
  const client = new GitHubAppClient("12345", privateKeyPem, fakeFetch);
  const archive = await client.downloadRepoArchive(99, "owner/repo", "abc123");
  assert.equal(archive.toString(), "tarball-bytes");
  assert.ok(calls[1].includes("/repos/owner/repo/tarball/abc123"));
  assert.ok(calls[1].includes("Bearer install-token"));
  await assert.rejects(
    client.downloadRepoArchive(99, "owner/repo", "abc123", 4),
    /download size limit/,
  );
});

test("check run uses checks-scoped token and action_required payload", async () => {
  const calls: Array<{ method: string; url: string; body: any }> = [];
  const fakeFetch: GitHubFetch = async (url, init) => {
    calls.push({ method: init.method, url, body: init.body ? JSON.parse(init.body) : null });
    return {
      ok: true,
      status: 201,
      async json() {
        if (url.includes("access_tokens")) return { token: "install-token" };
        return { html_url: "https://github.com/owner/repo/runs/1" };
      },
    };
  };
  const client = new GitHubAppClient("12345", privateKeyPem, fakeFetch);
  const result = await client.createCheckRun({
    installationId: 99,
    repository: "owner/repo",
    headSha: "abc123",
    detailsUrl: "https://fixproof.example/incidents/occ-1",
    summary: "Category test-assertion. Proof proven.",
  });
  assert.equal(result.url, "https://github.com/owner/repo/runs/1");
  assert.deepEqual(calls[0].body.permissions, { checks: "write", metadata: "read" });
  assert.ok(calls[1].url.endsWith("/repos/owner/repo/check-runs"));
  assert.equal(calls[1].body.name, "FixProof: proven fix awaiting approval");
  assert.equal(calls[1].body.head_sha, "abc123");
  assert.equal(calls[1].body.status, "completed");
  assert.equal(calls[1].body.conclusion, "action_required");
  assert.equal(calls[1].body.details_url, "https://fixproof.example/incidents/occ-1");
  assert.ok(!JSON.stringify(calls[1].body).includes("token="));
});
