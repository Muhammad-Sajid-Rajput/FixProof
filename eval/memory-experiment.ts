import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateDataset } from "../src/dataset.ts";
import {
  formatMemoryExperiment,
  runMemoryExperiment,
} from "../src/memory/experiment.ts";

const here = dirname(fileURLToPath(import.meta.url));
const raw: unknown = JSON.parse(readFileSync(join(here, "cases.json"), "utf8"));
const cases = validateDataset(raw);

const result = await runMemoryExperiment(cases);
const report = formatMemoryExperiment(result);
writeFileSync(join(here, "memory-report.md"), report);
console.log(report);
