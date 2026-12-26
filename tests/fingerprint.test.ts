import assert from "node:assert/strict";
import { test } from "node:test";
import { fingerprint, normalizeLog } from "../src/fingerprint.ts";

test("same failure on different runners fingerprints the same", () => {
  const runA =
    "2026-12-26T10:00:00Z /home/runner/work/app/src/api/users.ts:14:10 - error TS2305: Module has no exported member 'getSessionUser'.";
  const runB =
    "2026-12-27T23:59:59Z /home/runner/work/other/src/api/users.ts:99:3 - error TS2305: Module has no exported member 'getSessionUser'.";
  assert.equal(fingerprint(runA), fingerprint(runB));
});

test("different failures fingerprint differently", () => {
  assert.notEqual(
    fingerprint("error TS2305: Module has no exported member 'x'."),
    fingerprint("Error: Cannot find module 'zod'"),
  );
});

test("normalizeLog strips timestamps and absolute paths", () => {
  const normalized = normalizeLog(
    "2026-12-26T10:00:00Z at /home/runner/work/app/src/index.ts:5:1 failed",
  );
  assert.ok(!normalized.includes("2026-12-26"));
  assert.ok(!normalized.includes("/home/runner"));
  assert.ok(normalized.includes("index.ts"));
});
