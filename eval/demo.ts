import { readFileSync } from "node:fs";
import { ApprovalRegistry, renderProofCardPage } from "../src/github/approval.ts";
import { InMemoryIncidentStore } from "../src/memory/store.ts";
import { processIncident } from "../src/pipeline.ts";
import { formatProofCard } from "../src/proof-runner.ts";

/**
 * Seeded end-to-end demo: one incident through diagnosis, memory,
 * proof, and approval, using the pricing fixture. Run: npm run demo
 * Writes the approval page to eval/demo-approval.html (gitignored).
 */

const store = new InMemoryIncidentStore();
const patch = {
  path: "src/pricing.ts",
  content: readFileSync("fixtures/pricing-discount/src/pricing.ts", "utf8").replace(
    "return Math.round(price * (1 - percent / 100));",
    "return Math.round(price * (1 - percent / 100) * 100) / 100;",
  ),
  summary: "round to cents, not whole units",
};

const result = await processIncident(
  {
    repository: "demo/pricing-service",
    commitSha: "demo123",
    workflowRunId: "demo-run-1",
    workflowName: "CI",
    failingCommand: "npm test",
    logExcerpt: "FAIL pricing discount expected 89.99 received 90",
    patch,
    fixtureDir: "fixtures/pricing-discount",
    targetedTests: ["tests/pricing.test.ts"],
  },
  { store },
);

console.log(`State: ${result.state}`);
console.log(`Diagnosis: [${result.diagnosis.category}] ${result.diagnosis.summary}`);
if (result.proof) console.log(formatProofCard(result.proof, patch.summary));

const registry = new ApprovalRegistry();
registry.add({ repository: "demo/pricing-service", incident: result, patch, state: result.state });
const { writeFileSync } = await import("node:fs");
writeFileSync(
  "eval/demo-approval.html",
  renderProofCardPage({ repository: "demo/pricing-service", incident: result, patch, state: result.state }),
);
console.log("Approval page written to eval/demo-approval.html");

const decision = await registry.decide(store, result.occurrenceId, "approve");
console.log(`Human decision: ${decision}. Pattern promoted to verified memory.`);
const verified = await store.listPatterns("demo/pricing-service", "verified");
console.log(`Verified patterns in memory: ${verified.length}`);
