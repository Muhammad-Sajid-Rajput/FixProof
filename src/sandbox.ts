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
  /** True when the sandbox/runtime itself failed to launch (never a test result). */
  infraError?: boolean;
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
 * Host environment for invoking the `docker` CLI only (never passed into
 * the container; container env is strictly controlled by buildDockerArgs).
 */
function dockerCliEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  const allowed = [
    "PATH",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "SystemRoot",
    "SYSTEMROOT",
    "DOCKER_HOST",
    "DOCKER_CONTEXT",
    "DOCKER_CONFIG",
    "DOCKER_TLS_VERIFY",
    "DOCKER_CERT_PATH",
  ];
  for (const key of allowed) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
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
    "HOME=/tmp",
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
        infraError: true,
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

export interface SandboxRunOptions {
  /** Install phase only. Test execution must keep this false. */
  allowNetwork?: boolean;
}

export interface SandboxRunner {
  mode: ExecutionMode;
  run(
    command: string[],
    workspaceDir: string,
    options?: SandboxRunOptions,
  ): Promise<CommandResult>;
}

const DOCKER_INFRA_ERROR_PATTERN =
  /(cannot connect to the docker daemon|failed to connect to the docker api|error during connect|error response from daemon)/i;

export function isDockerInfraFailure(result: CommandResult): boolean {
  if (result.infraError || result.exitCode === null) return true;
  if (result.exitCode === 125 || result.exitCode === 126 || result.exitCode === 127) {
    return true;
  }
  return result.exitCode !== 0 && DOCKER_INFRA_ERROR_PATTERN.test(result.output);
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
  cacheDir?: string,
): SandboxRunner {
  return {
    mode: "docker",
    run: async (command, workspaceDir, runOptions) => {
      const allowNetwork = runOptions?.allowNetwork === true;
      const result = await runProcess(
        [
          "docker",
          ...buildDockerArgs({
            image,
            workspaceDir,
            command,
            limits,
            allowNetwork,
            cacheDir: allowNetwork ? cacheDir : undefined,
          }),
        ],
        workspaceDir,
        dockerCliEnv(),
        limits.timeoutMs,
      );
      if (isDockerInfraFailure(result)) {
        return { ...result, infraError: true };
      }
      return result;
    },
  };
}

export async function dockerAvailable(): Promise<boolean> {
  const result = await runProcess(
    ["docker", "info", "--format", "{{.ServerVersion}}"],
    process.cwd(),
    dockerCliEnv(),
    5_000,
  );
  return result.exitCode === 0;
}
