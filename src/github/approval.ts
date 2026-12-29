import { applyApprovalDecision, type IncidentResult, type IncidentState } from "../pipeline.ts";
import type { IncidentStore } from "../memory/store.ts";
import type { ProposedPatch } from "../agent/agent.ts";

/**
 * Approval UI, Design A: proof card first.
 * Server-rendered, no framework, no client JavaScript needed to decide.
 * The verdict and its three proof legs dominate; diagnosis, evidence,
 * and the patch follow; the three decisions close the page.
 * All interpolated values are HTML-escaped: log excerpts and patches
 * are untrusted input.
 */

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function leg(label: string, passed: boolean): string {
  return `<li class="leg ${passed ? "pass" : "fail"}"><span class="mark">${passed ? "✓" : "✗"}</span>${escapeHtml(label)}</li>`;
}

export function renderProofCardPage(options: {
  repository: string;
  incident: IncidentResult;
  patch: ProposedPatch;
  state: IncidentState;
  prUrl?: string;
}): string {
  const { incident, patch, state } = options;
  const card = incident.proof?.card;
  const verdict = card?.verdict ?? "not-proven";
  const decided = state !== "awaiting-approval";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>FixProof approval: ${escapeHtml(options.repository)}</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, sans-serif; margin: 0; padding: 2rem 1rem; background: #faf7f2; color: #1a1714; }
  main { max-width: 44rem; margin: 0 auto; }
  .card { background: #fffdf9; border: 1px solid #e8e0d2; border-radius: 1rem; padding: 1.5rem; }
  .verdict { display: inline-block; padding: .25rem .75rem; border-radius: 999px; font-weight: 700; letter-spacing: .02em; }
  .verdict.proven { background: #f59e0b; color: #1a1714; }
  .verdict.not-proven, .verdict.rejected { background: #e8e0d2; color: #6b5d4f; }
  h1 { font-size: 1.25rem; margin: .75rem 0 .25rem; }
  .repo { color: #6b5d4f; margin: 0 0 1rem; }
  ul.legs { list-style: none; padding: 0; margin: 1rem 0; display: grid; gap: .5rem; }
  .leg .mark { display: inline-block; width: 1.5rem; font-weight: 700; }
  .leg.pass .mark { color: #b45309; }
  .leg.fail .mark { color: #b91c1c; }
  pre { background: #1a1714; color: #faf7f2; padding: 1rem; border-radius: .5rem; overflow-x: auto; font-size: .85rem; }
  .actions { display: flex; gap: .75rem; flex-wrap: wrap; margin-top: 1.5rem; }
  button { border: 0; border-radius: .5rem; padding: .75rem 1.25rem; font-weight: 600; cursor: pointer; }
  button.approve { background: #1a1714; color: #faf7f2; }
  button.reject { background: transparent; border: 1px solid #d6c9b4; color: #1a1714; }
  .mode { color: #6b5d4f; font-size: .9rem; }
  @media (prefers-color-scheme: dark) {
    body { background: #171310; color: #f5efe6; }
    .card { background: #211b16; border-color: #3a3128; }
    button.approve { background: #f59e0b; color: #1a1714; }
    button.reject { border-color: #4a3f32; color: #f5efe6; }
  }
</style>
</head>
<body>
<main>
  <section class="card">
    <span class="verdict ${escapeHtml(verdict)}">${escapeHtml(verdict.toUpperCase())}</span>
    <h1>${escapeHtml(incident.diagnosis.summary)}</h1>
    <p class="repo">${escapeHtml(options.repository)} · category: ${escapeHtml(incident.diagnosis.category)}</p>
    <ul class="legs">
      ${leg("Failure reproduced before the patch", card?.reproducedBefore ?? false)}
      ${leg("Targeted tests pass after the patch", card?.targetedPassAfter ?? false)}
      ${leg("Full suite passes after the patch", card?.regressionPassAfter ?? false)}
    </ul>
    <p><a href="/incidents/${escapeHtml(incident.occurrenceId)}/timeline">View incident timeline</a></p>
    <p class="mode">Proof executed in ${escapeHtml(incident.proof?.executionMode ?? "unknown")} mode. A proven verdict requires all three legs.</p>
    <h2>Patch: ${escapeHtml(patch.path)}</h2>
    <p>${escapeHtml(patch.summary)}</p>
    <pre>${escapeHtml(patch.content)}</pre>
    ${
      decided
        ? `<p><strong>Decision recorded:</strong> ${escapeHtml(state)}${
            options.prUrl
              ? ` · <a href="${escapeHtml(options.prUrl)}">Draft PR opened</a>`
              : ""
          }</p>`
        : `<form method="post" action="/incidents/${escapeHtml(incident.occurrenceId)}/decision" class="actions">
      <button class="approve" name="decision" value="approve">Approve and open draft PR</button>
      <button class="reject" name="decision" value="reject-incorrect">Reject: incorrect</button>
      <button class="reject" name="decision" value="reject-preference">Reject: preference</button>
    </form>`
    }
  </section>
</main>
</body>
</html>`;
}

export function renderIncidentsListPage(entries: PendingIncident[]): string {
  const items = entries
    .map((entry) => {
      const verdict = entry.incident.proof?.card.verdict ?? "not-proven";
      return `<li class="item">
      <a href="/incidents/${escapeHtml(entry.incident.occurrenceId)}">
        <strong>${escapeHtml(entry.repository)}</strong> · ${escapeHtml(entry.incident.diagnosis.summary)}
      </a>
      <div class="meta">state: ${escapeHtml(entry.state)} · verdict: ${escapeHtml(verdict)} · id: ${escapeHtml(entry.incident.occurrenceId)}</div>
    </li>`;
    })
    .join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>FixProof incidents</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, sans-serif; margin: 0; padding: 2rem 1rem; background: #faf7f2; color: #1a1714; }
  main { max-width: 44rem; margin: 0 auto; }
  .card { background: #fffdf9; border: 1px solid #e8e0d2; border-radius: 1rem; padding: 1.5rem; }
  ul { list-style: none; padding: 0; margin: 1rem 0 0; display: grid; gap: .75rem; }
  .item { padding: .75rem; border: 1px solid #e8e0d2; border-radius: .5rem; }
  .meta { color: #6b5d4f; font-size: .85rem; margin-top: .25rem; }
  a { color: #b45309; text-decoration: none; }
  a:hover { text-decoration: underline; }
  @media (prefers-color-scheme: dark) {
    body { background: #171310; color: #f5efe6; }
    .card, .item { background: #211b16; border-color: #3a3128; }
    .meta { color: #c9bda9; }
  }
</style>
</head>
<body>
<main>
  <section class="card">
    <h1>Incidents</h1>
    ${entries.length === 0 ? "<p>No incidents awaiting or recorded in approval registry yet.</p>" : `<ul>${items}</ul>`}
  </section>
</main>
</body>
</html>`;
}

export interface PendingIncident {
  repository: string;
  incident: IncidentResult;
  patch: ProposedPatch;
  state: IncidentState;
  workflowName?: string;
  failingCommand?: string;
  logExcerpt?: string;
  installationId?: number;
  baseBranch?: string;
  baseSha?: string;
  prUrl?: string;
}

/** In-memory registry of incidents awaiting a human decision. */
export class ApprovalRegistry {
  private pending = new Map<string, PendingIncident>();

  add(entry: PendingIncident): void {
    this.pending.set(entry.incident.occurrenceId, entry);
  }

  get(occurrenceId: string): PendingIncident | undefined {
    return this.pending.get(occurrenceId);
  }

  list(): PendingIncident[] {
    return [...this.pending.values()];
  }

  protected entries(): PendingIncident[] {
    return this.list();
  }

  protected restore(entry: PendingIncident): void {
    this.pending.set(entry.incident.occurrenceId, entry);
  }

  async decide(
    store: IncidentStore,
    occurrenceId: string,
    decision: "approve" | "reject-incorrect" | "reject-preference",
  ): Promise<IncidentState> {
    const entry = this.pending.get(occurrenceId);
    if (!entry) throw new Error(`unknown incident ${occurrenceId}`);
    if (entry.state !== "awaiting-approval") {
      throw new Error(`incident already decided: ${entry.state}`);
    }
    entry.state = await applyApprovalDecision(store, entry.incident, decision, entry.patch.summary);
    return entry.state;
  }
}
