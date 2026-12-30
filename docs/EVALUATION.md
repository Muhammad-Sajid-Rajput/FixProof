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
- **Hybrid, rules first, agent for ambiguous** (2026-12-28, model gemini-3.5-flash-lite): 93.3% (28/30), estimated cost $0.0004 per incident. Clean run after quota reset, with rules fallback on agent error. An earlier same-day run scored 80.0% with three quota failures and is not the settled number. Only misses: fp-011 and fp-027, both confident rules calls.

The hybrid beat the baseline in its measured run and is the shipped
diagnoser design, with the baseline as its rules layer and fallback.
The agent alone does not beat the baseline.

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

## Live incidents

- **2026-12-30, Muhammad-Sajid-Rajput/fixproof-demo, workflow run 52716207949**: Seeded pricing rounding bug: applyDiscount rounded to whole units, so the targeted test failed in CI.
  - Hosting: Server run locally through a tunnel because Render free services were suspended until 2027-01-01 after the December free hours were used.
  - Chain: Webhook delivered, occurrence recorded, worker diagnosis and patch, proof verdict proven in local-process mode, human approved, draft PR #1 opened.
  - Outcome: false fix caught by human review. Human review caught a wrong-direction patch: it edited the test expectation instead of fixing the source. Draft PR #1 was closed without merging. This is not a verified fix, and no verified-fix rate is claimed from one incident.
  - Follow-up: Guardrail added the same day rejecting patches that modify test files (commit 6dd10d9).

## Targets, not results

- Dataset grown to 50 cases including failures the authors did not seed: target, not measured.
- Memory on/off delta positive with a semantic embedder: target, not measured.
