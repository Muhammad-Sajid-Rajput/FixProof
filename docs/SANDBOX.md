# Sandbox and proof protocol

Phase 2 core. The proof protocol reproduces a failure, applies a patch,
runs targeted tests, runs the complete test suite, and emits a proof
card from actual execution results.

## Execution modes, honestly labelled

- **docker** (production): throwaway container, no network during test
  execution, no secrets in the environment, all capabilities dropped,
  no-new-privileges, read-only root filesystem, non-root user, and CPU,
  memory, process, and time limits. Proof cards record this mode.
- **local-process** (development fallback): temp-directory copy,
  environment whitelist, timeout. This is not container isolation and
  proof cards say so. It exists so the protocol can be developed and
  tested on machines without Docker.

## Dependency installation

Installation is the dangerous step because npm lifecycle scripts run
arbitrary code. Rules:

- Install is a separate phase from test execution.
- `npm ci --ignore-scripts --no-audit --no-fund`, lockfile only. A
  repository without `package-lock.json` fails closed.
- No GitHub credentials or application secrets in the environment, in
  either phase. The environment is a whitelist, not a blacklist.
- A controlled cache directory is mounted for installs in Docker mode.
- Network may be enabled for the install phase only. Test execution
  always runs with `--network none`.

## Regression testing

Version one runs the complete test suite on seeded repositories.
Affected-test selection comes later, only with evidence that it selects
the relevant regression tests reliably. A patch whose targeted tests
pass but whose full suite breaks is rejected. A patch whose targeted
tests still fail is not-proven.

## Patch guardrails

A patch may only write ordinary files inside the workspace. Paths that
escape the workspace are refused, and `.github/`, `node_modules/`, and
`.git/` are forbidden: a patch that edits CI could make its own tests
pass, which would defeat the proof.

## Acceptance test

```bash
npm run acceptance
```

Seeded pricing fixture with a known rounding bug: reproduce the
failure, apply a correct manual patch and get a proven card, apply an
incorrect patch and verify it cannot receive a proven verdict.
