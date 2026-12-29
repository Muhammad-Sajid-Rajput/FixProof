# Incident memory schema direction

Phase 3 implements this in PostgreSQL with pgvector. Migrations
`db/migrations/001_incident_memory.sql` and
`db/migrations/002_approvals_and_eval_runs.sql` are the source of truth.
The key decision, from external review of the build plan: separate
incident occurrences from reusable failure memory.

## incident_occurrences

Every individual GitHub failure, append-only, never overwritten:

- id, repository, fingerprint
- commit SHA, workflow run id, workflow name, failing command
- occurred at timestamp, log excerpt reference
- pattern_id, nullable until matched

The same failure happening five times keeps five occurrence rows, each
with its own proof history.

## failure_patterns

Reusable knowledge distilled from one or more occurrences:

- id, repository, fingerprint, category
- root cause, verified fix summary (small patch reference, never the
  full codebase)
- trust level: verified, rejected, or unverified, kept distinct
- embedding for similarity retrieval (pgvector)
- first seen, last seen, occurrence count derived from occurrences

Retrieval reads patterns and links back to supporting occurrences for
provenance. A pattern is promoted to verified only by a proven fix and
human approval, never by repetition alone.

## Evaluation records

Fix outcomes record human rejection with its kind (incorrect,
preference, other), merge state, and post-merge regression or revert,
so false-fix rate, human rejection rate, proof failure rate, and
post-merge regression rate publish as separate numbers.

## proof_runs

Verification history per occurrence: verdict, the three proof legs,
execution mode (docker or local-process), patch summary, and human
rejection kind. A database check constraint enforces the proof gate:
a proven verdict with a false leg is not storable.
