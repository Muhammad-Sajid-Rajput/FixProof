# Diagnosis agent

Phase 4. The agent proposes; it never decides. The proof gate decides
whether a patch is real, and a human decides whether it merges.

## Bounds, enforced in code

- Maximum 8 steps, 12 tool calls, 60,000 total tokens, 120 seconds.
  Exceeding any budget fails the run instead of degrading quietly.
- Tools are read-only: read_file, search_code, retrieve_memory. There
  is no write tool. File paths are confined to the repository root and
  results are size-capped.
- The agent must finish with submit_diagnosis: a category from the
  fixed list, confidence between 0 and 1, a root cause, and non-empty
  evidence. Invalid submissions are refused by validation, not by
  prompt politeness.
- A proposed patch may not touch workflow files, test files,
  node_modules, or git internals, and may not escape the repository.
  The test-file rule was added after the first live incident on
  2026-12-30, where the agent edited a test expectation to match buggy
  source and the proof gate passed; the fix must be in source code.
- A patch may not remove exported names from a JS/TS file. Patch
  content replaces the whole file, and on 2027-01-02 a live patch on
  the portfolio repository fixed the failing function but deleted
  three sibling exports the app imports. Tests covering only the
  fixed function passed, so the proof gate passed; human review of
  the draft PR caught it. The guardrail compares exported names
  before and after at agent validation, before proof, and before
  draft PR creation, and rejects removals by name. Adding exports
  is allowed. It does not catch changed signatures or behaviour of
  preserved exports; the proof gate and human review still matter.
- Retrieved memory is evidence, not proof. The system prompt says so,
  and the Phase 3 experiment showed why: similarity memory overriding
  a correct diagnosis cost 13.3 points of accuracy.

## Providers and keys

Two adapters behind one interface: Gemini (default) and any
OpenAI-compatible endpoint. Selection is by environment:

- FIXPROOF_PROVIDER: gemini or openai
- FIXPROOF_MODEL: optional, defaults gemini-3.5-flash-lite or gpt-4o-mini
- GEMINI_API_KEY or OPENAI_API_KEY: the key, read from the environment
  only, never logged, never in the repository or chat
- FIXPROOF_BASE_URL: optional, for OpenAI-compatible endpoints
- FIXPROOF_PRICE_INPUT_PER_MTOK and FIXPROOF_PRICE_OUTPUT_PER_MTOK:
  optional price overrides so published cost numbers state their basis

## The evaluation gate

The agent ships only if it beats the rule-based baseline on the
labelled dataset: 25 of 30, 83.3 percent.

    GEMINI_API_KEY=... npm run agent-eval

The harness reports agent accuracy, baseline accuracy, delta, estimated
cost per incident, and every miss. Agent errors count as wrong answers,
not crashes. Tools during evaluation are rooted at the fixture
directory so the agent cannot read the dataset answers in
eval/cases.json; an agent that can read the ground truth is copying,
not diagnosing.

Measured runs on gemini-3.5-flash-lite, 2026-12-28: first run 3.3
percent, because the model investigated until the step budget without
submitting; after forced convergence, 60.0 percent at an estimated
$0.0012 per incident, still below the 83.3 percent baseline. The agent
did correctly diagnose cases the baseline called unknown, so the
shipped design is hybrid: confident rules answer first, the agent
handles ambiguous cases only, with category definitions in the prompt.
Hybrid evaluation is pending free-tier quota reset. Until a measured
run beats 83.3 percent, the baseline remains the shipped diagnoser.

## Measured hybrid result (2026-12-28)

Hybrid, rules first and agent for ambiguous cases, on
gemini-3.5-flash-lite: **93.3% (28/30)**, beating the 83.3% baseline
by 10.0 points, estimated cost $0.0004 per incident. The only misses
are fp-011 and fp-027, both confident rules calls the hybrid never
sends to the agent. An earlier same-day run scored 80.0% with three
quota failures; the fallback to the rules diagnosis on agent error
was added after that run, with failures still reported. Seeded
dataset: a gate against the baseline, not a real-world accuracy
claim. The hybrid is now the shipped diagnoser design, with the
baseline as its rules layer and fallback.
