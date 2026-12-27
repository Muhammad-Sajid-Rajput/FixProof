import { escapeHtml } from "./approval.ts";
import type { IncidentResult, IncidentState } from "../pipeline.ts";
import type { ProposedPatch } from "../agent/agent.ts";

/**
 * Incident timeline, Design B as a second view.
 * The proof card is for deciding. The timeline is for understanding:
 * failure, diagnosis, memory, patch, proof, decision, in order.
 * Same escaping rules: every interpolated value is untrusted input.
 */

export interface TimelineEvent {
  stage: "failure" | "diagnosis" | "memory" | "patch" | "proof" | "decision";
  title: string;
  detail: string;
}

export function buildTimeline(options: {
  repository: string;
  workflowName: string;
  failingCommand: string;
  logExcerpt: string;
  incident: IncidentResult;
  patch?: ProposedPatch;
  memoryMatches?: Array<{ rootCause: string; trustLevel: string; similarity: number }>;
  state: IncidentState;
}): TimelineEvent[] {
  const { incident, state } = options;
  const events: TimelineEvent[] = [
    {
      stage: "failure",
      title: `${options.workflowName} failed in ${options.repository}`,
      detail: `${options.failingCommand}\n${options.logExcerpt}`,
    },
    {
      stage: "diagnosis",
      title: `Diagnosis: ${incident.diagnosis.category}`,
      detail: incident.diagnosis.summary,
    },
  ];
  if (options.memoryMatches?.length) {
    events.push({
      stage: "memory",
      title: "Incident memory consulted",
      detail: options.memoryMatches
        .map(
          (match) =>
            `[${match.trustLevel}] ${match.rootCause} (similarity ${match.similarity.toFixed(2)})`,
        )
        .join("\n"),
    });
  } else {
    events.push({
      stage: "memory",
      title: "Incident memory consulted",
      detail: "No prior pattern matched. This incident starts a new pattern.",
    });
  }
  if (options.patch) {
    events.push({
      stage: "patch",
      title: `Patch proposed: ${options.patch.path}`,
      detail: options.patch.summary,
    });
  }
  if (incident.proof) {
    const card = incident.proof.card;
    events.push({
      stage: "proof",
      title: `Proof verdict: ${card.verdict}`,
      detail: [
        `Reproduced before patch: ${card.reproducedBefore ? "yes" : "no"}`,
        `Targeted tests after patch: ${card.targetedPassAfter ? "pass" : "fail"}`,
        `Full suite after patch: ${card.regressionPassAfter ? "pass" : "fail"}`,
        `Execution mode: ${incident.proof.executionMode}`,
      ].join("\n"),
    });
  }
  events.push({
    stage: "decision",
    title:
      state === "awaiting-approval"
        ? "Awaiting human decision"
        : `Human decision: ${state}`,
    detail:
      state === "awaiting-approval"
        ? "Nothing is proposed to GitHub until a human approves on the proof card."
        : "Recorded in incident memory with its trust level updated.",
  });
  return events;
}

export function renderTimelinePage(options: {
  repository: string;
  occurrenceId: string;
  events: TimelineEvent[];
}): string {
  const items = options.events
    .map(
      (event) => `    <li class="event ${escapeHtml(event.stage)}">
      <span class="dot" aria-hidden="true"></span>
      <div>
        <h2>${escapeHtml(event.title)}</h2>
        <pre>${escapeHtml(event.detail)}</pre>
      </div>
    </li>`,
    )
    .join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>FixProof timeline: ${escapeHtml(options.repository)}</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, sans-serif; margin: 0; padding: 2rem 1rem; background: #faf7f2; color: #1a1714; }
  main { max-width: 44rem; margin: 0 auto; }
  h1 { font-size: 1.25rem; }
  .repo { color: #6b5d4f; }
  ol.timeline { list-style: none; padding: 0; margin: 1.5rem 0; }
  .event { display: flex; gap: 1rem; padding: 0 0 1.5rem 0; position: relative; }
  .event .dot { flex: none; width: .8rem; height: .8rem; margin-top: .35rem; border-radius: 999px; background: #d6c9b4; }
  .event.proof .dot, .event.decision .dot { background: #f59e0b; }
  .event h2 { font-size: 1rem; margin: 0 0 .35rem; }
  .event pre { margin: 0; white-space: pre-wrap; font-family: inherit; color: #4a3f32; }
  a { color: #b45309; text-decoration: none; }
  a:hover { color: #f59e0b; }
  @media (prefers-color-scheme: dark) {
    body { background: #171310; color: #f5efe6; }
    .event pre { color: #c9bda9; }
  }
</style>
</head>
<body>
<main>
  <h1>Incident timeline</h1>
  <p class="repo">${escapeHtml(options.repository)}</p>
  <ol class="timeline">
${items}
  </ol>
  <p><a href="/incidents/${escapeHtml(options.occurrenceId)}">Back to the proof card</a></p>
</main>
</body>
</html>`;
}
