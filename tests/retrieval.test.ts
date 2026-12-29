import assert from "node:assert/strict";
import { test } from "node:test";
import { fingerprint } from "../src/fingerprint.ts";
import {
  HashingEmbedder,
  PatternRetriever,
  cosineSimilarity,
} from "../src/memory/retrieval.ts";
import { InMemoryIncidentStore } from "../src/memory/store.ts";
import { PostgresIncidentStore } from "../src/memory/postgres-store.ts";

const embedder = new HashingEmbedder(256);

async function seedPattern(
  store: InMemoryIncidentStore,
  log: string,
  category: "type-error" | "build-config",
  rootCause: string,
) {
  return store.upsertPattern({
    repository: "owner/repo",
    fingerprint: fingerprint(log),
    category,
    rootCause,
    embedding: embedder.embed(log),
    seenAt: "2026-12-27T00:00:00Z",
  });
}

test("hashing embedder is deterministic and normalized", () => {
  const a = embedder.embed("error TS2305 module has no exported member");
  const b = embedder.embed("error TS2305 module has no exported member");
  assert.deepEqual(a, b);
  assert.ok(Math.abs(cosineSimilarity(a, a) - 1) < 1e-9);
});

test("exact fingerprint match ranks first with score 1", async () => {
  const store = new InMemoryIncidentStore();
  const log = "src/api/users.ts:14:10 - error TS2305: Module has no exported member 'getSessionUser'.";
  await seedPattern(store, log, "type-error", "renamed export");
  const retriever = new PatternRetriever(store, embedder);
  const results = await retriever.retrieve({ repository: "owner/repo", logExcerpt: log });
  assert.equal(results[0].matchType, "exact-fingerprint");
  assert.equal(results[0].score, 1);
});

test("a similar failure is retrieved by embedding similarity", async () => {
  const store = new InMemoryIncidentStore();
  await seedPattern(
    store,
    "tsconfig.json - error TS5023: Unknown compiler option 'strictNullCheck'.",
    "build-config",
    "misspelled compiler option",
  );
  const retriever = new PatternRetriever(store, embedder);
  const results = await retriever.retrieve({
    repository: "owner/repo",
    logExcerpt: "tsconfig.json - error TS5023: Unknown compiler option 'noImplicitAnyy'.",
    minScore: 0.1,
  });
  assert.ok(results.length >= 1);
  assert.equal(results[0].pattern.category, "build-config");
});

test("rejected patterns are excluded unless explicitly requested", async () => {
  const store = new InMemoryIncidentStore();
  const log = "error TS2305: Module has no exported member 'x'.";
  const pattern = await seedPattern(store, log, "type-error", "renamed export");
  await store.rejectPattern(pattern.id, "incorrect");
  const retriever = new PatternRetriever(store, embedder);
  const byDefault = await retriever.retrieve({ repository: "owner/repo", logExcerpt: log });
  assert.equal(byDefault.length, 0);
  const explicit = await retriever.retrieve({
    repository: "owner/repo",
    logExcerpt: log,
    trustLevels: ["rejected"],
  });
  assert.equal(explicit.length, 1);
});

test("postgres similarity search uses pgvector cosine distance", async () => {
  const calls: Array<{ text: string; params?: unknown[] }> = [];
  const store = new PostgresIncidentStore(async (text, params) => {
    calls.push({ text, params });
    return { rows: [] };
  });
  await store.searchPatternsByEmbedding("owner/repo", [0.1, 0.2], 3);
  assert.ok(calls[0].text.includes("embedding <=> $2::vector"));
  assert.ok(calls[0].text.includes("trust_level <> 'rejected'"));
  assert.deepEqual(calls[0].params, ["owner/repo", "[0.1,0.2]", false, 3]);
});

test("retriever uses store vector search when available instead of listing all patterns", async () => {
  const calls: string[] = [];
  const store = new PostgresIncidentStore(async (text) => {
    calls.push(text);
    if (text.includes("embedding <=>")) {
      return {
        rows: [
          {
            id: "pat-1",
            repository: "owner/repo",
            fingerprint: "other",
            category: "build-config",
            root_cause: "misspelled option",
            verified_fix_summary: null,
            trust_level: "unverified",
            first_seen_at: "2026-12-27T00:00:00Z",
            last_seen_at: "2026-12-27T00:00:00Z",
            occurrence_ids: ["occ-1"],
            score: 0.88,
          },
        ],
      };
    }
    return { rows: [] };
  });
  const retriever = new PatternRetriever(store, embedder);
  const results = await retriever.retrieve({
    repository: "owner/repo",
    logExcerpt: "tsconfig error",
    limit: 3,
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].matchType, "similarity");
  assert.deepEqual(results[0].pattern.occurrenceIds, ["occ-1"]);
  assert.ok(calls.some((text) => text.includes("embedding <=>")));
  assert.ok(!calls.some((text) => text.includes("order by last_seen_at")));
});
