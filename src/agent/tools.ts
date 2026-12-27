import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { PatternRetriever } from "../memory/retrieval.ts";
import type { AgentTools } from "./agent.ts";

/**
 * Tool implementations over a checked-out repository directory.
 * Read-only by construction: there is no write tool. Paths are
 * confined to the repository root, and results are size-capped so a
 * huge file cannot blow the token budget in one call.
 */

const MAX_FILE_CHARS = 20_000;
const MAX_SEARCH_RESULTS = 20;
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next"]);

export class RepositoryTools implements AgentTools {
  private root: string;
  private retriever?: PatternRetriever;
  private repository?: string;

  constructor(root: string, retriever?: PatternRetriever, repository?: string) {
    this.root = resolve(root);
    this.retriever = retriever;
    this.repository = repository;
  }

  async readFile(path: string): Promise<string> {
    const absolute = resolve(join(this.root, path));
    if (absolute !== this.root && !absolute.startsWith(this.root + sep)) {
      throw new Error(`path escapes the repository: ${path}`);
    }
    const content = readFileSync(absolute, "utf8");
    return content.length > MAX_FILE_CHARS
      ? `${content.slice(0, MAX_FILE_CHARS)}\n[truncated at ${MAX_FILE_CHARS} chars]`
      : content;
  }

  async searchCode(query: string): Promise<string> {
    if (!query.trim()) throw new Error("search query is required");
    const results: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        if (results.length >= MAX_SEARCH_RESULTS) return;
        if (SKIP_DIRS.has(entry)) continue;
        const absolute = join(dir, entry);
        const stats = statSync(absolute);
        if (stats.isDirectory()) {
          walk(absolute);
        } else if (stats.size < 512_000) {
          const lines = readFileSync(absolute, "utf8").split("\n");
          lines.forEach((line, index) => {
            if (line.includes(query) && results.length < MAX_SEARCH_RESULTS) {
              const relative = absolute.slice(this.root.length + 1);
              results.push(`${relative}:${index + 1}: ${line.trim()}`);
            }
          });
        }
      }
    };
    walk(this.root);
    return results.length === 0 ? "no matches" : results.join("\n");
  }

  async retrieveMemory(logExcerpt: string): Promise<string> {
    if (!this.retriever || !this.repository) {
      return "memory retrieval is not configured for this run";
    }
    const results = await this.retriever.retrieve({
      repository: this.repository,
      logExcerpt,
      limit: 3,
    });
    if (results.length === 0) return "no similar past incidents found";
    return results
      .map(
        (result) =>
          `- ${result.matchType} score ${result.score.toFixed(2)}, trust ${result.pattern.trustLevel}, category ${result.pattern.category}: ${result.pattern.rootCause}` +
          (result.pattern.verifiedFixSummary
            ? ` Verified fix: ${result.pattern.verifiedFixSummary}`
            : ""),
      )
      .join("\n");
  }
}
