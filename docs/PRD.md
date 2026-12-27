# FixProof Product Requirements Document

Status: living document. Last updated 2026-12-27, after Phase 3 chunks
1 to 4. Measured numbers are labelled measured. Everything else is a
target or a plan, never a result.

## Problem statement

CI failures cost developers time twice: once to understand the failure,
and again to trust a proposed fix. AI coding tools now generate patches
quickly, but a plausible patch is not a proven patch. Reviewers still
carry the verification burden, and every incident starts from zero
because past failures and their verified fixes are not remembered in a
form the next diagnosis can use.

FixProof is an AI CI failure diagnosis and verified repair system for
TypeScript and Node repositories on GitHub Actions. Its promise is
narrow: diagnose the failure, propose a patch, prove the patch in an
isolated sandbox, remember the incident with a trust level, and let a
human approve before anything reaches the repository.

## Target user

Primary: a developer or small team maintaining a TypeScript or Node
repository with GitHub Actions CI, who wants failure triage that comes
with evidence instead of a guess.

Secondary: a reviewer deciding whether an AI-proposed fix is safe to
merge, who needs a proof card: what failed, why, what changed, and
what was verified.

Not the target: teams needing auto-merge, multi-language monorepo
repair, or a general coding agent. Those are non-goals for v1.

## Core user flows

1. A workflow run fails. FixProof receives the failure, records an
   incident occurrence, and fingerprints the failure signal.
2. Diagnosis: the system classifies the failure category and root
   cause, retrieving similar past incidents as evidence. Memory may
   inform the diagnosis; it never replaces verification.
3. Patch proposal: a bounded agent proposes a minimal patch. It cannot
   modify workflow files, cannot merge, and cannot widen its own
   permissions.
4. Proof: the patch is applied in an isolated sandbox. The failure must
   reproduce before the patch, targeted tests must pass after it, and
   the full test suite must pass after it. Any missing leg means the
   verdict is not proven.
5. Approval: a human sees the proof card and approves, rejects as
   incorrect, or rejects by preference. Only approval creates a draft
   pull request.
6. Memory update: the incident is stored as an occurrence linked to a
   failure pattern. The pattern becomes verified only with a proven
   verdict and human approval. An incorrect rejection marks it
   rejected. A preference rejection changes nothing about trust.

## Feature list

### MVP, in build order

- Labelled evaluation dataset and metrics before any agent (done,
  Phase 1, grown to 30 cases).
- Sandbox proof protocol with reproduce, targeted, and full-suite legs
  (done in local-process mode, Phase 2; real Docker run pending a
  Docker host).
- Incident memory: occurrences separated from patterns, trust levels,
  retrieval, memory on/off experiment (Phase 3 chunks 1 to 4 done;
  docs chunk pending at time of writing).
- Bounded diagnosis agent that must beat the rule-based baseline on the
  labelled dataset before it ships (Phase 4 built in four chunks;
  real model run pending an API key, baseline still shipped).
- GitHub App with least-privilege permissions, webhooks, approval UI,
  draft pull request only after human approval, seeded demo repository
  (Phase 5).
- MCP retrieval over incident memory and a published evaluation report
  (Phase 6).

### Future, only with evidence

- Affected-test selection instead of the full suite, only after data
  shows it does not miss regressions.
- Semantic embeddings replacing the lexical hashing embedder, only if
  the memory on/off experiment improves.
- Additional languages and CI systems, only after the TypeScript and
  GitHub Actions path is proven.

## Edge cases

- The same failure delivered twice by webhook: ingestion is idempotent
  per repository, workflow run, and fingerprint.
- The same failure recurring across runs: one pattern, many
  occurrences, all kept.
- A patch that fixes the targeted test and breaks the suite: verdict
  rejected, never proven.
- A failure that cannot be reproduced in the sandbox: verdict not
  proven, no proposal.
- Misleading logs where the loudest error is not the root cause: the
  dataset includes such cases and the baseline misses some honestly.
- Dependency installation running lifecycle scripts: install uses the
  lockfile with scripts disabled, no credentials, network only during
  install, tests always network-disabled.
- Memory retrieving a known-bad fix: rejected patterns are excluded
  from retrieval by default.
- Memory talking the system out of a correct diagnosis: measured in
  Phase 3. Similarity memory may only fill in when the baseline is
  unsure; exact fingerprint recurrence may override.

## Non-goals

- No auto-merge, ever, in v1.
- No CI systems other than GitHub Actions, no languages other than
  TypeScript and Node, in v1.
- No billing, teams, or multi-tenant product surface in v1.
- No claim of being the only AI CI repair tool. Competitors exist,
  including Pullfrog, Copilot cloud agent, and Semaphore self-healing.
  Differentiation is evidence-based memory with trust levels,
  reproduce-then-prove verification, human approval with a proof card,
  and published evaluation.

## Success metrics

Measured so far:

- Baseline root-cause accuracy on 30 labelled seeded cases: 25 of 30,
  83.3 percent. Five honest misses, classifier not tuned to the set.
- Memory on/off, leave-one-out: delta 0.0 percent with the lexical
  embedder and fill-in-only policy. Memory has not earned its place
  yet; that is a result, not a failure to hide.
- Proof protocol acceptance: correct manual patch proven, incorrect
  patch refused, in labelled local-process mode. Docker isolation not
  yet verified on a Docker host.
- Test suite: 68 tests passing at Phase 4 chunk 4.

Targets, not results:

- Diagnosis agent beats 83.3 percent on the dataset before shipping.
- Dataset grows toward 50 cases including failures the author did not
  seed.
- Published rates: verified-fix, false-fix, human rejection by kind,
  proof failure, post-merge regression, cost per incident, memory
  on/off delta.
- NovaMind AI leaves the CV and portfolio only when FixProof is live
  and measured.
