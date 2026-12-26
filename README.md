# FixProof

AI CI failure diagnosis and verified repair for TypeScript/Node
repositories on GitHub Actions.

Most tools that "fix CI with AI" ask you to trust the patch. FixProof is
built around the opposite rule: **a fix is only proposed after it is
proven**. The failure is reproduced in a sandbox, the patch is applied,
targeted and regression tests run, and only a proven fix reaches a human
as a draft pull request with a proof card. Nothing auto-merges, ever.

## Why it is different

- **Incident memory with trust levels.** Every past failure is stored as
  a small provenance-bearing record (fingerprint, root cause, fix, tests,
  commit/PR links), labelled verified, rejected, or unverified. Memory
  helps diagnosis; it never replaces verification.
- **Reproduce, then prove.** Green tests without a reproduced failure
  prove nothing, and the proof gate says so.
- **Published evaluation.** A labelled dataset of seeded failures scores
  every diagnoser the same way: root-cause accuracy, verified-fix rate,
  false-fix rate, regression rate, cost per incident, and memory on
  versus memory off.

## Status: Phase 1, evaluation foundation

Built and tested so far, deliberately before any agent:

- `src/types.ts`: the domain contract every later layer speaks.
- `src/fingerprint.ts`: deterministic failure fingerprints that survive
  timestamps, runner paths, and line-number drift.
- `src/classifier.ts`: a rule-based baseline diagnoser. It is the floor
  the agent must beat, measured on the same dataset.
- `src/proof.ts`: the proof gate (proven / not-proven / rejected).
- `src/metrics.ts`: evaluation metrics, including the memory on/off
  comparison. Rates with no data are null, never zero.
- `src/dataset.ts`, `src/runner.ts`: dataset validation and the
  evaluation runner.
- `eval/cases.json`: 12 seeded, labelled failures (target: 30 to 50,
  including harder cases where the log misleads).

Not built yet: GitHub App and webhooks, PostgreSQL/pgvector incident
memory, the diagnosis agent, the Docker sandbox, the approval UI, MCP
retrieval. See `docs/ROADMAP.md`.

## Run it

Requires Node 22.6 or newer. No dependencies to install.

```bash
npm test    # unit tests
npm run eval  # score the baseline diagnoser, writes eval/report.md
```

## Honesty notes

- Seeded cases have clear log signals. A high baseline score is a sanity
  check on the harness, not a real-world accuracy claim.
- No metric is published until the dataset reaches 30 to 50 cases and
  fixes are verified in the sandbox.
- Version one is TypeScript/Node and GitHub Actions only. No other CI
  systems, no billing, no teams, no auto-merge.
