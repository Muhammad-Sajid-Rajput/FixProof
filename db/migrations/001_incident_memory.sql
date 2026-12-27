-- FixProof incident memory, migration 001.
--
-- Occurrences are append-only facts: every individual GitHub failure.
-- Patterns are reusable knowledge distilled from occurrences.
-- Proof runs keep the verification history of each occurrence.
-- One pattern, many occurrences, many proof runs.

create extension if not exists pgcrypto;
create extension if not exists vector;

create table if not exists failure_patterns (
  id uuid primary key default gen_random_uuid(),
  repository text not null,
  fingerprint text not null,
  category text not null check (category in (
    'type-error', 'syntax-error', 'test-assertion', 'snapshot-mismatch',
    'missing-dependency', 'lint', 'build-config', 'runtime-error',
    'environment', 'timeout', 'unknown'
  )),
  root_cause text not null,
  verified_fix_summary text,
  trust_level text not null default 'unverified'
    check (trust_level in ('verified', 'rejected', 'unverified')),
  -- A pattern may only call itself verified when it carries the fix
  -- that was proven. Repetition alone never promotes trust.
  check (trust_level <> 'verified' or verified_fix_summary is not null),
  embedding vector(1536),
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (repository, fingerprint)
);

create table if not exists incident_occurrences (
  id uuid primary key default gen_random_uuid(),
  pattern_id uuid references failure_patterns (id) on delete restrict,
  repository text not null,
  fingerprint text not null,
  commit_sha text not null,
  workflow_run_id text not null,
  workflow_name text not null,
  failing_command text not null,
  log_excerpt text not null,
  occurred_at timestamptz not null,
  created_at timestamptz not null default now(),
  -- Idempotent ingestion: the same failure in the same workflow run
  -- is recorded once, however many times the webhook is delivered.
  unique (repository, workflow_run_id, fingerprint)
);

create table if not exists proof_runs (
  id uuid primary key default gen_random_uuid(),
  occurrence_id uuid not null
    references incident_occurrences (id) on delete restrict,
  pattern_id uuid references failure_patterns (id) on delete restrict,
  verdict text not null
    check (verdict in ('proven', 'not-proven', 'rejected')),
  reproduced_before boolean not null,
  targeted_pass_after boolean not null,
  regression_pass_after boolean not null,
  execution_mode text not null
    check (execution_mode in ('docker', 'local-process')),
  patch_summary text not null,
  human_rejection_kind text
    check (human_rejection_kind in ('incorrect', 'preference', 'other')),
  created_at timestamptz not null default now(),
  -- The database enforces the proof gate too: a proven verdict with a
  -- false leg is not storable, whatever the application code does.
  check (
    verdict <> 'proven'
    or (reproduced_before and targeted_pass_after and regression_pass_after)
  )
);

create index if not exists idx_occurrences_pattern
  on incident_occurrences (pattern_id);
create index if not exists idx_occurrences_repository_time
  on incident_occurrences (repository, occurred_at desc);
create index if not exists idx_patterns_repository_trust
  on failure_patterns (repository, trust_level);
create index if not exists idx_proof_runs_occurrence
  on proof_runs (occurrence_id);
-- Cosine similarity retrieval over pattern embeddings.
create index if not exists idx_patterns_embedding
  on failure_patterns using hnsw (embedding vector_cosine_ops);

create or replace function set_updated_at() returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_failure_patterns_updated_at on failure_patterns;
create trigger trg_failure_patterns_updated_at
  before update on failure_patterns
  for each row execute function set_updated_at();
