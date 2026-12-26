import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { fingerprint } from "./fingerprint.ts";
import { judgeFix, type ProofCard } from "./proof.ts";
import {
  installCommand,
  type CommandResult,
  type SandboxRunner,
} from "./sandbox.ts";

/**
 * The Phase 2 proof protocol, end to end:
 *
 *   1. Copy the repository into an isolated workspace.
 *   2. Install dependencies safely (lockfile, scripts disabled), or
 *      skip installation when the fixture has no dependencies.
 *   3. Run the targeted tests. They must fail: that is reproduction.
 *   4. Apply the patch, with path guardrails.
 *   5. Run the targeted tests again. They must pass.
 *   6. Run the complete test suite as the regression check. Version
 *      one is deliberately conservative: no affected-test selection
 *      until there is evidence it selects reliably.
 *   7. Judge the outcome with the proof gate and emit a proof card
 *      built from actual execution results, never from claims.
 */

export interface PatchFile {
  path: string;
  content: string;
}

export interface Patch {
  summary: string;
  files: PatchFile[];
}

const FORBIDDEN_PREFIXES = [".github/", "node_modules/", ".git/"];

/**
 * A patch may only write ordinary files inside the workspace. Workflow
 * files are forbidden: a patch that edits CI could make its own tests
 * pass, which would defeat the proof.
 */
export function validatePatch(patch: Patch): void {
  if (patch.files.length === 0) throw new Error("patch has no files");
  for (const file of patch.files) {
    const normalized = normalize(file.path);
    if (
      normalized.startsWith("..") ||
      normalized.startsWith("/") ||
      normalized.includes("/../")
    ) {
      throw new Error(`patch path escapes the workspace: ${file.path}`);
    }
    if (FORBIDDEN_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
      throw new Error(`patch may not modify ${file.path}`);
    }
  }
}

export interface ProofRunOptions {
  /** Directory containing the repository at the failing commit. */
  fixtureDir: string;
  patch: Patch;
  /** Test files that must fail before and pass after, e.g. tests/a.test.ts */
  targetedTests: string[];
  runner: SandboxRunner;
  /** Command that runs the complete suite. Defaults to node --test. */
  fullSuiteCommand?: string[];
  /** Skip dependency installation for dependency-free fixtures. */
  skipInstall?: boolean;
}

export interface ProofRunResult {
  card: ProofCard;
  executionMode: SandboxRunner["mode"];
  fingerprint: string;
  steps: {
    install?: CommandResult;
    targetedBefore: CommandResult;
    targetedAfter: CommandResult;
    fullSuiteAfter: CommandResult;
  };
}

function excerpt(output: string, lines = 12): string {
  return output.trim().split("\n").slice(-lines).join("\n");
}

export async function runProof(options: ProofRunOptions): Promise<ProofRunResult> {
  validatePatch(options.patch);
  const workspace = mkdtempSync(join(tmpdir(), "fixproof-proof-"));
  try {
    cpSync(options.fixtureDir, workspace, { recursive: true });
    const runner = options.runner;

    let install: CommandResult | undefined;
    if (!options.skipInstall) {
      if (!existsSync(join(workspace, "package-lock.json"))) {
        throw new Error(
          "no package-lock.json: refusing to install without a lockfile",
        );
      }
      install = await runner.run(installCommand(), workspace);
      if (install.exitCode !== 0) {
        throw new Error(`dependency installation failed:\n${excerpt(install.output)}`);
      }
    }

    const targetedCommand = ["node", "--test", ...options.targetedTests];
    const targetedBefore = await runner.run(targetedCommand, workspace);
    const reproducedBefore = targetedBefore.exitCode !== 0 && !targetedBefore.timedOut;

    for (const file of options.patch.files) {
      const destination = join(workspace, file.path);
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, file.content);
    }

    const targetedAfter = await runner.run(targetedCommand, workspace);
    const fullSuiteAfter = await runner.run(
      options.fullSuiteCommand ?? ["node", "--test", "tests/*.test.ts"],
      workspace,
    );

    const card = judgeFix({
      reproducedBefore,
      targetedPassAfter: targetedAfter.exitCode === 0,
      regressionPassAfter: fullSuiteAfter.exitCode === 0,
    });

    return {
      card,
      executionMode: runner.mode,
      fingerprint: fingerprint(targetedBefore.output),
      steps: { install, targetedBefore, targetedAfter, fullSuiteAfter },
    };
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

export function formatProofCard(result: ProofRunResult, patchSummary: string): string {
  const { card, steps } = result;
  const mark = (ok: boolean) => (ok ? "PASS" : "FAIL");
  return [
    `Proof card: ${card.verdict.toUpperCase()}`,
    `Patch: ${patchSummary}`,
    `Execution mode: ${result.executionMode}${
      result.executionMode === "local-process"
        ? " (development fallback, not container isolation)"
        : ""
    }`,
    `Failure fingerprint: ${result.fingerprint}`,
    `- [${mark(card.reproducedBefore)}] Reproduced before patch (targeted tests exit ${steps.targetedBefore.exitCode})`,
    `- [${mark(card.targetedPassAfter)}] Targeted tests after patch (exit ${steps.targetedAfter.exitCode})`,
    `- [${mark(card.regressionPassAfter)}] Full test suite after patch (exit ${steps.fullSuiteAfter.exitCode})`,
    ...card.reasons.map((reason) => `  ${reason}`),
  ].join("\n");
}
