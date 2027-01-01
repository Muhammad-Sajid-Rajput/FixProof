import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, sep } from "node:path";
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

const FORBIDDEN_DIRS = [".github", "node_modules", ".git"];
const TEST_DIRS = new Set(["tests", "test", "__tests__"]);
const TEST_FILE_PATTERN = /\.(test|spec)\.[^.]+$/i;

/**
 * Normalize and validate a relative patch path across both POSIX and
 * Windows separators. Rejects escapes, absolute/drive paths, and
 * CI/dependency/git directories and test files so a patch cannot fake
 * its own proof. The test-file rule comes from the first live incident
 * on 2026-12-30, where the agent edited a test expectation to match
 * buggy source and the proof gate passed.
 */
export function validatePatchPath(filePath: string): string {
  if (!filePath || !filePath.trim() || filePath.includes("\0")) {
    throw new Error(`invalid patch path: ${filePath}`);
  }
  if (filePath.startsWith("/") || filePath.startsWith("\\") || /^[A-Za-z]:/.test(filePath)) {
    throw new Error(`patch path escapes the workspace: ${filePath}`);
  }
  const normalized = posix.normalize(filePath.replace(/\\/g, "/"));
  if (
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.startsWith("/")
  ) {
    throw new Error(`patch path escapes the workspace: ${filePath}`);
  }
  const segments = normalized.split("/");
  if (FORBIDDEN_DIRS.includes(segments[0])) {
    throw new Error(`patch may not modify ${filePath}`);
  }
  const fileName = segments[segments.length - 1];
  if (
    segments.some((segment) => TEST_DIRS.has(segment.toLowerCase())) ||
    TEST_FILE_PATTERN.test(fileName)
  ) {
    throw new Error(
      `patch may not modify test files: ${filePath}. Fix the source code instead.`,
    );
  }
  return normalized;
}


const JS_TS_FILE_PATTERN = /\.(?:[cm]?[jt]s|[jt]sx)$/i;

/**
 * Exported names declared in a JS/TS module: named declarations,
 * export lists (the public name after "as" when present), re-exports,
 * and "default" for a default export. Regex based on purpose: the
 * guardrail only needs the public surface, not a full parse.
 */
export function exportedNames(content: string): Set<string> {
  const names = new Set<string>();
  const declaration =
    /\bexport\s+(?:default\s+)?(?:async\s+)?(?:abstract\s+)?(?:function\*?|class|const|let|var|interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/g;
  for (const match of content.matchAll(declaration)) names.add(match[1]);
  const exportList = /\bexport\s*(?:type\s*)?\{([^}]*)\}/g;
  for (const match of content.matchAll(exportList)) {
    for (const part of match[1].split(",")) {
      const item = part.trim().replace(/^type\s+/, "");
      if (!item) continue;
      const alias = item.split(/\s+as\s+/);
      names.add((alias[1] ?? alias[0]).trim());
    }
  }
  if (/\bexport\s+default\b/.test(content)) names.add("default");
  if (/\bexport\s*\*/.test(content)) names.add("*");
  return names;
}

/**
 * A patch replaces a whole file, so a model that returns only the
 * function it fixed silently deletes every other export. That
 * happened live on 2027-01-02: the patch fixed the failing function
 * and removed three sibling exports the app imports, while tests
 * covering only the fixed function passed. Reject any JS/TS patch
 * that drops an originally exported name. Adding exports is fine.
 * New files (no original) and non-JS/TS files are unaffected.
 */
export function validatePatchContent(
  filePath: string,
  originalContent: string | undefined,
  patchedContent: string,
): void {
  if (originalContent === undefined) return;
  if (!JS_TS_FILE_PATTERN.test(filePath)) return;
  const before = exportedNames(originalContent);
  if (before.size === 0) return;
  const after = exportedNames(patchedContent);
  const removed = [...before].filter((name) => !after.has(name));
  if (removed.length > 0) {
    throw new Error(
      `patch removes exported names from ${filePath}: ${removed.join(", ")}. ` +
        "Return the complete file with every existing export preserved and only the minimal fix applied.",
    );
  }
}

/**
 * A patch may only write ordinary files inside the workspace. Workflow
 * and test files are forbidden: a patch that edits CI or the tests
 * could make its own proof pass, which would defeat the proof.
 */
export function validatePatch(patch: Patch): void {
  if (patch.files.length === 0) throw new Error("patch has no files");
  for (const file of patch.files) {
    validatePatchPath(file.path);
  }
}

function assertNoSymlinkEscape(workspaceRoot: string, relativePosixPath: string): string {
  const realRoot = realpathSync(workspaceRoot);
  const destination = join(realRoot, ...relativePosixPath.split("/"));
  let ancestor = dirname(destination);
  while (!existsSync(ancestor) && ancestor !== realRoot) {
    ancestor = dirname(ancestor);
  }
  const realAncestor = realpathSync(ancestor);
  if (realAncestor !== realRoot && !realAncestor.startsWith(realRoot + sep)) {
    throw new Error(`patch path escapes the workspace via symlink: ${relativePosixPath}`);
  }
  if (existsSync(destination)) {
    const realDest = realpathSync(destination);
    if (realDest !== realRoot && !realDest.startsWith(realRoot + sep)) {
      throw new Error(`patch path escapes the workspace via symlink: ${relativePosixPath}`);
    }
  }
  return destination;
}

function assertSandboxExecuted(result: CommandResult, phase: string): void {
  if (result.infraError || (!result.timedOut && result.exitCode === null)) {
    throw new Error(
      `sandbox infrastructure failure during ${phase}: ${excerpt(result.output) || "process failed to start"}`,
    );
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
      install = await runner.run(installCommand(), workspace, { allowNetwork: true });
      assertSandboxExecuted(install, "install");
      if (install.exitCode !== 0) {
        throw new Error(`dependency installation failed:\n${excerpt(install.output)}`);
      }
    }

    const targetedCommand = ["node", "--test", ...options.targetedTests];
    const targetedBefore = await runner.run(targetedCommand, workspace);
    assertSandboxExecuted(targetedBefore, "targeted reproduction");
    const reproducedBefore = targetedBefore.exitCode !== 0 && !targetedBefore.timedOut;

    for (const file of options.patch.files) {
      const safePath = validatePatchPath(file.path);
      const destination = assertNoSymlinkEscape(workspace, safePath);
      validatePatchContent(
        safePath,
        existsSync(destination) ? readFileSync(destination, "utf8") : undefined,
        file.content,
      );
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, file.content);
    }

    const targetedAfter = await runner.run(targetedCommand, workspace);
    assertSandboxExecuted(targetedAfter, "targeted verification");
    const fullSuiteAfter = await runner.run(
      options.fullSuiteCommand ?? ["node", "--test", "tests/*.test.ts"],
      workspace,
    );
    assertSandboxExecuted(fullSuiteAfter, "full-suite regression");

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
