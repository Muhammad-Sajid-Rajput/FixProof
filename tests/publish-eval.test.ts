import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderEvaluation } from "../eval/publish-eval.ts";

const measured = JSON.parse(readFileSync("eval/measured.json", "utf8"));

test("published evaluation claims only measured numbers", () => {
  const page = renderEvaluation(measured);
  assert.ok(page.includes("83.3% (25/30)"));
  assert.ok(page.includes("60.0% (18/30)"));
  assert.ok(page.includes("93.3% (28/30)"), "measured hybrid result is published");
  assert.ok(page.includes("target, not measured"));
  assert.ok(page.includes("not real-world accuracy"));
  assert.ok(page.includes("## Live incidents"));
  assert.ok(page.includes("false fix caught by human review"));
  assert.ok(page.includes("not a verified fix"));
  assert.ok(page.includes("52716207949"));
  assert.ok(!page.includes("—"), "no em dashes");
});

test("a pending run renders no percentage", () => {
  const page = renderEvaluation({
    ...measured,
    runs: [{ name: "Hybrid", date: null, accuracy: null, note: "waiting" }],
  });
  const hybridLine = page.split("\n").find((line) => line.includes("Hybrid"));
  assert.ok(hybridLine?.includes("pending"));
  assert.ok(!hybridLine?.includes("%"));
});
