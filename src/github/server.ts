import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { IncidentStore } from "../memory/store.ts";
import {
  ingestWorkflowRun,
  verifyWebhookSignature,
  type WorkflowRunEvent,
} from "./webhook.ts";

/**
 * Minimal HTTP server, no framework dependency yet.
 * Routes: GET /health, POST /webhooks/github.
 * The webhook secret comes from the environment and is never logged.
 * Log excerpts arrive with the delivery in this v1 contract; fetching
 * run logs from the GitHub API is part of the API client chunk.
 */

const MAX_BODY_BYTES = 1_000_000;

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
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

export function createFixProofServer(store: IncidentStore, webhookSecret: string) {
  return createServer(async (request, response) => {
    try {
      if (request.method === "GET" && request.url === "/health") {
        sendJson(response, 200, { status: "ok", service: "fixproof" });
        return;
      }
      if (request.method === "POST" && request.url === "/webhooks/github") {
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
        const result = await ingestWorkflowRun(
          payload,
          payload.log_excerpt ?? "",
          payload.failing_command ?? "unknown",
          store,
        );
        sendJson(response, 200, result);
        return;
      }
      sendJson(response, 404, { error: "not found" });
    } catch (error) {
      sendJson(response, 500, {
        error: error instanceof Error ? error.message : "internal error",
      });
    }
  });
}
