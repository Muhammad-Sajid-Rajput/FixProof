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

## Phase 3: Incident memory (all five chunks built)

- [x] Chunk 1: PostgreSQL/pgvector schema and migration;
  incident_occurrences (append-only) separated from failure_patterns
  (reusable knowledge), proof_runs with a database proof-gate check,
  see docs/SCHEMA.md
- [x] Chunk 2: incident store (in-memory and PostgreSQL implementations);
  idempotent occurrence ingestion, verified/rejected/unverified kept
  distinct, promotion only with a proven verdict and human approval
- [ ] Live verification against a PostgreSQL host with pgvector
- [x] Chunk 3: retrieval by exact fingerprint and embedding similarity;
  rejected patterns excluded by default, hashing embedder as the
  deterministic baseline behind an embedder interface
- [x] Chunk 4: memory on/off experiment, leave-one-out on 30 cases.
  Result: similarity memory overriding the baseline hurt accuracy
  (70.0% vs 83.3%); with the fill-in-only policy the delta is 0.0%.
  Lexical memory adds nothing on this dataset yet. A semantic embedder
  or exact-recurrence value must prove itself against this number.
- [x] Chunk 5: docs and roadmap update, including docs/PRD.md and
  docs/TRD.md as source-of-truth documents

## Phase 4: Diagnosis agent (all four chunks built)

- [x] Chunk 1: bounded agent contract and tools (read files, search,
  retrieve memory, submit diagnosis, propose patch); step, tool-call,
  token, and time budgets enforced in code
- [x] Chunk 2: Gemini and OpenAI-compatible providers behind one
  interface, keys from the environment only, cost estimation
- [x] Chunk 3: evaluation gate against the 83.3 percent baseline,
  cost per incident reported, dataset leakage guard on tool root
- [x] Chunk 4: docs, see docs/AGENT.md
- [x] Real model runs on gemini-3.5-flash-lite: 3.3 percent before
  forced convergence, 60.0 percent after, $0.0012 per incident
- [x] Hybrid rules-plus-agent evaluation: measured 93.3% (28/30) on
  gemini-3.5-flash-lite ($0.0004/incident), beating the 83.3% baseline.

## Phase 5: GitHub integration and approval (complete, chunks pushed 2026-12-28)

- Signed webhook ingestion, idempotent occurrences (chunk 1)
- Incident pipeline: diagnosis, memory, proof, human decision (chunk 2)
- GitHub App client, least-privilege token, draft PR only after approval, no merge path (chunk 3)
- Approval UI, proof card first, design chosen by the owner (chunk 4)
- Seeded end-to-end demo, npm run demo (chunk 5)
- Persistent approval registry, browser session auth, log fetching,
  secret scrubbing, and `onApproved` draft PR wiring implemented
- Open: live GitHub App registration and webhook-to-worker job runner

## Phase 6: MCP retrieval and publication (complete, chunks pushed 2026-12-28)

- Read-only MCP server: search_incidents, get_verified_fix, list_patterns (chunk 1)
- Published evaluation generated from measured runs only, hybrid measured 93.3%, beats baseline (chunk 2)
- Final docs pass (chunk 3)
- Open: live GitHub App, real Docker run, live PostgreSQL verification, dataset to 50 with unseeded failures, semantic embedder experiment

- MCP server exposing incident-memory retrieval to other tools
- Published evaluation report; only then does FixProof replace NovaMind
  AI on the CV and portfolio
