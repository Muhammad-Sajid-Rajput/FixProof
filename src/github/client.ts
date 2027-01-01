import { createSign } from "node:crypto";
import { scrubSecrets } from "../fingerprint.ts";
import { validatePatchContent, validatePatchPath } from "../proof-runner.ts";
import type { IncidentResult, IncidentState } from "../pipeline.ts";
import type { ProposedPatch } from "../agent/agent.ts";

/**
 * GitHub App API client, least privilege by construction.
 *
 * The only write path is: create a branch, commit one patch file to it,
 * open a draft pull request. There is no merge method, no workflow-file
 * write, and draft PR creation refuses any incident that is not in the
 * approved state. Human approval is a precondition in code, not a
 * convention.
 *
 * Auth: GitHub App JWT (RS256, 9 minute expiry) exchanged for an
 * installation token. The private key comes from the environment and
 * is never logged.
 */

export type GitHubFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text?(): Promise<string>;
  arrayBuffer?(): Promise<ArrayBuffer>;
}>;

export interface CreateCheckRunOptions {
  installationId: number;
  repository: string;
  headSha: string;
  detailsUrl: string;
  summary: string;
}

const defaultFetch: GitHubFetch = async (url, init) => {
  const response = await fetch(url, init);
  return {
    ok: response.ok,
    status: response.status,
    json: () => response.json(),
    text: () => response.text(),
    arrayBuffer: () => response.arrayBuffer(),
  };
};

function base64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

export function createAppJwt(appId: string, privateKeyPem: string, nowSeconds?: number): string {
  const now = nowSeconds ?? Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64Url(
    JSON.stringify({ iat: now - 60, exp: now + 9 * 60, iss: appId }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  const signature = base64Url(signer.sign(privateKeyPem));
  return `${header}.${payload}.${signature}`;
}

export class GitHubAppClient {
  private appId: string;
  private privateKeyPem: string;
  private fetchImpl: GitHubFetch;
  private apiBase: string;

  constructor(
    appId: string,
    privateKeyPem: string,
    fetchImpl: GitHubFetch = defaultFetch,
    apiBase = "https://api.github.com",
  ) {
    this.appId = appId;
    this.privateKeyPem = privateKeyPem;
    this.fetchImpl = fetchImpl;
    this.apiBase = apiBase.replace(/\/$/, "");
  }

  private async request(
    token: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Record<string, any>> {
    const response = await this.fetchImpl(`${this.apiBase}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        "x-github-api-version": "2022-11-28",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const detail = (await response.json().catch(() => null)) as any;
      throw new Error(
        `GitHub API ${method} ${path} failed with status ${response.status}: ${detail?.message ?? "no detail"}`,
      );
    }
    return (await response.json()) as Record<string, any>;
  }

  async installationToken(
    installationId: number,
    permissions: Record<string, string> = {
      contents: "write",
      pull_requests: "write",
      actions: "read",
      metadata: "read",
    },
  ): Promise<string> {
    const jwt = createAppJwt(this.appId, this.privateKeyPem);
    const data = await this.request(
      jwt,
      "POST",
      `/app/installations/${installationId}/access_tokens`,
      { permissions },
    );
    return String(data.token);
  }

  /**
   * Create the approval notification check on the failing commit.
   * Token scope is checks write plus metadata read only. The details
   * URL is the clean proof card link, never a token-bearing URL.
   */
  async createCheckRun(options: CreateCheckRunOptions): Promise<{ url: string }> {
    const token = await this.installationToken(options.installationId, {
      checks: "write",
      metadata: "read",
    });
    const check = await this.request(
      token,
      "POST",
      `/repos/${options.repository}/check-runs`,
      {
        name: "FixProof: proven fix awaiting approval",
        head_sha: options.headSha,
        status: "completed",
        conclusion: "action_required",
        details_url: options.detailsUrl,
        output: {
          title: "Proven fix awaiting human approval",
          summary: options.summary,
        },
      },
    );
    return { url: String(check.html_url ?? "") };
  }

  /**
   * Fetch the failing job log for a workflow run and reduce it to an
   * excerpt: the failing step name as the command, and the last lines
   * around the first error signal. Full logs never enter memory.
   */
  async fetchRunLogs(
    installationId: number,
    repository: string,
    workflowRunId: string,
  ): Promise<{ logExcerpt: string; failingCommand: string }> {
    const token = await this.installationToken(installationId);
    const jobsData = await this.request(
      token,
      "GET",
      `/repos/${repository}/actions/runs/${workflowRunId}/jobs`,
    );
    const jobs = (jobsData.jobs ?? []) as Array<Record<string, any>>;
    const failedJob = jobs.find((job) => job.conclusion === "failure") ?? jobs[0];
    if (!failedJob) throw new Error(`no jobs found for run ${workflowRunId}`);
    const failedStep = ((failedJob.steps ?? []) as Array<Record<string, any>>).find(
      (step) => step.conclusion === "failure",
    );
    const response = await this.fetchImpl(
      `${this.apiBase}/repos/${repository}/actions/jobs/${failedJob.id}/logs`,
      {
        method: "GET",
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
        },
      },
    );
    if (!response.ok || !response.text) {
      throw new Error(`job log fetch failed with status ${response.status}`);
    }
    const logText = await response.text();
    return {
      logExcerpt: excerptLog(logText),
      failingCommand: failedStep?.name ?? failedJob.name ?? "unknown",
    };
  }

  /**
   * Download the repository tarball at a ref with the installation
   * token. The archive is returned in memory and size-capped; safe
   * extraction is the checkout module's job, not this client's.
   */
  async downloadRepoArchive(
    installationId: number,
    repository: string,
    ref: string,
    maxBytes = 50 * 1024 * 1024,
  ): Promise<Buffer> {
    const token = await this.installationToken(installationId);
    const encodedRef = ref.split("/").map(encodeURIComponent).join("/");
    const response = await this.fetchImpl(
      `${this.apiBase}/repos/${repository}/tarball/${encodedRef}`,
      {
        method: "GET",
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
        },
      },
    );
    if (!response.ok || !response.arrayBuffer) {
      throw new Error(`repository archive download failed with status ${response.status}`);
    }
    const archive = Buffer.from(await response.arrayBuffer());
    if (archive.length > maxBytes) {
      throw new Error("repository archive exceeds the download size limit");
    }
    return archive;
  }

  /**
   * Open a draft PR for an approved, proven incident. Any other state
   * is refused before a single API call is made.
   */
  async createDraftPullRequest(options: {
    installationId: number;
    repository: string;
    baseBranch: string;
    baseSha: string;
    patch: ProposedPatch;
    incident: IncidentResult;
    state: IncidentState;
    proofCardMarkdown: string;
  }): Promise<{ url: string; branch: string }> {
    if (options.state !== "approved") {
      throw new Error(
        `draft PR refused: incident state is ${options.state}, not approved`,
      );
    }
    if (options.incident.proof?.card.verdict !== "proven") {
      throw new Error("draft PR refused: proof verdict is not proven");
    }
    const safePath = validatePatchPath(options.patch.path);
    const encodedPath = safePath.split("/").map(encodeURIComponent).join("/");
    const token = await this.installationToken(options.installationId);
    const branch = `fixproof/${options.incident.occurrenceId.slice(0, 8)}`;
    try {
      await this.request(token, "POST", `/repos/${options.repository}/git/refs`, {
        ref: `refs/heads/${branch}`,
        sha: options.baseSha,
      });
    } catch (error) {
      if (!(error instanceof Error && error.message.includes("status 422"))) {
        throw error;
      }
      // Retry idempotency: reuse an existing branch/PR if already opened.
      const owner = options.repository.split("/")[0];
      const existingPrs = await this.fetchImpl(
        `${this.apiBase}/repos/${options.repository}/pulls?head=${encodeURIComponent(`${owner}:${branch}`)}&state=open`,
        {
          method: "GET",
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/vnd.github+json",
            "x-github-api-version": "2022-11-28",
          },
        },
      );
      if (existingPrs.ok) {
        const list = (await existingPrs.json().catch(() => [])) as Array<Record<string, any>>;
        if (Array.isArray(list) && list.length > 0 && list[0].html_url) {
          return { url: String(list[0].html_url), branch };
        }
      }
    }

    // Fetch existing file SHA so GitHub Contents API allows updating an existing file.
    let existingSha: string | undefined;
    const existingFile = await this.fetchImpl(
      `${this.apiBase}/repos/${options.repository}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`,
      {
        method: "GET",
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
        },
      },
    );
    if (existingFile.ok) {
      const fileData = (await existingFile.json().catch(() => null)) as Record<string, unknown> | null;
      if (fileData && typeof fileData.sha === "string") {
        existingSha = fileData.sha;
      }
      if (fileData && typeof fileData.content === "string") {
        const original = Buffer.from(
          fileData.content.replace(/\s/g, ""),
          "base64",
        ).toString("utf8");
        validatePatchContent(safePath, original, options.patch.content);
      }
    }

    await this.request(
      token,
      "PUT",
      `/repos/${options.repository}/contents/${encodedPath}`,
      {
        message: `FixProof: ${options.patch.summary}`,
        content: Buffer.from(options.patch.content, "utf8").toString("base64"),
        branch,
        ...(existingSha ? { sha: existingSha } : {}),
      },
    );
    const pr = await this.request(token, "POST", `/repos/${options.repository}/pulls`, {
      title: `FixProof: ${options.patch.summary}`,
      head: branch,
      base: options.baseBranch,
      draft: true,
      body: options.proofCardMarkdown,
    });
    return { url: String(pr.html_url), branch };
  }
}

/** Reduce a full job log to the lines that carry the failure signal. */
export function excerptLog(logText: string, maxLines = 40): string {
  const lines = scrubSecrets(logText)
    .split("\n")
    .map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s?/, "").trimEnd())
    .filter((line) => line.length > 0);
  const errorIndex = lines.findIndex((line) =>
    /error|fail|exception|not found|cannot/i.test(line),
  );
  if (errorIndex === -1) return lines.slice(-maxLines).join("\n");
  const start = Math.max(0, errorIndex - 5);
  return lines.slice(start, start + maxLines).join("\n");
}
