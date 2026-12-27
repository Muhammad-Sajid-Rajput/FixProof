# Published evaluation

Every number on this page comes from a completed run recorded in
`eval/measured.json`. Pending runs claim no number. Targets are
labelled as targets. Regenerate with `npm run publish-eval`.

## Dataset

30 seeded labelled failures. Seeded cases measure the system against known failures. They are not real-world accuracy.

## Diagnosis accuracy

- **Rule-based baseline** (2026-12-27): 83.3% (25/30).
- **Agent alone, first completed run** (2026-12-28, model gemini-3.5-flash-lite): 3.3% (1/30). 26 of 30 cases exhausted the step budget without submitting. Fixed by forced convergence.
- **Agent alone, after forced convergence** (2026-12-28, model gemini-3.5-flash-lite): 60.0% (18/30), estimated cost $0.0012 per incident.
- **Hybrid, rules first, agent for ambiguous**: pending. Scheduled after free-tier quota reset. No number is claimed until the run completes.

The shipped diagnoser is the rule-based baseline until a measured
hybrid run beats it. The agent alone does not.

## Memory on/off experiment (2026-12-27)

- Similarity memory overriding the baseline: 70.0%, worse than baseline alone.
- Fill-in-only policy delta: 0.0 points.
- Lexical hashing embedder. Similarity memory overriding the baseline hurt. Fill-in-only policy changed nothing. Memory value is unproven until a semantic embedder or exact-recurrence data beats this.

## Proof protocol

- Seeded fixture: `fixtures/pricing-discount`
- Correct patch verdict: proven
- Incorrect patch verdict: not-proven
- Execution mode so far: local-process fallback
- Docker-isolated proof is implemented and flag-tested, but no real in-Docker run has happened yet. The proof card labels its mode.

## Targets, not results

- Hybrid beats baseline 83.3% on the seeded set: target, not measured.
- Dataset grown to 50 cases including failures the authors did not seed: target, not measured.
- Memory on/off delta positive with a semantic embedder: target, not measured.
