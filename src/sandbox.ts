import { spawn } from "node:child_process";

/**
 * Sandbox execution for untrusted repository code.
 *
 * Two modes, honestly labelled:
 *
 * - "docker": the production mode. Each command runs in a throwaway
 *   container with no network, no secrets, dropped capabilities, and
 *   CPU, memory, process, and time limits.
 * - "local-process": a development fallback for machines without
 *   Docker. It copies the fixture to a temp directory, scrubs the
 *   environment to a whitelist, and enforces a timeout, but it is NOT
 *   container isolation and must never be described as such. Proof
 *   cards record which mode produced them.
 *
 * Dependency installation is the dangerous step: npm lifecycle scripts
 * execute arbitrary code. Installation therefore runs as its own phase
 * with `npm ci --ignore-scripts` from the lockfile, in a controlled
 * cache, with no GitHub credentials or application secrets in the
 * environment. Test execution always runs with the network disabled.
 */

export type ExecutionMode = "docker" | "local-process";

export interface SandboxLimits {
  timeoutMs: number;
  memoryMb: number;
  cpus: number;
  pidsLimit: number;
}

export const DEFAULT_LIMITS: SandboxLimits = {
  timeoutMs: 120_000,
  memoryMb: 1024,
  cpus: 1,
  pidsLimit: 256,
};

export interface CommandResult {
  command: string[];
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  output: string;
}

const MAX_OUTPUT_CHARS = 20_000;

/** Environment whitelist. Secrets never reach untrusted code. */
export function scrubbedEnv(homeDir: string): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: homeDir,
    CI: "true",
    NODE_ENV: "test",
    // Lifecycle scripts stay off even if a command forgets the flag.
    npm_config_ignore_scripts: "true",
  };
}

/**
 * The only install command FixProof runs. Lockfile only (npm ci),
 * lifecycle scripts disabled, no audit or funding network chatter.
 * A repository without a lockfile fails closed instead of resolving
 * fresh dependency versions inside the sandbox.
 */
export function installCommand(): string[] {
  return ["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund"];
}

export interface DockerRunOptions {
  image: string;
  workspaceDir: string;
  command: string[];
  limits?: SandboxLimits;
  /** Install phase only. Test execution must keep this false. */
  allowNetwork?: boolean;
  cacheDir?: string;
}

/**
 * Builds the docker run argument list. Kept as a pure function so the
 * security flags are unit-tested even on machines without Docker.
 */
export function buildDockerArgs(options: DockerRunOptions): string[] {
  const limits = options.limits ?? DEFAULT_LIMITS;
  const args = [
    "run",
    "--rm",
    "--network",
    options.allowNetwork ? "bridge" : "none",
    "--memory",
    `${limits.memoryMb}m`,
    "--cpus",
    String(limits.cpus),
    "--pids-limit",
    String(limits.pidsLimit),
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--read-only",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,size=256m",
    "--user",
    "1000:1000",
    "-e",
    "CI=true",
    "-e",
    "NODE_ENV=test",
    "-e",
    "npm_config_ignore_scripts=true",
    "-v",
    `${options.workspaceDir}:/workspace:rw`,
    "-w",
    "/workspace",
  ];
  if (options.cacheDir) {
    args.push("-v", `${options.cacheDir}:/npm-cache:rw`, "-e", "npm_config_cache=/npm-cache");
  }
  args.push(options.image, ...options.command);
  return args;
}

function runProcess(
  command: string[],
  cwd: string,
  env: Record<string, string>,
  timeoutMs: number,
): Promise<CommandResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(command[0], command.slice(1), {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    const collect = (chunk: Buffer) => {
      if (output.length < MAX_OUTPUT_CHARS) {
        output += chunk.toString("utf8").slice(0, MAX_OUTPUT_CHARS - output.length);
      }
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({
        command,
        exitCode: null,
        timedOut,
        durationMs: Date.now() - started,
        output: `${output}\n${error.message}`,
      });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        command,
        exitCode: code,
        timedOut,
        durationMs: Date.now() - started,
        output,
      });
    });
  });
}

export interface SandboxRunner {
  mode: ExecutionMode;
  run(command: string[], workspaceDir: string): Promise<CommandResult>;
}

/** Development fallback. Not container isolation; see the header note. */
export function localProcessRunner(limits: SandboxLimits = DEFAULT_LIMITS): SandboxRunner {
  return {
    mode: "local-process",
    run: (command, workspaceDir) =>
      runProcess(command, workspaceDir, scrubbedEnv(workspaceDir), limits.timeoutMs),
  };
}

/** Production runner. Requires Docker on the host. */
export function dockerRunner(
  image = "node:22-bookworm-slim",
  limits: SandboxLimits = DEFAULT_LIMITS,
): SandboxRunner {
  return {
    mode: "docker",
    run: (command, workspaceDir) =>
      runProcess(
        ["docker", ...buildDockerArgs({ image, workspaceDir, command, limits })],
        workspaceDir,
        scrubbedEnv(workspaceDir),
        limits.timeoutMs,
      ),
  };
}

export async function dockerAvailable(): Promise<boolean> {
  const result = await runProcess(["docker", "--version"], process.cwd(), scrubbedEnv("/tmp"), 5_000);
  return result.exitCode === 0;
}
