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
- A proposed patch may not touch workflow files, node_modules, or git
  internals, and may not escape the repository.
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

Status at Phase 4 chunk 4: harness built and unit-tested with scripted
models, 68 tests passing. A real model run is pending an API key in the
operator environment. Until that run beats 83.3 percent, the baseline
remains the shipped diagnoser and no agent accuracy is claimed.
