import { scrubSecrets } from "../fingerprint.ts";
import type { QueryExecutor } from "../memory/postgres-store.ts";
import { ApprovalRegistry, type PendingIncident } from "./approval.ts";
import {
  deserializeEntry,
  serializeEntry,
  type StoredEntry,
} from "./registry.ts";

/**
 * PostgreSQL-backed approval registry. Entries load at startup, so a
 * host restart or redeploy with an ephemeral filesystem cannot lose
 * a proven fix that is still awaiting a human decision. Writes are
 * fire-and-forget with scrubbed error logging: a database hiccup
 * must never crash the webhook or approval request path, and the
 * in-memory entry stays authoritative until the next successful
 * write or restart reload.
 *
 * The query executor is injected so the SQL can be unit-tested with
 * a fake, while production wiring passes a pg Pool query function.
 */

export class PostgresApprovalRegistry extends ApprovalRegistry {
  private query: QueryExecutor;
  private log: (message: string) => void;
  private pendingWrites = new Set<Promise<void>>();

  constructor(
    query: QueryExecutor,
    log: (message: string) => void = (message) => console.error(message),
  ) {
    super();
    this.query = query;
    this.log = log;
  }

  /** Load every stored entry. Call once, before the server listens. */
  async init(): Promise<number> {
    const result = await this.query(
      `select entry from approval_entries order by updated_at asc`,
    );
    for (const row of result.rows) {
      const stored =
        typeof row.entry === "string"
          ? (JSON.parse(row.entry) as StoredEntry)
          : (row.entry as StoredEntry);
      this.restore(deserializeEntry(stored));
    }
    return result.rows.length;
  }

  override add(entry: PendingIncident): void {
    super.add(entry);
    this.persist(entry);
  }

  override async decide(
    ...args: Parameters<ApprovalRegistry["decide"]>
  ): ReturnType<ApprovalRegistry["decide"]> {
    const state = await super.decide(...args);
    const entry = this.get(args[1]);
    if (entry) this.persist(entry);
    return state;
  }

  setPrUrl(occurrenceId: string, prUrl: string): void {
    const entry = this.get(occurrenceId);
    if (entry) {
      entry.prUrl = prUrl;
      this.persist(entry);
    }
  }

  /** Wait for outstanding writes. Used by tests and shutdown paths. */
  async flush(): Promise<void> {
    await Promise.all([...this.pendingWrites]);
  }

  private persist(entry: PendingIncident): void {
    const write = this.query(
      `insert into approval_entries (occurrence_id, entry, updated_at)
       values ($1, $2::jsonb, now())
       on conflict (occurrence_id) do update
         set entry = excluded.entry, updated_at = now()`,
      [entry.incident.occurrenceId, JSON.stringify(serializeEntry(entry))],
    )
      .then(() => undefined)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.log(
          `fixproof: approval registry write failed for ${entry.incident.occurrenceId}: ${scrubSecrets(message)}`,
        );
      })
      .finally(() => {
        this.pendingWrites.delete(write);
      });
    this.pendingWrites.add(write);
  }
}
