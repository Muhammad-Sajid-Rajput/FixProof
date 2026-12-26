import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeFix, mayProposeToHuman } from "../src/proof.ts";

test("reproduced, targeted pass, regression pass: proven", () => {
  const card = judgeFix({
    reproducedBefore: true,
    targetedPassAfter: true,
    regressionPassAfter: true,
  });
  assert.equal(card.verdict, "proven");
  assert.equal(mayProposeToHuman(card), true);
});

test("green tests without reproduction prove nothing", () => {
  const card = judgeFix({
    reproducedBefore: false,
    targetedPassAfter: true,
    regressionPassAfter: true,
  });
  assert.equal(card.verdict, "not-proven");
  assert.equal(mayProposeToHuman(card), false);
});

test("breaking regression tests is a rejection, not a maybe", () => {
  const card = judgeFix({
    reproducedBefore: true,
    targetedPassAfter: true,
    regressionPassAfter: false,
  });
  assert.equal(card.verdict, "rejected");
  assert.equal(mayProposeToHuman(card), false);
});

test("targeted tests still failing is not proven", () => {
  const card = judgeFix({
    reproducedBefore: true,
    targetedPassAfter: false,
    regressionPassAfter: true,
  });
  assert.equal(card.verdict, "not-proven");
});

test("human rejection overrides green tests", () => {
  const card = judgeFix({
    reproducedBefore: true,
    targetedPassAfter: true,
    regressionPassAfter: true,
    humanRejected: true,
  });
  assert.equal(card.verdict, "rejected");
});

test("preference rejection keeps the proof but blocks the proposal", () => {
  const card = judgeFix({
    reproducedBefore: true,
    targetedPassAfter: true,
    regressionPassAfter: true,
    humanRejected: true,
    humanRejectionKind: "preference",
  });
  assert.equal(card.verdict, "proven");
  assert.equal(mayProposeToHuman(card), false);
});

test("targeted failure with full-suite failure is not-proven, not rejected", () => {
  const card = judgeFix({
    reproducedBefore: true,
    targetedPassAfter: false,
    regressionPassAfter: false,
  });
  assert.equal(card.verdict, "not-proven");
});
