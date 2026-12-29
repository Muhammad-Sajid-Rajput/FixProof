-- FixProof approvals, evaluation runs, and occurrence lifecycle status, migration 002.

alter table incident_occurrences
  add column if not exists status text not null default 'received'
  check (status in (
    'received', 'diagnosing', 'proving', 'awaiting-approval',
    'approved', 'rejected', 'pr-opened', 'failed'
  ));

create table if not exists approvals (
  id uuid primary key default gen_random_uuid(),
  occurrence_id uuid not null unique
    references incident_occurrences (id) on delete restrict,
  decision text not null
    check (decision in ('approve', 'reject-incorrect', 'reject-preference')),
  rejection_kind text
    check (rejection_kind in ('incorrect', 'preference', 'other')),
  reason text,
  pr_url text,
  merged boolean not null default false,
  post_merge_regression boolean not null default false,
  decided_at timestamptz not null default now()
);

create table if not exists eval_runs (
  id uuid primary key default gen_random_uuid(),
  diagnoser text not null,
  dataset text not null,
  metrics jsonb not null,
  cost_usd numeric(12, 6),
  memory_on boolean not null default false,
  created_at timestamptz not null default now()
);
