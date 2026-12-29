import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import type { PatternRetriever } from "../memory/retrieval.ts";
import type { AgentTools } from "./agent.ts";

/**
 * Tool implementations over a checked-out repository directory.
 * Read-only by construction: there is no write tool. Paths are
 * confined to the repository root (including symlink resolution),
 * secret files are blocked, and results are size-capped so a
 * huge file cannot blow the token budget in one call.
 */

const MAX_FILE_CHARS = 20_000;
const MAX_SEARCH_RESULTS = 20;
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next"]);
const SECRET_FILE_ALLOWLIST = new Set([".env.example", ".env.sample", ".env.template"]);

export function isSecretFilePath(filePath: string): boolean {
  const parts = filePath.replace(/\\/g, "/").split("/");
  const name = basename(filePath).toLowerCase();
  if (parts.includes(".git")) return true;
  if (SECRET_FILE_ALLOWLIST.has(name)) return false;
  if (name === ".env" || name.startsWith(".env.")) return true;
  if (name === ".npmrc" || name === ".pypirc" || name === ".netrc") return true;
  if (/\.(pem|key|p12|pfx)$/i.test(name)) return true;
  if (/^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i.test(name)) return true;
  return false;
}

export class RepositoryTools implements AgentTools {
  private root: string;
  private realRoot: string;
  private retriever?: PatternRetriever;
  private repository?: string;

  constructor(root: string, retriever?: PatternRetriever, repository?: string) {
    this.root = resolve(root);
    this.realRoot = realpathSync(this.root);
    this.retriever = retriever;
    this.repository = repository;
  }

  async readFile(path: string, startLine?: number, endLine?: number): Promise<string> {
    if (isSecretFilePath(path)) {
      throw new Error(`refused to read secret file: ${path}`);
    }
    const absolute = resolve(join(this.root, path));
    if (absolute !== this.root && !absolute.startsWith(this.root + sep)) {
      throw new Error(`path escapes the repository: ${path}`);
    }
    const real = realpathSync(absolute);
    if (real !== this.realRoot && !real.startsWith(this.realRoot + sep)) {
      throw new Error(`path escapes the repository: ${path}`);
    }
    let content = readFileSync(real, "utf8");
    if (startLine !== undefined || endLine !== undefined) {
      const lines = content.split("\n");
      const start = Math.max(1, Math.floor(startLine ?? 1));
      const end = Math.min(lines.length, Math.floor(endLine ?? lines.length));
      content = lines.slice(start - 1, Math.max(start - 1, end)).join("\n");
    }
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
        const relative = absolute.slice(this.root.length + 1);
        if (isSecretFilePath(relative)) continue;
        const real = realpathSync(absolute);
        if (real !== this.realRoot && !real.startsWith(this.realRoot + sep)) continue;
        const stats = statSync(real);
        if (stats.isDirectory()) {
          walk(absolute);
        } else if (stats.size < 512_000) {
          const lines = readFileSync(real, "utf8").split("\n");
          lines.forEach((line, index) => {
            if (line.includes(query) && results.length < MAX_SEARCH_RESULTS) {
              results.push(`${relative.replace(/\\/g, "/")}:${index + 1}: ${line.trim()}`);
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
