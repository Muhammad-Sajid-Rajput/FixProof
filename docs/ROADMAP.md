# FixProof roadmap

Each phase is an independent, testable module. A phase is done when its
tests pass and its behaviour is verified, not when its code exists.

Working agreement: every phase is pushed in chunks, one coherent module
per commit, with tests passing before each chunk. No bulk snapshot for a
whole phase. (Phases 1, 2, and the dataset growth predate this rule.)

## Phase 1: Evaluation foundation (in progress)

- [x] Domain types and trust levels
- [x] Deterministic failure fingerprinting
- [x] Rule-based baseline diagnoser
- [x] Proof gate (proven / not-proven / rejected)
- [x] Metrics, including memory on/off comparison
- [x] Dataset validation and evaluation runner
- [x] 30 seeded labelled failures across 10 categories, including
  misleading logs; baseline 25 of 30, not tuned to the new cases
- [ ] Grow toward 50 cases with failures the authors did not seed
- [ ] Fixture repositories each seeded case can actually run against

## Phase 2: Proof protocol in a sandbox (core built)

- [x] Docker sandbox runner: no secrets, no network for tests,
  capabilities dropped, CPU/memory/process/time limits
- [x] Labelled local-process fallback for machines without Docker
- [x] Dependency install isolated: lockfile only, lifecycle scripts off
- [x] Reproduce, patch with path guardrails, targeted tests, full suite
- [x] Proof card from real runs; incorrect patch cannot be proven
- [ ] Acceptance run inside real Docker on a Docker host
- [ ] Fixture repositories for the remaining seeded cases

## Phase 3: Incident memory

- PostgreSQL with pgvector; incident_occurrences (append-only) separated
  from failure_patterns (reusable knowledge), see docs/SCHEMA.md
- Verified, rejected, and unverified records kept distinct
- Retrieval by fingerprint and embedding similarity
- Memory on/off experiment on the labelled dataset

## Phase 4: Diagnosis agent

- Tool-calling agent with bounded tools (read files, search, propose patch)
- Must beat the rule-based baseline on the dataset before it ships
- Cost per incident measured and published

## Phase 5: GitHub integration and approval

- GitHub App with least-privilege permissions, webhook ingestion
- Human approval UI with the proof card; draft PR only after approval
- Seeded demo repository so anyone can watch a full incident end to end

## Phase 6: MCP retrieval and publication

- MCP server exposing incident-memory retrieval to other tools
- Published evaluation report; only then does FixProof replace NovaMind
  AI on the CV and portfolio
