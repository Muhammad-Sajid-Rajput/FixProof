import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatAgentEvaluation,
  runAgentEvaluation,
} from "../src/agent/evaluate.ts";
import { createModelClientFromEnv } from "../src/agent/providers.ts";
import { RepositoryTools } from "../src/agent/tools.ts";
import { validateDataset } from "../src/dataset.ts";

/**
 * Run the diagnosis agent against the labelled dataset.
 * Requires GEMINI_API_KEY (default provider) or OPENAI_API_KEY with
 * FIXPROOF_PROVIDER=openai, set in the environment by the operator.
 * Tools are rooted at the fixture directory so the agent cannot read
 * the dataset answers.
 */

const here = dirname(fileURLToPath(import.meta.url));
const cases = validateDataset(
  JSON.parse(readFileSync(join(here, "cases.json"), "utf8")),
);
const model = createModelClientFromEnv();
const tools = new RepositoryTools(join(here, "..", "fixtures", "pricing-discount"));

console.log(`Running ${cases.length} cases with ${model.name}...`);
const result = await runAgentEvaluation(cases, model, tools, {
  hybrid: process.env.FIXPROOF_HYBRID !== "0",
  concurrency: 2,
  onProgress: (done, total, caseId) => console.log(`  ${done}/${total} ${caseId}`),
});
const report = formatAgentEvaluation(result);
writeFileSync(join(here, "agent-report.md"), report);
console.log(report);
if (!result.beatsBaseline) {
  console.log("Gate result: agent does not beat the baseline yet. Do not ship it.");
}
