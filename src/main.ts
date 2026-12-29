import { GitHubAppClient } from "./github/client.ts";
import { PersistentApprovalRegistry } from "./github/registry.ts";
import { createFixProofServer } from "./github/server.ts";
import { InMemoryIncidentStore, type IncidentStore } from "./memory/store.ts";
import { createPostgresStore } from "./memory/postgres-store.ts";
import { formatProofCard } from "./proof-runner.ts";

/**
 * Server entry point. Configuration comes from the environment and
 * fails closed: without a webhook secret the server refuses to start,
 * and without an approval token the incident routes refuse everyone.
 *
 * Required: GITHUB_WEBHOOK_SECRET
 * Recommended: APPROVAL_TOKEN, DATABASE_URL
 * For log fetching and draft PRs: GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY
 * Optional: PORT (default 3000), REGISTRY_FILE (default registry.json)
 */

const webhookSecret = process.env.GITHUB_WEBHOOK_SECRET;
if (!webhookSecret) {
  console.error("fixproof: GITHUB_WEBHOOK_SECRET is required, refusing to start");
  process.exit(1);
}

const store: IncidentStore = process.env.DATABASE_URL
  ? await createPostgresStore(process.env.DATABASE_URL)
  : new InMemoryIncidentStore();
if (!process.env.DATABASE_URL) {
  console.error("fixproof: DATABASE_URL not set, incident memory is in-memory only");
}
if (!process.env.APPROVAL_TOKEN) {
  console.error("fixproof: APPROVAL_TOKEN not set, incident routes will refuse everyone");
}

const appId = process.env.GITHUB_APP_ID;
const privateKey = process.env.GITHUB_APP_PRIVATE_KEY?.replace(/\\n/g, "\n");
const client = appId && privateKey ? new GitHubAppClient(appId, privateKey) : undefined;
if (!client) {
  console.error("fixproof: GitHub App credentials not set, log fetching disabled");
}

const server = createFixProofServer(store, webhookSecret, {
  registry: new PersistentApprovalRegistry(process.env.REGISTRY_FILE ?? "registry.json"),
  approvalToken: process.env.APPROVAL_TOKEN,
  fetchRunLogs:
    client &&
    (async (repository, workflowRunId, installationId) => {
      if (!installationId) throw new Error("webhook carried no installation id");
      return client.fetchRunLogs(installationId, repository, workflowRunId);
    }),
  onApproved:
    client &&
    (async (entry) => {
      if (!entry.installationId || !entry.baseBranch || !entry.baseSha || !entry.incident.proof) {
        return;
      }
      return client.createDraftPullRequest({
        installationId: entry.installationId,
        repository: entry.repository,
        baseBranch: entry.baseBranch,
        baseSha: entry.baseSha,
        patch: entry.patch,
        incident: entry.incident,
        state: entry.state,
        proofCardMarkdown: formatProofCard(entry.incident.proof, entry.patch.summary),
      });
    }),
});

const port = Number(process.env.PORT ?? 3000);
server.listen(port, () => {
  console.log(`fixproof listening on port ${port}`);
});
