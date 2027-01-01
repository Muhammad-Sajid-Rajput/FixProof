import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DiagnosisAgent, type ModelClient, type ProposedPatch } from "../agent/agent.ts";
import { hybridDiagnose } from "../agent/hybrid.ts";
import { RepositoryTools } from "../agent/tools.ts";
import { baselineDiagnoser } from "../classifier.ts";
import { scrubSecrets } from "../fingerprint.ts";
import { PatternRetriever } from "../memory/retrieval.ts";
import type { IncidentStore } from "../memory/store.ts";
import { processIncident, type IncidentResult, type IncidentState } from "../pipeline.ts";
import type { SandboxRunner } from "../sandbox.ts";
import type { Diagnosis, EvalCase } from "../types.ts";
import type { ApprovalRegistry } from "./approval.ts";
import type { Checkout } from "./checkout.ts";
import type { WorkflowRunEvent } from "./webhook.ts";

/**
 * Worker bridge: failed workflow run to proven fix awaiting approval.
 *
 * The webhook records the occurrence; this worker does the rest:
 * checkout at the failing commit, hybrid diagnosis with a patch,
 * targeted-test discovery, sandbox proof through the incident
 * pipeline, and registration for human approval only when the proof
 * verdict is proven. Every other outcome is a recorded, honest stop
 * with no approval entry and no pull request.
 *
 * The occurrence the webhook recorded and the one the pipeline
 * records are the same row: the store is idempotent per repository,
 * workflow run, and fingerprint, and both sides fingerprint the same
 * secret-scrubbed log excerpt.
 */

export interface WorkerDeps {
  store: IncidentStore;
  registry: ApprovalRegistry;
  /** Check out the repository at a commit. Caller owns cleanup via the result. */
  checkout: (
    installationId: number,
    repository: string,
    ref: string,
  ) => Promise<Checkout>;
  createModelClient: () => ModelClient;
  runner?: SandboxRunner;
  /** Public base URL for clean proof card links. Unset skips check notification. */
  publicBaseUrl?: string;
  /** Create the GitHub check notification. Failure never fails the incident. */
  notifyCheck?: (options: {
    installationId: number;
    repository: string;
    headSha: string;
    detailsUrl: string;
    summary: string;
  }) => Promise<unknown>;
  log?: (message: string) => void;
}

export type WorkerState = IncidentState | "no-targeted-tests" | "ignored";

export interface WorkerResult {
  state: WorkerState;
  registered: boolean;
  occurrenceId?: string;
  diagnosis?: Diagnosis;
  source?: "rules" | "agent";
  patch?: ProposedPatch;
  incident?: IncidentResult;
  /** Set when the agent failed and the rules diagnosis was used. */
  agentError?: string;
  reason?: string;
  checkNotification?: "created" | "skipped" | "failed";
}

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", "coverage"]);
const TEST_FILE = /\.(test|spec)\.[cm]?[tj]sx?$/;
const MAX_TARGETED_TESTS = 20;

/** Discover test files: *.test.* / *.spec.* anywhere, tests/ included. */
export function discoverTestFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, relative: string) => {
    for (const entry of readdirSync(dir)) {
      if (SKIP_DIRS.has(entry)) continue;
      const absolute = join(dir, entry);
      const childRelative = relative ? `${relative}/${entry}` : entry;
      const stats = statSync(absolute);
      if (stats.isDirectory()) {
        walk(absolute, childRelative);
      } else if (TEST_FILE.test(entry)) {
        found.push(childRelative);
      }
    }
  };
  walk(root, "");
  return found.sort();
}

/**
 * Targeted tests are the discovered files the failure log names,
 * falling back to the whole discovered set. The full suite is always
 * the whole discovered set: regression checking is not narrowed.
 */
export function selectTargetedTests(
  discovered: string[],
  logExcerpt: string,
): string[] {
  const normalizedLog = logExcerpt.replace(/\\/g, "/");
  const named = discovered.filter(
    (file) =>
      normalizedLog.includes(file) ||
      normalizedLog.includes(file.split("/").pop() ?? file),
  );
  return (named.length > 0 ? named : discovered).slice(0, MAX_TARGETED_TESTS);
}

export async function processWorkflowRunIncident(
  event: WorkflowRunEvent,
  logExcerpt: string,
  failingCommand: string,
  deps: WorkerDeps,
): Promise<WorkerResult> {
  if (event.action !== "completed" || event.workflow_run.conclusion !== "failure") {
    return { state: "ignored", registered: false, reason: "not a completed failure" };
  }
  const installationId = event.installation?.id;
  if (!installationId) {
    return { state: "ignored", registered: false, reason: "webhook carried no installation id" };
  }
  const repository = event.repository.full_name;
  const safeExcerpt = scrubSecrets(logExcerpt);
  const checkout = await deps.checkout(
    installationId,
    repository,
    event.workflow_run.head_sha,
  );
  try {
    const tools = new RepositoryTools(
      checkout.dir,
      new PatternRetriever(deps.store),
      repository,
    );
    const agent = new DiagnosisAgent(deps.createModelClient(), tools);
    let diagnosis: Diagnosis;
    let source: "rules" | "agent";
    let patch: ProposedPatch | undefined;
    let agentError: string | undefined;
    try {
      const hybrid = await hybridDiagnose(
        { logExcerpt: safeExcerpt, failingCommand },
        agent,
        { requirePatch: true },
      );
      diagnosis = hybrid.diagnosis;
      source = hybrid.source;
      patch = hybrid.patch;
      agentError = hybrid.agentError;
    } catch (error) {
      // The agent failed with no confident rules call to fall back
      // to. Record the rules diagnosis and stop without a patch
      // rather than losing the incident entirely.
      diagnosis = baselineDiagnoser({
        logExcerpt: safeExcerpt,
        failingCommand,
      } as EvalCase);
      source = "rules";
      agentError = error instanceof Error ? error.message : String(error);
    }

    const baseInput = {
      repository,
      commitSha: event.workflow_run.head_sha,
      workflowRunId: String(event.workflow_run.id),
      workflowName: event.workflow_run.name,
      failingCommand,
      logExcerpt: safeExcerpt,
    };
    const pipelineDeps = {
      store: deps.store,
      runner: deps.runner,
      diagnose: async () => diagnosis,
    };

    if (!patch) {
      const incident = await processIncident(baseInput, pipelineDeps);
      return {
        state: incident.state,
        registered: false,
        occurrenceId: incident.occurrenceId,
        diagnosis,
        source,
        incident,
        agentError,
        reason: agentError
          ? "agent failed, rules diagnosis recorded without a patch"
          : "agent proposed no patch",
      };
    }

    const discovered = discoverTestFiles(checkout.dir);
    if (discovered.length === 0) {
      const incident = await processIncident(baseInput, pipelineDeps);
      return {
        state: "no-targeted-tests",
        registered: false,
        occurrenceId: incident.occurrenceId,
        diagnosis,
        source,
        patch,
        incident,
        agentError,
        reason: "no test files discovered, patch cannot be proven",
      };
    }

    const targetedTests = selectTargetedTests(discovered, safeExcerpt);
    const incident = await processIncident(
      {
        ...baseInput,
        patch,
        fixtureDir: checkout.dir,
        targetedTests,
        fullSuiteCommand: ["node", "--test", ...discovered],
        // Install only from a lockfile. Without one there is nothing
        // safe to install from, so proof runs dependency-free and
        // fails honestly if the tests needed packages.
        skipInstall: !existsSync(join(checkout.dir, "package-lock.json")),
      },
      pipelineDeps,
    );

    if (incident.state !== "awaiting-approval") {
      return {
        state: incident.state,
        registered: false,
        occurrenceId: incident.occurrenceId,
        diagnosis,
        source,
        patch,
        incident,
        agentError,
        reason: "proof verdict was not proven",
      };
    }

    deps.registry.add({
      repository,
      incident,
      patch,
      state: incident.state,
      workflowName: event.workflow_run.name,
      failingCommand,
      logExcerpt: safeExcerpt,
      installationId,
      baseBranch:
        event.workflow_run.head_branch ??
        event.repository.default_branch ??
        "main",
      baseSha: event.workflow_run.head_sha,
    });
    let checkNotification: WorkerResult["checkNotification"] = "skipped";
    const log = deps.log ?? console.log;
    if (!deps.publicBaseUrl || !deps.notifyCheck) {
      log(
        "fixproof: check notification skipped, PUBLIC_BASE_URL or notifier not configured",
      );
    } else {
      const card = incident.proof?.card;
      const leg = (ok?: boolean) => (ok ? "pass" : "fail");
      try {
        await deps.notifyCheck({
          installationId,
          repository,
          headSha: event.workflow_run.head_sha,
          detailsUrl: `${deps.publicBaseUrl.replace(/\/$/, "")}/incidents/${incident.occurrenceId}`,
          summary: [
            `Diagnosis category: ${diagnosis.category}.`,
            `Proof verdict: ${card?.verdict ?? "unknown"}.`,
            `Reproduced before patch: ${leg(card?.reproducedBefore)}.`,
            `Targeted tests after patch: ${leg(card?.targetedPassAfter)}.`,
            `Full suite after patch: ${leg(card?.regressionPassAfter)}.`,
            "Open the proof card to approve or reject. No pull request exists yet.",
          ].join(" "),
        });
        checkNotification = "created";
      } catch (error) {
        checkNotification = "failed";
        log(
          `fixproof: check notification failed, incident still registered: ${scrubSecrets(error instanceof Error ? error.message : String(error))}`,
        );
      }
    }
    return {
      state: incident.state,
      registered: true,
      occurrenceId: incident.occurrenceId,
      diagnosis,
      source,
      patch,
      incident,
      agentError,
      checkNotification,
    };
  } finally {
    checkout.cleanup();
  }
}
