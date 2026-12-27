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

## Status: Phase 2 core, proof protocol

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
- `eval/cases.json`: 30 seeded, labelled failures across 10 categories,
  including misleading logs (a tsconfig fault carrying a TS error code,
  a timezone test that looks like an assertion failure). The rule-based
  baseline scores 25 of 30. It was not tuned to the new cases.

Phase 2 core is built: `src/sandbox.ts` (Docker runner with no-network,
no-secrets, resource limits, plus a labelled local-process fallback),
`src/proof-runner.ts` (reproduce, patch, targeted tests, full suite,
proof card from actual execution), a seeded pricing fixture, and an
acceptance script proving a correct patch is proven and an incorrect
patch is refused. See `docs/SANDBOX.md`. Docker execution itself is
verified by unit-tested command construction; the acceptance run on a
machine without Docker uses the local-process fallback and says so.

Review improvements folded in: incident occurrences separated from
failure patterns (`docs/SCHEMA.md`), false-fix rate separated from
human rejection, proof failure, and post-merge regression rates,
dependency installation isolated with lifecycle scripts disabled, and
full-suite regression testing for version one.

Not built yet: GitHub App and webhooks, PostgreSQL/pgvector incident
memory, the diagnosis agent, the approval UI, MCP retrieval.
Product requirements live in `docs/PRD.md`, technical requirements in
`docs/TRD.md`, the agent design in `docs/AGENT.md, docs/GITHUB.md`, and the phase
plan in `docs/ROADMAP.md`.

## Run it

Requires Node 22.6 or newer. No dependencies to install.

```bash
npm test    # unit tests
npm run eval  # score the baseline diagnoser, writes eval/report.md
npm run acceptance  # Phase 2 proof protocol acceptance test
```

## Honesty notes

- Seeded cases have clear log signals. A high baseline score is a sanity
  check on the harness, not a real-world accuracy claim.
- No metric is published as a real-world claim until fixes are verified
  in the sandbox and the dataset includes failures its authors did not seed.
- Version one is TypeScript/Node and GitHub Actions only. No other CI
  systems, no billing, no teams, no auto-merge.
