import { createHmac, timingSafeEqual } from "node:crypto";
import { fingerprint, scrubSecrets } from "../fingerprint.ts";
import type { IncidentStore } from "../memory/store.ts";

/**
 * GitHub webhook ingestion.
 *
 * Security rules enforced here:
 * - Every delivery must carry a valid HMAC-SHA256 signature over the
 *   raw body, compared in constant time. Unsigned or badly signed
 *   deliveries are refused before any parsing is trusted.
 * - Only completed workflow runs with a failure conclusion become
 *   incidents. Successes, cancellations, and other events are
 *   acknowledged and ignored.
 * - Ingestion is idempotent through the store: a redelivered webhook
 *   records the same occurrence once.
 */

export function verifyWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!signatureHeader?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const provided = signatureHeader.slice("sha256=".length);
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(provided, "hex"), Buffer.from(expected, "hex"));
}

export interface WorkflowRunEvent {
  action: string;
  workflow_run: {
    id: number;
    name: string;
    head_sha: string;
    head_branch?: string;
    status: string;
    conclusion: string | null;
    html_url: string;
  };
  repository: { full_name: string; default_branch?: string };
  installation?: { id: number };
}

export interface IngestResult {
  status: "recorded" | "duplicate" | "ignored";
  reason?: string;
  occurrenceId?: string;
  repository?: string;
  workflowRunId?: string;
}

export async function ingestWorkflowRun(
  event: WorkflowRunEvent,
  logExcerpt: string,
  failingCommand: string,
  store: IncidentStore,
): Promise<IngestResult> {
  if (event.action !== "completed") {
    return { status: "ignored", reason: `action ${event.action} is not completed` };
  }
  if (event.workflow_run.conclusion !== "failure") {
    return {
      status: "ignored",
      reason: `conclusion ${event.workflow_run.conclusion ?? "none"} is not failure`,
    };
  }
  const repository = event.repository.full_name;
  const workflowRunId = String(event.workflow_run.id);
  const safeExcerpt = scrubSecrets(logExcerpt);
  const { occurrence, created } = await store.recordOccurrence({
    repository,
    fingerprint: fingerprint(safeExcerpt),
    commitSha: event.workflow_run.head_sha,
    workflowRunId,
    workflowName: event.workflow_run.name,
    failingCommand,
    logExcerpt: safeExcerpt,
    occurredAt: new Date().toISOString(),
  });
  return {
    status: created ? "recorded" : "duplicate",
    occurrenceId: occurrence.id,
    repository,
    workflowRunId,
  };
}
