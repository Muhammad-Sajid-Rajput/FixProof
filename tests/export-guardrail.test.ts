import { test } from "node:test";
import assert from "node:assert/strict";
import { exportedNames, validatePatchContent } from "../src/proof-runner.ts";
import { validateDiagnosis } from "../src/agent/agent.ts";

const ORIGINAL = [
  "export function getTargetIdFromHref(href) { return href.slice(2); }",
  "export function scrollToSection(id) { return true; }",
  "export function handleAnchorClick(event, href) { return false; }",
  "export function isExternalLink(href) { return false; }",
].join("\n");

test("removing named exports is rejected and names them", () => {
  const patched =
    "export function getTargetIdFromHref(href) { return href.slice(1); }";
  assert.throws(
    () => validatePatchContent("src/navigation.js", ORIGINAL, patched),
    /removes exported names from src\/navigation\.js: scrollToSection, handleAnchorClick, isExternalLink/,
  );
});

test("preserving all exports passes", () => {
  const patched = ORIGINAL.replace("slice(2)", "slice(1)");
  validatePatchContent("src/navigation.js", ORIGINAL, patched);
});

test("adding an export passes", () => {
  const patched = ORIGINAL + "\nexport const VERSION = 1;";
  validatePatchContent("src/navigation.js", ORIGINAL, patched);
});

test("export list public names are what must be preserved", () => {
  const original = "const a = 1; const b = 2;\nexport { a, b as beta };";
  validatePatchContent(
    "src/mod.ts",
    original,
    "const a = 1; const b = 2;\nexport { a, b as beta };",
  );
  assert.throws(
    () =>
      validatePatchContent(
        "src/mod.ts",
        original,
        "const a = 1; const b = 2;\nexport { a, b };",
      ),
    /removes exported names.*beta/,
  );
});

test("default export removal is rejected", () => {
  assert.throws(
    () =>
      validatePatchContent(
        "src/App.jsx",
        "export default function App() {}",
        "export function App() {}",
      ),
    /removes exported names.*default/,
  );
});

test("type and interface exports are preserved", () => {
  const original =
    "export interface User { id: string }\nexport type Role = 'admin';\nexport const x = 1;";
  assert.throws(
    () => validatePatchContent("src/types.ts", original, "export const x = 1;"),
    /User, Role/,
  );
});

test("non-JS files and new files are unaffected", () => {
  validatePatchContent("README.md", "export function a() {}", "plain text");
  validatePatchContent("src/new.ts", undefined, "export const x = 1;");
  validatePatchContent("src/empty.ts", "const x = 1;", "const y = 2;");
});

test("exportedNames covers declarations, lists, default, star", () => {
  const names = exportedNames(
    [
      "export async function run() {}",
      "export class Thing {}",
      "export const A = 1;",
      "const b = 2; export { b as beta };",
      "export * from './other.ts';",
      "export default run;",
    ].join("\n"),
  );
  assert.deepEqual(
    [...names].sort(),
    ["*", "A", "Thing", "beta", "default", "run"],
  );
});

test("validateDiagnosis rejects a patch that drops exports", () => {
  assert.throws(
    () =>
      validateDiagnosis(
        {
          category: "test-assertion",
          confidence: 0.9,
          rootCause: "slice off by one",
          evidence: ["expected projects, received rojects"],
          patch: {
            path: "src/navigation.js",
            content:
              "export function getTargetIdFromHref(href) { return href.slice(1); }",
            summary: "fix slice",
          },
        },
        ORIGINAL,
      ),
    /removes exported names/,
  );
});
