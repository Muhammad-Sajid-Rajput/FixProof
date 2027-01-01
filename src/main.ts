import { createModelClientFromEnv } from "./agent/providers.ts";
import { scrubSecrets } from "./fingerprint.ts";
import { extractRepoArchive } from "./github/checkout.ts";
import { GitHubAppClient } from "./github/client.ts";
import { applyMigrations } from "./db/migrate.ts";
import { PostgresApprovalRegistry } from "./github/postgres-registry.ts";
import { PersistentApprovalRegistry } from "./github/registry.ts";
import { createFixProofServer } from "./github/server.ts";
import { processWorkflowRunIncident } from "./github/worker.ts";
import { InMemoryIncidentStore, type IncidentStore } from "./memory/store.ts";
import { PostgresIncidentStore, type QueryExecutor } from "./memory/postgres-store.ts";
import { formatProofCard } from "./proof-runner.ts";

/**
 * Server entry point. Configuration comes from the environment and
 * fails closed: without a webhook secret the server refuses to start,
 * and without an approval token the incident routes refuse everyone.
 *
 * Required: GITHUB_WEBHOOK_SECRET
 * Recommended: APPROVAL_TOKEN, DATABASE_URL
 * For log fetching and draft PRs: GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY
 * For the worker bridge: GEMINI_API_KEY (or the configured provider key).
 * Without it the worker is disabled and webhooks only record incidents.
 * Optional: PORT (default 3000), REGISTRY_FILE (default registry.json,
 * file fallback only when DATABASE_URL is unset), PUBLIC_BASE_URL for
 * GitHub check notification links (clean proof card URL).
 *
 * With DATABASE_URL set, startup applies pending migrations
 * idempotently on one dedicated connection, then loads the approval
 * registry from PostgreSQL before listening, so a redeploy or restart
 * on an ephemeral filesystem cannot lose a pending approval. If the
 * database cannot be migrated or loaded, startup fails closed.
 */

const webhookSecret = process.env.GITHUB_WEBHOOK_SECRET;
if (!webhookSecret) {
  console.error("fixproof: GITHUB_WEBHOOK_SECRET is required, refusing to start");
  process.exit(1);
}

let store: IncidentStore;
let registry: PersistentApprovalRegistry | PostgresApprovalRegistry;
if (process.env.DATABASE_URL) {
  const pg = await import("pg");
  const Pool = pg.default?.Pool ?? (pg as unknown as { Pool: typeof pg.Pool }).Pool;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const query: QueryExecutor = (text, params) => pool.query(text, params);
  try {
    const migrationClient = await pool.connect();
    try {
      const result = await applyMigrations((text, params) =>
        migrationClient.query(text, params),
      );
      if (result.applied.length > 0) {
        console.log(`fixproof: applied migrations ${result.applied.join(", ")}`);
      }
    } finally {
      migrationClient.release();
    }
    const postgresRegistry = new PostgresApprovalRegistry(query);
    const restored = await postgresRegistry.init();
    console.log(
      `fixproof: approval registry loaded from PostgreSQL, ${restored} entr${restored === 1 ? "y" : "ies"}`,
    );
    registry = postgresRegistry;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `fixproof: DATABASE_URL set but migration or registry load failed, refusing to start: ${scrubSecrets(message)}`,
    );
    process.exit(1);
  }
  store = new PostgresIncidentStore(query);
} else {
  console.error(
    "fixproof: DATABASE_URL not set, incident memory is in-memory only and the approval registry falls back to a local file, which an ephemeral host filesystem can lose across restarts",
  );
  store = new InMemoryIncidentStore();
  registry = new PersistentApprovalRegistry(
    process.env.REGISTRY_FILE ?? "registry.json",
  );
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

let workerEnabled = false;
let createModelClient: ReturnType<typeof createModelClientFromEnv> | undefined;
if (client) {
  try {
    createModelClient = createModelClientFromEnv();
    workerEnabled = true;
  } catch {
    console.error(
      "fixproof: model API key not set (GEMINI_API_KEY), worker bridge disabled, webhooks will only record incidents",
    );
  }
}

const server = createFixProofServer(store, webhookSecret, {
  registry,
  approvalToken: process.env.APPROVAL_TOKEN,
  fetchRunLogs:
    client &&
    (async (repository, workflowRunId, installationId) => {
      if (!installationId) throw new Error("webhook carried no installation id");
      return client.fetchRunLogs(installationId, repository, workflowRunId);
    }),
  onIncident:
    client && workerEnabled && createModelClient
      ? async (event, logExcerpt, failingCommand) => {
          const result = await processWorkflowRunIncident(
            event,
            logExcerpt,
            failingCommand,
            {
              store,
              registry,
              checkout: async (installationId, repository, ref) =>
                extractRepoArchive(
                  await client.downloadRepoArchive(installationId, repository, ref),
                ),
              createModelClient: () => createModelClient,
              publicBaseUrl: process.env.PUBLIC_BASE_URL,
              notifyCheck: (options) => client.createCheckRun(options),
            },
          );
          const detail = [
            `state=${result.state}`,
            `registered=${result.registered}`,
            result.occurrenceId ? `incident=/incidents/${result.occurrenceId}` : undefined,
            result.reason ? `reason="${result.reason}"` : undefined,
            result.agentError ? `agentError="${scrubSecrets(result.agentError)}"` : undefined,
            result.checkNotification ? `check=${result.checkNotification}` : undefined,
          ]
            .filter(Boolean)
            .join(" ");
          console.log(
            `fixproof: worker finished for ${event.repository.full_name} run ${event.workflow_run.id}: ${detail}`,
          );
        }
      : undefined,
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
