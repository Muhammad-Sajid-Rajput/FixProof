import { createInterface } from "node:readline";
import { PatternRetriever } from "../memory/retrieval.ts";
import type { IncidentStore } from "../memory/store.ts";
import type { TrustLevel } from "../types.ts";

/**
 * MCP server over stdio, read-only by construction.
 *
 * Tools exposed to an MCP client (an editor agent, another assistant):
 * - search_incidents: similar past failures with trust levels
 * - get_verified_fix: the verified fix for an exact recurring failure
 * - list_patterns: patterns for a repository, optionally by trust
 *
 * There are no write tools. Memory can only become verified through
 * the proof protocol and human approval, never through MCP.
 * Implements the MCP JSON-RPC surface directly: initialize,
 * notifications/initialized, tools/list, tools/call, ping.
 */

const VALID_TRUST_LEVELS: readonly TrustLevel[] = ["verified", "unverified", "rejected"];
const MAX_LIMIT = 25;

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function clampLimit(value: unknown, defaultLimit: number, max = MAX_LIMIT): number {
  if (value === undefined || value === null) return defaultLimit;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error("limit must be a finite number");
  }
  return Math.max(1, Math.min(max, Math.floor(value)));
}

export const MCP_TOOLS = [
  {
    name: "search_incidents",
    description:
      "Search FixProof incident memory for similar past CI failures in a repository. Returns patterns with trust levels. Rejected patterns are excluded unless explicitly requested.",
    inputSchema: {
      type: "object",
      properties: {
        repository: { type: "string" },
        log_excerpt: { type: "string" },
        limit: { type: "number" },
        include_rejected: { type: "boolean" },
      },
      required: ["repository", "log_excerpt"],
    },
  },
  {
    name: "get_verified_fix",
    description:
      "Get the verified fix summary for a recurring failure, only when a proven and human-approved pattern matches exactly. Returns found=false otherwise, never a guess.",
    inputSchema: {
      type: "object",
      properties: {
        repository: { type: "string" },
        log_excerpt: { type: "string" },
      },
      required: ["repository", "log_excerpt"],
    },
  },
  {
    name: "list_patterns",
    description: "List failure patterns for a repository, optionally filtered by trust level.",
    inputSchema: {
      type: "object",
      properties: {
        repository: { type: "string" },
        trust_level: { type: "string", enum: ["verified", "unverified", "rejected"] },
        limit: { type: "number" },
      },
      required: ["repository"],
    },
  },
] as const;

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: number | string | null;
  method: string;
  params?: Record<string, any>;
}

export class McpServer {
  private store: IncidentStore;
  private retriever: PatternRetriever;

  constructor(store: IncidentStore) {
    this.store = store;
    this.retriever = new PatternRetriever(store);
  }

  async handle(request: JsonRpcRequest): Promise<Record<string, unknown> | null> {
    const reply = (result: unknown) => ({ jsonrpc: "2.0", id: request.id ?? null, result });
    const error = (code: number, message: string) => ({
      jsonrpc: "2.0",
      id: request.id ?? null,
      error: { code, message },
    });

    switch (request.method) {
      case "initialize":
        return reply({
          protocolVersion: request.params?.protocolVersion ?? "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "fixproof", version: "0.1.0" },
        });
      case "notifications/initialized":
        return null;
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: MCP_TOOLS });
      case "tools/call": {
        const name = request.params?.name as string;
        const args = (request.params?.arguments ?? {}) as Record<string, any>;
        try {
          const data = await this.callTool(name, args);
          return reply({
            content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
          });
        } catch (toolError) {
          return reply({
            content: [
              {
                type: "text",
                text: toolError instanceof Error ? toolError.message : "tool error",
              },
            ],
            isError: true,
          });
        }
      }
      default:
        return error(-32601, `method not found: ${request.method}`);
    }
  }

  private async callTool(name: string, args: Record<string, any>): Promise<unknown> {
    switch (name) {
      case "search_incidents": {
        const repository = requireString(args.repository, "repository");
        const logExcerpt = requireString(args.log_excerpt, "log_excerpt");
        const limit = clampLimit(args.limit, 5);
        const trustLevels: TrustLevel[] = args.include_rejected
          ? ["verified", "unverified", "rejected"]
          : ["verified", "unverified"];
        const results = await this.retriever.retrieve({
          repository,
          logExcerpt,
          limit,
          trustLevels,
        });
        return results.map((result) => ({
          pattern_id: result.pattern.id,
          category: result.pattern.category,
          root_cause: result.pattern.rootCause,
          trust_level: result.pattern.trustLevel,
          verified_fix: result.pattern.verifiedFixSummary ?? null,
          match_type: result.matchType,
          score: Number(result.score.toFixed(3)),
          occurrences: result.pattern.occurrenceIds.length,
        }));
      }
      case "get_verified_fix": {
        const repository = requireString(args.repository, "repository");
        const logExcerpt = requireString(args.log_excerpt, "log_excerpt");
        const results = await this.retriever.retrieve({
          repository,
          logExcerpt,
          trustLevels: ["verified"],
        });
        const exact = results.find((result) => result.matchType === "exact-fingerprint");
        if (!exact?.pattern.verifiedFixSummary) return { found: false };
        return {
          found: true,
          pattern_id: exact.pattern.id,
          category: exact.pattern.category,
          root_cause: exact.pattern.rootCause,
          verified_fix: exact.pattern.verifiedFixSummary,
          occurrences: exact.pattern.occurrenceIds.length,
        };
      }
      case "list_patterns": {
        const repository = requireString(args.repository, "repository");
        const trustLevel = args.trust_level;
        if (
          trustLevel !== undefined &&
          !VALID_TRUST_LEVELS.includes(trustLevel as TrustLevel)
        ) {
          throw new Error(`invalid trust_level: ${String(trustLevel)}`);
        }
        const limit = clampLimit(args.limit, 20, 50);
        const patterns = await this.store.listPatterns(
          repository,
          trustLevel as TrustLevel | undefined,
        );
        return patterns.slice(0, limit).map((pattern) => ({
          pattern_id: pattern.id,
          category: pattern.category,
          root_cause: pattern.rootCause,
          trust_level: pattern.trustLevel,
          verified_fix: pattern.verifiedFixSummary ?? null,
          occurrences: pattern.occurrenceIds.length,
          last_seen_at: pattern.lastSeenAt,
        }));
      }
      default:
        throw new Error(`unknown tool: ${name}. This server is read-only.`);
    }
  }
}

/** Stdio transport: one JSON-RPC message per line. */
export async function runMcpStdio(store: IncidentStore): Promise<void> {
  const server = new McpServer(store);
  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let request: JsonRpcRequest;
    try {
      request = JSON.parse(line) as JsonRpcRequest;
    } catch {
      continue;
    }
    const response = await server.handle(request);
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  }
}
