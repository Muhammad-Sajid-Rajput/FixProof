import { createHash } from "node:crypto";
import { fingerprint, signalLines } from "../fingerprint.ts";
import type { FailurePattern, TrustLevel } from "../types.ts";
import type { IncidentStore } from "./store.ts";

/**
 * Incident-memory retrieval.
 *
 * Two routes, in order of strength:
 * 1. Exact fingerprint match: this exact failure was seen before.
 * 2. Embedding similarity over pattern signals: a similar failure was
 *    seen before. Similarity is evidence, not proof; the proof gate
 *    still decides whether any proposed fix is real.
 *
 * Rejected patterns are excluded by default. Retrieving a known-bad
 * fix as if it were knowledge is the failure mode trust levels exist
 * to prevent.
 */

export interface Embedder {
  embed(text: string): Promise<number[]> | number[];
}

/**
 * Deterministic hashing embedder: tokenizes the failure signal and
 * hashes tokens into a fixed-dimension normalized vector. No API key,
 * no network, fully reproducible in tests. It captures lexical overlap,
 * not deep semantics; a model embedder can replace it behind the same
 * interface, and the memory on/off experiment is how that replacement
 * would have to prove itself.
 */
export class HashingEmbedder implements Embedder {
  private dimensions: number;

  constructor(dimensions = 1536) {
    this.dimensions = dimensions;
  }

  embed(text: string): number[] {
    const vector = new Array<number>(this.dimensions).fill(0);
    const tokens = signalLines(text)
      .join(" ")
      .toLowerCase()
      .split(/[^a-z0-9_]+/)
      .filter((token) => token.length > 1);
    for (const token of tokens) {
      const hash = createHash("sha256").update(token).digest();
      const index = hash.readUInt32BE(0) % this.dimensions;
      const sign = hash[4] % 2 === 0 ? 1 : -1;
      vector[index] += sign;
    }
    const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
    if (norm === 0) return vector;
    return vector.map((value) => value / norm);
  }
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error(`embedding dimension mismatch: ${a.length} vs ${b.length}`);
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export interface RetrievedPattern {
  pattern: FailurePattern;
  score: number;
  matchType: "exact-fingerprint" | "similarity";
}

export interface RetrieveOptions {
  repository: string;
  logExcerpt: string;
  limit?: number;
  minScore?: number;
  /** Defaults to verified and unverified. Rejected needs an explicit ask. */
  trustLevels?: TrustLevel[];
}

const TRUST_RANK: Record<TrustLevel, number> = {
  verified: 2,
  unverified: 1,
  rejected: 0,
};

export class PatternRetriever {
  private store: IncidentStore;
  private embedder: Embedder;

  constructor(store: IncidentStore, embedder: Embedder = new HashingEmbedder()) {
    this.store = store;
    this.embedder = embedder;
  }

  async retrieve(options: RetrieveOptions): Promise<RetrievedPattern[]> {
    const limit = options.limit ?? 5;
    const minScore = options.minScore ?? 0.2;
    const trustLevels = options.trustLevels ?? ["verified", "unverified"];
    const results: RetrievedPattern[] = [];

    const exact = await this.store.getPatternByFingerprint(
      options.repository,
      fingerprint(options.logExcerpt),
    );
    if (exact && trustLevels.includes(exact.trustLevel)) {
      results.push({ pattern: exact, score: 1, matchType: "exact-fingerprint" });
    }

    const queryEmbedding = await this.embedder.embed(options.logExcerpt);
    if (this.store.searchPatternsByEmbedding) {
      const includeRejected = trustLevels.includes("rejected");
      const matches = await this.store.searchPatternsByEmbedding(
        options.repository,
        queryEmbedding,
        limit + 1,
        includeRejected,
      );
      for (const match of matches) {
        if (exact && match.pattern.id === exact.id) continue;
        if (!trustLevels.includes(match.pattern.trustLevel)) continue;
        if (match.score >= minScore) {
          results.push({ pattern: match.pattern, score: match.score, matchType: "similarity" });
        }
      }
    } else {
      const patterns = await this.store.listPatterns(options.repository);
      for (const pattern of patterns) {
        if (exact && pattern.id === exact.id) continue;
        if (!trustLevels.includes(pattern.trustLevel)) continue;
        if (!pattern.embedding) continue;
        const score = cosineSimilarity(queryEmbedding, pattern.embedding);
        if (score >= minScore) {
          results.push({ pattern, score, matchType: "similarity" });
        }
      }
    }

    return results
      .sort((a, b) => {
        if (a.matchType !== b.matchType) {
          return a.matchType === "exact-fingerprint" ? -1 : 1;
        }
        const trustDelta =
          TRUST_RANK[b.pattern.trustLevel] - TRUST_RANK[a.pattern.trustLevel];
        if (Math.abs(a.score - b.score) < 0.05 && trustDelta !== 0) return trustDelta;
        return b.score - a.score;
      })
      .slice(0, limit);
  }
}
