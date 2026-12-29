import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildDockerArgs,
  installCommand,
  isDockerInfraFailure,
  scrubbedEnv,
} from "../src/sandbox.ts";

test("docker test execution has no network and dropped capabilities", () => {
  const args = buildDockerArgs({
    image: "node:22-bookworm-slim",
    workspaceDir: "/tmp/ws",
    command: ["node", "--test"],
  });
  const joined = args.join(" ");
  assert.ok(joined.includes("--network none"));
  assert.ok(joined.includes("--cap-drop ALL"));
  assert.ok(joined.includes("--security-opt no-new-privileges"));
  assert.ok(joined.includes("--read-only"));
  assert.ok(joined.includes("HOME=/tmp"));
  assert.ok(joined.includes("--pids-limit"));
  assert.ok(!joined.includes("GITHUB_TOKEN"));
});

test("docker infrastructure failures are distinguished from test failures", () => {
  assert.equal(
    isDockerInfraFailure({
      command: ["docker", "run"],
      exitCode: 1,
      timedOut: false,
      durationMs: 10,
      output: "failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine",
    }),
    true,
  );
  assert.equal(
    isDockerInfraFailure({
      command: ["docker", "run"],
      exitCode: 125,
      timedOut: false,
      durationMs: 10,
      output: "docker: unknown flag",
    }),
    true,
  );
  assert.equal(
    isDockerInfraFailure({
      command: ["docker", "run"],
      exitCode: 1,
      timedOut: false,
      durationMs: 10,
      output: "not ok 1 - pricing test failed",
    }),
    false,
  );
});

test("network is only available when explicitly allowed for install", () => {
  const args = buildDockerArgs({
    image: "node:22-bookworm-slim",
    workspaceDir: "/tmp/ws",
    command: installCommand(),
    allowNetwork: true,
    cacheDir: "/tmp/cache",
  });
  assert.ok(args.join(" ").includes("--network bridge"));
  assert.ok(args.join(" ").includes("npm_config_cache=/npm-cache"));
});

test("install uses the lockfile with lifecycle scripts disabled", () => {
  assert.deepEqual(installCommand(), [
    "npm",
    "ci",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ]);
});

test("scrubbed environment carries no secrets", () => {
  process.env.GITHUB_TOKEN = "should-not-leak";
  const env = scrubbedEnv("/tmp/ws");
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.npm_config_ignore_scripts, "true");
  delete process.env.GITHUB_TOKEN;
});
