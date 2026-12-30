import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runProof, validatePatch, validatePatchPath, type Patch } from "../src/proof-runner.ts";
import { localProcessRunner } from "../src/sandbox.ts";

const here = dirname(fileURLToPath(import.meta.url));
const fixtureDir = join(here, "..", "fixtures", "pricing-discount");
const base = {
  fixtureDir,
  targetedTests: ["tests/pricing.test.ts"],
  runner: localProcessRunner(),
  skipInstall: true,
};

const correctPatch: Patch = {
  summary: "round to two decimals",
  files: [
    {
      path: "src/pricing.ts",
      content:
        "export function applyDiscount(price: number, percent: number): number {\n" +
        "  return Math.round(price * (1 - percent / 100) * 100) / 100;\n}\n" +
        "export function formatPrice(price: number): string {\n" +
        "  return `$${price.toFixed(2)}`;\n}\n",
    },
  ],
};

test("correct manual patch is proven from actual execution", async () => {
  const result = await runProof({ ...base, patch: correctPatch });
  assert.equal(result.executionMode, "local-process");
  assert.equal(result.card.reproducedBefore, true);
  assert.equal(result.card.targetedPassAfter, true);
  assert.equal(result.card.regressionPassAfter, true);
  assert.equal(result.card.verdict, "proven");
  assert.match(result.fingerprint, /^[0-9a-f]{16}$/);
});

test("incorrect patch cannot receive a proven verdict", async () => {
  const wrong: Patch = {
    summary: "round down",
    files: [
      {
        path: "src/pricing.ts",
        content: correctPatch.files[0].content.replace(
          "Math.round(price * (1 - percent / 100) * 100) / 100",
          "Math.floor(price * (1 - percent / 100))",
        ),
      },
    ],
  };
  const result = await runProof({ ...base, patch: wrong });
  assert.equal(result.card.reproducedBefore, true);
  assert.equal(result.card.targetedPassAfter, false);
  assert.notEqual(result.card.verdict, "proven");
});

test("patch that fixes targeted tests but breaks the suite is rejected", async () => {
  const breaking: Patch = {
    summary: "fix discount, break formatting",
    files: [
      {
        path: "src/pricing.ts",
        content: correctPatch.files[0].content.replace(
          "`$${price.toFixed(2)}`",
          "`$${price}`",
        ),
      },
    ],
  };
  const result = await runProof({ ...base, patch: breaking });
  assert.equal(result.card.targetedPassAfter, true);
  assert.equal(result.card.regressionPassAfter, false);
  assert.equal(result.card.verdict, "rejected");
});

test("patches may not edit workflows or escape the workspace", () => {
  for (const forbidden of [
    ".github/workflows/ci.yml",
    ".github\\workflows\\ci.yml",
    "node_modules/pkg/index.js",
    ".git/config",
  ]) {
    assert.throws(
      () => validatePatch({ summary: "x", files: [{ path: forbidden, content: "" }] }),
      /may not modify/,
    );
  }
  for (const escape of ["../outside.ts", "a/../../outside.ts", "/etc/passwd", "C:\\Windows\\win.ini"]) {
    assert.throws(
      () => validatePatch({ summary: "x", files: [{ path: escape, content: "" }] }),
      /escapes/,
    );
  }
});

test("sandbox infrastructure failures never count as reproduced failures", async () => {
  const brokenRunner = {
    mode: "docker" as const,
    async run() {
      return {
        command: ["docker", "run"],
        exitCode: 1,
        timedOut: false,
        infraError: true,
        durationMs: 5,
        output: "failed to connect to the docker API",
      };
    },
  };
  await assert.rejects(
    runProof({ ...base, runner: brokenRunner, patch: correctPatch }),
    /infrastructure failure/,
  );
});

test("patch paths may not modify test files", () => {
  for (const path of [
    "tests/pricing.test.ts",
    "src/foo.test.ts",
    "src/foo.spec.tsx",
    "__tests__/a.ts",
    "test/a.ts",
    "src/__tests__/a.ts",
    "Tests/Pricing.Test.ts",
  ]) {
    assert.throws(() => validatePatchPath(path), /may not modify test files/, path);
  }
  assert.equal(validatePatchPath("src/pricing.ts"), "src/pricing.ts");
  assert.equal(validatePatchPath("src/contest.ts"), "src/contest.ts");
});
