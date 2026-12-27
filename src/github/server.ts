import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { IncidentStore } from "../memory/store.ts";
import { renderProofCardPage, type ApprovalRegistry } from "./approval.ts";
import { buildTimeline, renderTimelinePage } from "./timeline.ts";
import {
  ingestWorkflowRun,
  verifyWebhookSignature,
  type WorkflowRunEvent,
} from "./webhook.ts";

/**
 * HTTP server, no framework dependency.
 * Public: GET /health, POST /webhooks/github (HMAC verified).
 * Authenticated by approval token: GET /incidents/:id (proof card),
 * GET /incidents/:id/timeline, POST /incidents/:id/decision.
 * The approval token is compared in constant time and never logged.
 * Without a configured token, incident routes refuse everyone:
 * an unauthenticated approval page must never exist.
 */

const MAX_BODY_BYTES = 1_000_000;

export interface ServerOptions {
  registry?: ApprovalRegistry;
  approvalToken?: string;
  /** Fetch log excerpt and failing command for a run, when the webhook carries none. */
  fetchRunLogs?: (
    repository: string,
    workflowRunId: string,
    installationId?: number,
  ) => Promise<{ logExcerpt: string; failingCommand: string }>;
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function sendHtml(response: ServerResponse, status: number, html: string): void {
  response.writeHead(status, { "content-type": "text/html; charset=utf-8" });
  response.end(html);
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    total += (chunk as Buffer).length;
    if (total > MAX_BODY_BYTES) throw new Error("body too large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function tokenMatches(provided: string | null, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function isAuthorized(request: IncomingMessage, url: URL, expected?: string): boolean {
  const header = request.headers.authorization;
  const bearer = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : null;
  return tokenMatches(bearer ?? url.searchParams.get("token"), expected);
}

export function createFixProofServer(
  store: IncidentStore,
  webhookSecret: string,
  options: ServerOptions = {},
) {
  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      const path = url.pathname;

      if (request.method === "GET" && path === "/health") {
        sendJson(response, 200, { status: "ok", service: "fixproof" });
        return;
      }

      if (request.method === "POST" && path === "/webhooks/github") {
        const rawBody = await readBody(request);
        const signature = request.headers["x-hub-signature-256"];
        if (
          !verifyWebhookSignature(
            rawBody,
            Array.isArray(signature) ? signature[0] : signature,
            webhookSecret,
          )
        ) {
          sendJson(response, 401, { error: "invalid webhook signature" });
          return;
        }
        const eventName = request.headers["x-github-event"];
        if (eventName !== "workflow_run") {
          sendJson(response, 200, { status: "ignored", reason: `event ${eventName}` });
          return;
        }
        const payload = JSON.parse(rawBody) as WorkflowRunEvent & {
          log_excerpt?: string;
          failing_command?: string;
        };
        let logExcerpt = payload.log_excerpt ?? "";
        let failingCommand = payload.failing_command ?? "unknown";
        if (!logExcerpt && options.fetchRunLogs && payload.action === "completed") {
          const fetched = await options.fetchRunLogs(
            payload.repository.full_name,
            String(payload.workflow_run.id),
            payload.installation?.id,
          );
          logExcerpt = fetched.logExcerpt;
          failingCommand = fetched.failingCommand;
        }
        const result = await ingestWorkflowRun(payload, logExcerpt, failingCommand, store);
        sendJson(response, 200, result);
        return;
      }

      const incidentMatch = path.match(/^\/incidents\/([^/]+)(\/timeline|\/decision)?$/);
      if (incidentMatch) {
        if (!options.registry) {
          sendJson(response, 503, { error: "approval registry not configured" });
          return;
        }
        if (!isAuthorized(request, url, options.approvalToken)) {
          sendJson(response, 401, { error: "approval token required" });
          return;
        }
        const entry = options.registry.get(decodeURIComponent(incidentMatch[1]));
        if (!entry) {
          sendJson(response, 404, { error: "unknown incident" });
          return;
        }
        const sub = incidentMatch[2];
        if (request.method === "GET" && !sub) {
          sendHtml(
            response,
            200,
            renderProofCardPage({
              repository: entry.repository,
              incident: entry.incident,
              patch: entry.patch,
              state: entry.state,
            }),
          );
          return;
        }
        if (request.method === "GET" && sub === "/timeline") {
          sendHtml(
            response,
            200,
            renderTimelinePage({
              repository: entry.repository,
              occurrenceId: entry.incident.occurrenceId,
              events: buildTimeline({
                repository: entry.repository,
                workflowName: entry.workflowName ?? "CI",
                failingCommand: entry.failingCommand ?? "unknown",
                logExcerpt: entry.logExcerpt ?? "",
                incident: entry.incident,
                patch: entry.patch,
                state: entry.state,
              }),
            }),
          );
          return;
        }
        if (request.method === "POST" && sub === "/decision") {
          const body = await readBody(request);
          const decision = new URLSearchParams(body).get("decision");
          if (
            decision !== "approve" &&
            decision !== "reject-incorrect" &&
            decision !== "reject-preference"
          ) {
            sendJson(response, 400, { error: "invalid decision" });
            return;
          }
          const state = await options.registry.decide(
            store,
            entry.incident.occurrenceId,
            decision,
          );
          sendHtml(
            response,
            200,
            renderProofCardPage({
              repository: entry.repository,
              incident: entry.incident,
              patch: entry.patch,
              state,
            }),
          );
          return;
        }
      }

      sendJson(response, 404, { error: "not found" });
    } catch (error) {
      sendJson(response, 500, {
        error: error instanceof Error ? error.message : "internal error",
      });
    }
  });
}
