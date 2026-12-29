import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyLog } from "../src/classifier.ts";

const SAMPLES: Array<[string, string]> = [
  ["src/a.ts:1:1 - error TS2345: Argument of type 'string' is not assignable", "type-error"],
  ["Error: Cannot find module 'zod'", "missing-dependency"],
  ["SyntaxError: Unexpected token 'export'", "syntax-error"],
  ["1 snapshot failed from 1 test suite.", "snapshot-mismatch"],
  ["✖ 2 problems (2 errors, 0 warnings)", "lint"],
  ["thrown: Exceeded timeout of 5000 ms for a test.", "timeout"],
  ["Error: connect ECONNREFUSED 127.0.0.1:5432", "environment"],
  ["[vite]: Rollup failed to resolve import '@/components/Card'", "build-config"],
  ["expect(received).toBe(expected)\nExpected: 1\nReceived: 2", "test-assertion"],
  ["TypeError: Cannot read properties of null (reading 'name')", "runtime-error"],
  ["something entirely unrecognisable happened", "unknown"],
];

for (const [log, expected] of SAMPLES) {
  test(`classifies ${expected}`, () => {
    const diagnosis = classifyLog(log);
    assert.equal(diagnosis.category, expected);
    if (expected !== "unknown") {
      assert.ok(diagnosis.evidence.length > 0, "diagnosis must cite evidence");
      assert.ok(diagnosis.confidence > 0.5);
    } else {
      assert.ok(diagnosis.confidence < 0.5, "unknown must not sound confident");
    }
  });
}

test("missing module wins over the TypeScript error it also causes", () => {
  const log =
    "src/a.ts:1:1 - error TS2307: Cannot find module 'zod' or its corresponding type declarations.";
  assert.equal(classifyLog(log).category, "missing-dependency");
});

test("classifies single-line expected/received failure as test-assertion", () => {
  const log = "FAIL pricing discount expected 89.99 received 90";
  assert.equal(classifyLog(log).category, "test-assertion");
});
