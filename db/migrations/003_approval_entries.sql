-- FixProof approval registry entries, migration 003.
-- Pending approval entries live in PostgreSQL so a host restart or
-- redeploy with an ephemeral filesystem cannot lose a proven fix
-- that is still awaiting a human decision. The entry column holds
-- the serialized registry entry: repository, state, patch, diagnosis,
-- and proof card. Raw proof step output is never stored here.

create table if not exists approval_entries (
  occurrence_id text primary key,
  entry jsonb not null,
  updated_at timestamptz not null default now()
);
