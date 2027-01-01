import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { scrubSecrets } from "../fingerprint.ts";
import type { IncidentStore } from "../memory/store.ts";
import {
  renderIncidentsListPage,
  renderProofCardPage,
  type ApprovalRegistry,
  type PendingIncident,
} from "./approval.ts";
import { PostgresApprovalRegistry } from "./postgres-registry.ts";
import { PersistentApprovalRegistry } from "./registry.ts";
import { buildTimeline, renderTimelinePage } from "./timeline.ts";
import {
  ingestWorkflowRun,
  verifyWebhookSignature,
  type IngestResult,
  type WorkflowRunEvent,
} from "./webhook.ts";

/**
 * HTTP server, no framework dependency.
 * Public: GET /health, POST /webhooks/github (HMAC verified).
 * Authenticated by approval token (Bearer header or signed HttpOnly
 * session cookie): GET /incidents, GET /incidents/:id (proof card),
 * GET /incidents/:id/timeline, POST /incidents/:id/decision.
 * A valid ?token= on a GET mints the cookie and 302-redirects to the
 * same path without the token, so the token leaves the URL, browser
 * history, and screenshots. The decision POST then relies on the
 * cookie; SameSite=Lax keeps cross-site POSTs from carrying it, and
 * an Origin header that does not match the host is refused.
 * The approval token is compared in constant time and never logged.
 * Without a configured token, incident routes refuse everyone:
 * an unauthenticated approval page must never exist.
 */

const MAX_BODY_BYTES = 1_000_000;
const SESSION_COOKIE_NAME = "fixproof_session";

export interface ServerOptions {
  registry?: ApprovalRegistry;
  approvalToken?: string;
  /** Fetch log excerpt and failing command for a run, when the webhook carries none. */
  fetchRunLogs?: (
    repository: string,
    workflowRunId: string,
    installationId?: number,
  ) => Promise<{ logExcerpt: string; failingCommand: string }>;
  /**
   * Worker callback invoked after a newly recorded incident, never
   * for duplicates or ignored events. Fire-and-forget: the webhook
   * responds 200 immediately and worker errors are logged, scrubbed,
   * without crashing the server.
   */
  onIncident?: (
    event: WorkflowRunEvent,
    logExcerpt: string,
    failingCommand: string,
    result: IngestResult,
  ) => Promise<void> | void;
  /** Optional handler invoked after an approval decision is recorded. */
  onApproved?: (entry: PendingIncident) => Promise<{ url: string; branch: string } | void>;
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function sendHtml(
  response: ServerResponse,
  status: number,
  html: string,
  extraHeaders: Record<string, string> = {},
): void {
  response.writeHead(status, { "content-type": "text/html; charset=utf-8", ...extraHeaders });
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

function sessionCookieValue(approvalToken: string): string {
  return createHmac("sha256", approvalToken).update("fixproof-approval-session").digest("hex");
}

function parseCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=");
  }
  return null;
}

const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

function sessionCookieHeader(request: IncomingMessage, approvalToken: string): string {
  const forwardedProto = request.headers["x-forwarded-proto"];
  const proto = (Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto)
    ?.split(",")[0]
    .trim();
  const secure = proto === "https" ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=${sessionCookieValue(approvalToken)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure}`;
}

function authorizeRequest(
  request: IncomingMessage,
  url: URL,
  expected?: string,
): { authorized: boolean; viaQueryToken?: boolean; setCookie?: string } {
  if (!expected) return { authorized: false };
  const header = request.headers.authorization;
  const bearer = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : null;
  if (tokenMatches(bearer, expected)) {
    return { authorized: true };
  }
  const queryToken = url.searchParams.get("token");
  if (tokenMatches(queryToken, expected)) {
    return {
      authorized: true,
      viaQueryToken: true,
      setCookie: sessionCookieHeader(request, expected),
    };
  }
  const cookie = parseCookie(request.headers.cookie, SESSION_COOKIE_NAME);
  if (tokenMatches(cookie, sessionCookieValue(expected))) {
    return { authorized: true };
  }
  return { authorized: false };
}

/** 302 to the same path with the token removed, minting the session cookie. */
function redirectWithoutToken(
  response: ServerResponse,
  url: URL,
  setCookie: string,
): void {
  const clean = new URL(url.pathname, "http://localhost");
  for (const [key, value] of url.searchParams) {
    if (key !== "token") clean.searchParams.append(key, value);
  }
  response.writeHead(302, {
    location: `${clean.pathname}${clean.search}`,
    "set-cookie": setCookie,
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
  });
  response.end();
}

/** Refuse a decision POST whose Origin does not match this host. */
function originMatchesHost(request: IncomingMessage): boolean {
  const origin = request.headers.origin;
  if (!origin) return true;
  const forwardedHost = request.headers["x-forwarded-host"];
  const host =
    (Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost)
      ?.split(",")[0]
      .trim() ?? request.headers.host;
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function createFixProofServer(
  store: IncidentStore,
  webhookSecret: string,
  options: ServerOptions = {},
) {
  const seenDeliveries = new Set<string>();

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
        const deliveryIdHeader = request.headers["x-github-delivery"];
        const deliveryId = Array.isArray(deliveryIdHeader)
          ? deliveryIdHeader[0]
          : deliveryIdHeader;
        if (deliveryId) {
          if (seenDeliveries.has(deliveryId)) {
            sendJson(response, 200, { status: "duplicate", reason: "delivery already seen" });
            return;
          }
          seenDeliveries.add(deliveryId);
          if (seenDeliveries.size > 10_000) {
            const first = seenDeliveries.values().next().value;
            if (first) seenDeliveries.delete(first);
          }
        }
        const eventName = request.headers["x-github-event"];
        if (eventName !== "workflow_run") {
          sendJson(response, 200, { status: "ignored", reason: `event ${eventName}` });
          return;
        }
        let payload: WorkflowRunEvent & {
          log_excerpt?: string;
          failing_command?: string;
        };
        try {
          payload = JSON.parse(rawBody);
        } catch {
          sendJson(response, 400, { error: "invalid JSON payload" });
          return;
        }
        if (!payload?.repository?.full_name || !payload?.workflow_run?.id) {
          sendJson(response, 400, { error: "missing repository or workflow_run fields" });
          return;
        }
        let logExcerpt = payload.log_excerpt ?? "";
        let failingCommand = payload.failing_command ?? "unknown";
        if (
          !logExcerpt &&
          options.fetchRunLogs &&
          payload.action === "completed" &&
          payload.workflow_run.conclusion === "failure"
        ) {
          const fetched = await options.fetchRunLogs(
            payload.repository.full_name,
            String(payload.workflow_run.id),
            payload.installation?.id,
          );
          logExcerpt = fetched.logExcerpt;
          failingCommand = fetched.failingCommand;
        }
        const result = await ingestWorkflowRun(payload, logExcerpt, failingCommand, store);
        if (result.status === "recorded" && options.onIncident) {
          const onIncident = options.onIncident;
          void Promise.resolve()
            .then(() => onIncident(payload, logExcerpt, failingCommand, result))
            .catch((error: unknown) => {
              console.error(
                `fixproof: worker failed for ${payload.repository.full_name} run ${payload.workflow_run.id}: ${scrubSecrets(
                  error instanceof Error ? error.message : String(error),
                )}`,
              );
            });
        }
        sendJson(response, 200, result);
        return;
      }

      if (request.method === "GET" && path === "/incidents") {
        if (!options.registry) {
          sendJson(response, 503, { error: "approval registry not configured" });
          return;
        }
        const auth = authorizeRequest(request, url, options.approvalToken);
        if (!auth.authorized) {
          sendJson(response, 401, { error: "approval token required" });
          return;
        }
        if (auth.viaQueryToken && auth.setCookie) {
          redirectWithoutToken(response, url, auth.setCookie);
          return;
        }
        sendHtml(response, 200, renderIncidentsListPage(options.registry.list()));
        return;
      }

      const incidentMatch = path.match(/^\/incidents\/([^/]+)(\/timeline|\/decision)?$/);
      if (incidentMatch) {
        if (!options.registry) {
          sendJson(response, 503, { error: "approval registry not configured" });
          return;
        }
        const auth = authorizeRequest(request, url, options.approvalToken);
        if (!auth.authorized) {
          sendJson(response, 401, { error: "approval token required" });
          return;
        }
        if (request.method === "GET" && auth.viaQueryToken && auth.setCookie) {
          redirectWithoutToken(response, url, auth.setCookie);
          return;
        }
        let occurrenceId: string;
        try {
          occurrenceId = decodeURIComponent(incidentMatch[1]);
        } catch {
          sendJson(response, 400, { error: "invalid incident id" });
          return;
        }
        const entry = options.registry.get(occurrenceId);
        if (!entry) {
          sendJson(response, 404, { error: "unknown incident" });
          return;
        }
        const cookieHeader: Record<string, string> = auth.setCookie
          ? { "set-cookie": auth.setCookie }
          : {};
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
              prUrl: entry.prUrl,
            }),
            cookieHeader,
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
            cookieHeader,
          );
          return;
        }
        if (request.method === "POST" && sub === "/decision") {
          if (!originMatchesHost(request)) {
            sendJson(response, 403, { error: "cross-origin decision refused" });
            return;
          }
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
          if (state === "approved" && options.onApproved) {
            const pr = await options.onApproved(entry);
            if (pr?.url) {
              if (
                options.registry instanceof PersistentApprovalRegistry ||
                options.registry instanceof PostgresApprovalRegistry
              ) {
                options.registry.setPrUrl(entry.incident.occurrenceId, pr.url);
              } else {
                entry.prUrl = pr.url;
              }
            }
          }
          sendHtml(
            response,
            200,
            renderProofCardPage({
              repository: entry.repository,
              incident: entry.incident,
              patch: entry.patch,
              state,
              prUrl: entry.prUrl,
            }),
            cookieHeader,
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
