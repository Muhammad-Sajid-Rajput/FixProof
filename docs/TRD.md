# FixProof Technical Requirements Document

Status: living document. Last updated 2026-12-29, after Phases 1 to 6
implementation and live-wiring fixes. Where this document and the code
disagree, the code and its tests win and this document gets fixed.

## System architecture overview

Six layers, each independently testable, built in dependency order:

1. Evaluation: labelled dataset, baseline diagnoser, metrics. Built
   first so every later claim has a number to beat.
2. Proof protocol: sandbox runner and proof gate. A patch is proven
   only when the failure reproduces before it, targeted tests pass
   after it, and the full suite passes after it.
3. Incident memory: PostgreSQL with pgvector. Occurrences are
   append-only facts; patterns are reusable knowledge with trust
   levels; proof runs keep verification history.
4. Diagnosis agent: bounded tool-calling agent, Phase 4. It proposes;
   the proof gate decides.
5. GitHub integration and approval UI: least-privilege GitHub App,
   webhooks, human approval, draft pull request, Phase 5.
6. MCP retrieval and published evaluation, Phase 6.

Runtime today: Node 22 or newer, TypeScript with type stripping, one
dependency (pg). No framework yet; the approval UI arrives in Phase 5.

## Frontend responsibilities

Phase 5, not built yet. One real screen: the approval view showing the
failure, diagnosis, retrieved incidents, patch diff, and proof card
with the three proof legs and execution mode. Approve, reject as
incorrect, and reject by preference are distinct actions because they
mean different things to memory and metrics. Design direction is shown
and approved before implementation. Web, not mobile.

## Backend responsibilities

- Ingest workflow failures idempotently; fingerprint the failure signal
  from normalized log lines so the same failure matches across runs.
- Diagnose category and root cause; retrieve incident patterns by exact
  fingerprint first, embedding similarity second, rejected excluded.
- Run patches only inside the sandbox; never execute repository code on
  the host outside the labelled local-process fallback used in tests.
- Enforce the proof gate in code and in the database: a proven verdict
  with a false leg is not storable.
- Promote a pattern to verified only with a proven verdict and human
  approval. Repetition never promotes trust.
- Create a draft pull request only after approval. No merge path
  exists in v1.

## Database schema proposal

Implemented in db/migrations/001_incident_memory.sql, described in
docs/SCHEMA.md:

- incident_occurrences: id, pattern_id, repository, fingerprint,
  commit_sha, workflow_run_id, workflow_name, failing_command,
  log_excerpt, occurred_at. Unique on repository, workflow_run_id,
  fingerprint for idempotent ingestion.
- failure_patterns: id, repository, fingerprint, category, root_cause,
  verified_fix_summary, trust_level, embedding vector(1536),
  first_seen_at, last_seen_at. Unique on repository and fingerprint.
  A check constraint forbids verified without a fix summary.
- proof_runs: id, occurrence_id, pattern_id, verdict,
  reproduced_before, targeted_pass_after, regression_pass_after,
  execution_mode, patch_summary, human_rejection_kind. A check
  constraint enforces the proof gate.

Indexes: pattern lookup, occurrences by pattern and by repository and
time, patterns by repository and trust, HNSW cosine index on embedding.

Live verification against a PostgreSQL host with pgvector is pending;
the SQL is unit-tested and the store logic is tested against an
in-memory implementation and a fake query executor. This limit is
stated, not hidden.

## API structure

Planned for Phase 5, contracts before code:

- Webhook receiver for workflow_run completed events, signature
  verified, ingestion idempotent.
- Incident read API: occurrence, diagnosis, retrieved patterns, proof
  card, status.
- Approval actions: approve, reject incorrect, reject preference, each
  recorded with actor and timestamp.
- MCP tools in Phase 6: search incidents, get pattern, get proof card.
  Read-only; MCP never approves or merges.

## Authentication strategy

- GitHub App installation tokens, least privilege: read workflow runs
  and repository contents, write only draft pull requests after human
  approval. No workflow file modification permission.
- Webhook signatures verified before any processing.
- Approval UI behind GitHub OAuth; the approver identity is recorded.
- Secrets live in the deployment environment or secure vault, never in
  the repository, logs, or chat. Sandbox phases receive no GitHub
  credentials at all.

## Third-party dependencies

- pg, the PostgreSQL driver. The only runtime dependency today.
- PostgreSQL with pgvector for incident memory.
- Docker for sandbox execution. Runner flags are unit-tested; a real
  in-Docker acceptance run is pending a Docker host, and proof cards
  state the execution mode honestly.
- Gemini and OpenAI-compatible providers for the Phase 4 agent, behind
  one interface, keys from the environment only, cost per incident
  estimated from a stated price table. Real model evaluation run
  pending an operator API key; see docs/AGENT.md.
- An embedding model may replace the deterministic hashing embedder
  behind the same interface, only if the memory on/off experiment
  improves. Current measured delta with lexical memory: 0.0 percent.

## Sandbox and security requirements

Detail in docs/SANDBOX.md. Summary: tests run with no network, all
capabilities dropped, no new privileges, read-only root filesystem,
non-root user, CPU, memory, process, and time limits. Dependency
install is a separate phase: lockfile only, npm ci with scripts
disabled, fail closed without a lockfile, controlled cache, environment
whitelist, network during install only. Patch guardrails forbid
touching workflow files, node_modules, and git internals, and forbid
path escape from the fixture.

## Scalability considerations

v1 is deliberately small: one repository scope, full test suite for
regression, synchronous proof runs. Known scaling seams, in order:
queue-backed proof runs when concurrency matters, affected-test
selection only with regression evidence, embedding index already in
place, occurrence table partitioned by time only if volume demands it.
Cost controls: bounded agent steps, per-incident token and sandbox time
budgets, cost per incident published with the evaluation.

## Testing and verification strategy

Every phase is an independent, testable module, pushed to GitHub in
chunks, one coherent module per commit, tests passing before each
chunk. Current state: 108 unit/integration tests passing. Evaluation claims
come from the labelled dataset and the memory on/off experiment, rerun
on demand. Anything not verified against a live service is labelled as
such in the roadmap and in user-facing reports.
