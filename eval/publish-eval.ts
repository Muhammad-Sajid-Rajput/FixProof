import { readFileSync, writeFileSync } from "node:fs";

/**
 * Generates docs/EVALUATION.md from eval/measured.json.
 * The rule: a number appears here only if a run produced it.
 * Pending runs say pending. Targets say target.
 */

interface Measured {
  dataset: { cases: number; kind: string; note: string };
  runs: Array<{
    name: string;
    date: string | null;
    model?: string;
    accuracy: number | null;
    correct?: number;
    cases?: number;
    costPerIncidentUsd?: number;
    note?: string;
  }>;
  memoryExperiment: {
    date: string;
    similarityOverrideAccuracy: number;
    fillInOnlyDelta: number;
    note: string;
  };
  proofProtocol: {
    seededFixture: string;
    correctPatch: string;
    incorrectPatch: string;
    executionMode: string;
    note: string;
  };
  targets: Array<{ name: string; status: string }>;
  liveIncidents?: Array<{
    date: string;
    repository: string;
    workflowRunId: string;
    failure: string;
    hosting: string;
    chain: string;
    outcome: string;
    outcomeDetail: string;
    followUp: string;
  }>;
}

export function renderEvaluation(measured: Measured): string {
  const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
  const runLines = measured.runs.map((run) => {
    if (run.accuracy === null) {
      return `- **${run.name}**: pending. ${run.note ?? "No number claimed until measured."}`;
    }
    const model = run.model ? `, model ${run.model}` : "";
    const cost =
      run.costPerIncidentUsd !== undefined
        ? `, estimated cost $${run.costPerIncidentUsd.toFixed(4)} per incident`
        : "";
    const note = run.note ? ` ${run.note}` : "";
    return `- **${run.name}** (${run.date}${model}): ${pct(run.accuracy)} (${run.correct}/${run.cases})${cost}.${note}`;
  });
  const targetLines = measured.targets.map(
    (target) => `- ${target.name}: ${target.status}.`,
  );
  const liveIncidentLines = (measured.liveIncidents ?? []).flatMap((incident) => [
    `- **${incident.date}, ${incident.repository}, workflow run ${incident.workflowRunId}**: ${incident.failure}`,
    `  - Hosting: ${incident.hosting}`,
    `  - Chain: ${incident.chain}`,
    `  - Outcome: ${incident.outcome}. ${incident.outcomeDetail}`,
    `  - Follow-up: ${incident.followUp}`,
  ]);
  return `# Published evaluation

Every number on this page comes from a completed run recorded in
\`eval/measured.json\`. Pending runs claim no number. Targets are
labelled as targets. Regenerate with \`npm run publish-eval\`.

## Dataset

${measured.dataset.cases} ${measured.dataset.kind}. ${measured.dataset.note}

## Diagnosis accuracy

${runLines.join("\n")}

The hybrid beat the baseline in its measured run and is the shipped
diagnoser design, with the baseline as its rules layer and fallback.
The agent alone does not beat the baseline.

## Memory on/off experiment (${measured.memoryExperiment.date})

- Similarity memory overriding the baseline: ${pct(measured.memoryExperiment.similarityOverrideAccuracy)}, worse than baseline alone.
- Fill-in-only policy delta: ${measured.memoryExperiment.fillInOnlyDelta.toFixed(1)} points.
- ${measured.memoryExperiment.note}

## Proof protocol

- Seeded fixture: \`${measured.proofProtocol.seededFixture}\`
- Correct patch verdict: ${measured.proofProtocol.correctPatch}
- Incorrect patch verdict: ${measured.proofProtocol.incorrectPatch}
- Execution mode so far: ${measured.proofProtocol.executionMode}
- ${measured.proofProtocol.note}

## Live incidents

${liveIncidentLines.length > 0 ? liveIncidentLines.join("\n") : "No live incident recorded yet."}

## Targets, not results

${targetLines.join("\n")}
`;
}

if (process.argv[1]?.endsWith("publish-eval.ts")) {
  const measured = JSON.parse(readFileSync("eval/measured.json", "utf8")) as Measured;
  writeFileSync("docs/EVALUATION.md", renderEvaluation(measured));
  console.log("docs/EVALUATION.md regenerated from eval/measured.json");
}
