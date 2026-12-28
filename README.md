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

## Status: all six phases built, measured where it counts

- **Evaluation foundation.** 30 seeded, labelled failures across 10
  categories. Rule-based baseline scores 25 of 30 (83.3%) and was not
  tuned to the cases.
- **Proof protocol.** Sandbox runner (Docker with no network, no
  secrets, resource limits, plus a labelled local-process fallback),
  reproduce then patch then targeted tests then full suite. A correct
  seeded patch is proven, an incorrect one is refused.
- **Incident memory.** PostgreSQL/pgvector schema separating
  occurrences from patterns, trust levels, retrieval with rejected
  patterns excluded by default, and a measured memory on/off
  experiment: lexical similarity memory did not help yet, and the
  report says so.
- **Diagnosis agent.** Bounded tool loop, forced convergence, cost
  accounting, evaluation gate with a dataset-leakage guard. Measured
  on a lite model: 60.0% alone, below the baseline. The hybrid
  (rules first, agent for ambiguous cases, rules fallback on agent
  error) measured 93.3% on 2026-12-28, beating the baseline by
  10.0 points at an estimated $0.0004 per incident.
- **GitHub integration and approval.** Signed webhook ingestion,
  incident pipeline, least-privilege GitHub App client that opens a
  draft PR only after human approval (no merge path exists),
  proof-card-first approval UI with an incident timeline view, and a
  seeded end-to-end demo.
- **MCP retrieval and published evaluation.** Read-only MCP tools over
  incident memory, and `docs/EVALUATION.md` generated from measured
  runs only. Pending runs claim no number.

Docs: `docs/PRD.md`, `docs/TRD.md`, `docs/ROADMAP.md`,
`docs/SCHEMA.md`, `docs/SANDBOX.md`, `docs/AGENT.md`,
`docs/GITHUB.md`, `docs/MCP.md`, `docs/EVALUATION.md`.

## Run it

Requires Node 22.6 or newer.

```bash
npm install
npm test            # unit and integration tests
npm run typecheck   # tsc --noEmit
npm run eval        # score the baseline diagnoser
npm run demo        # one seeded incident end to end, with approval page
npm run mcp         # read-only MCP server over stdio
npm run agent-eval  # agent or hybrid against the baseline (needs a model key)
```

## Honesty notes

- Seeded cases have clear log signals. A high baseline score is a sanity
  check on the harness, not a real-world accuracy claim.
- No metric is published as a real-world claim until fixes are verified
  in the sandbox and the dataset includes failures its authors did not seed.
- Version one is TypeScript/Node and GitHub Actions only. No other CI
  systems, no billing, no teams, no auto-merge.
