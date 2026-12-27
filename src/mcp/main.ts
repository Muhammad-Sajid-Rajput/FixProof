import { InMemoryIncidentStore } from "../memory/store.ts";
import { createPostgresStore } from "../memory/postgres-store.ts";
import { runMcpStdio } from "./server.ts";

/**
 * MCP entry point. With DATABASE_URL set, memory is PostgreSQL.
 * Without it, an empty in-memory store is used and the server says so
 * on stderr, so an empty result is never mistaken for real memory.
 */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("fixproof mcp: DATABASE_URL not set, using empty in-memory store");
}
const store = databaseUrl
  ? await createPostgresStore(databaseUrl)
  : new InMemoryIncidentStore();
await runMcpStdio(store);
