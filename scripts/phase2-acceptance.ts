import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatProofCard, runProof, type Patch } from "../src/proof-runner.ts";
import { dockerAvailable, dockerRunner, localProcessRunner } from "../src/sandbox.ts";

/**
 * Phase 2 acceptance test, exactly as specified in review:
 * seeded repo with a known failure, reproduce it, apply a manually
 * supplied patch, run targeted tests, run the full suite, generate a
 * proof card from actual execution, and verify an incorrect patch
 * cannot receive a proven verdict.
 *
 * Uses Docker when available. Without Docker it runs in the labelled
 * local-process fallback and says so on every proof card.
 */

const here = dirname(fileURLToPath(import.meta.url));
const fixtureDir = join(here, "..", "fixtures", "pricing-discount");
const runner = (await dockerAvailable()) ? dockerRunner() : localProcessRunner();
console.log(`Execution mode: ${runner.mode}\n`);

const correctPatch: Patch = {
  summary: "Round discounted prices to two decimal places",
  files: [
    {
      path: "src/pricing.ts",
      content: `export function applyDiscount(price: number, percent: number): number {
  return Math.round(price * (1 - percent / 100) * 100) / 100;
}

export function formatPrice(price: number): string {
  return \`$\${price.toFixed(2)}\`;
}
`,
    },
  ],
};

const incorrectPatch: Patch = {
  summary: "Round discounted prices down to whole units",
  files: [
    {
      path: "src/pricing.ts",
      content: `export function applyDiscount(price: number, percent: number): number {
  return Math.floor(price * (1 - percent / 100));
}

export function formatPrice(price: number): string {
  return \`$\${price.toFixed(2)}\`;
}
`,
    },
  ],
};

const options = {
  fixtureDir,
  targetedTests: ["tests/pricing.test.ts"],
  runner,
  skipInstall: true, // fixture has no dependencies
};

const correct = await runProof({ ...options, patch: correctPatch });
console.log(formatProofCard(correct, correctPatch.summary));
console.log("");
const incorrect = await runProof({ ...options, patch: incorrectPatch });
console.log(formatProofCard(incorrect, incorrectPatch.summary));
console.log("");

let failed = false;
if (correct.card.verdict !== "proven") {
  console.error("ACCEPTANCE FAIL: correct patch was not proven");
  failed = true;
}
if (incorrect.card.verdict === "proven") {
  console.error("ACCEPTANCE FAIL: incorrect patch received a proven verdict");
  failed = true;
}
if (!failed) {
  console.log("Phase 2 acceptance: PASS (correct patch proven, incorrect patch refused)");
}
process.exit(failed ? 1 : 0);
