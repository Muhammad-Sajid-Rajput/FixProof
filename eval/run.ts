import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { baselineDiagnoser } from "../src/classifier.ts";
import { validateDataset } from "../src/dataset.ts";
import { formatReport, runEvaluation } from "../src/runner.ts";

const here = dirname(fileURLToPath(import.meta.url));
const raw: unknown = JSON.parse(readFileSync(join(here, "cases.json"), "utf8"));
const cases = validateDataset(raw);

const report = await runEvaluation(cases, baselineDiagnoser, "rule-based baseline");
writeFileSync(join(here, "report.json"), JSON.stringify(report, null, 2) + "\n");
writeFileSync(join(here, "report.md"), formatReport(report));
console.log(formatReport(report));
