import type { Diagnosis, EvalCase, FailureCategory } from "./types.ts";

/**
 * Rule-based baseline diagnoser.
 *
 * This is deliberately not the product. It is the floor every smarter
 * diagnoser (incident memory, LLM agent) must beat on the labelled
 * dataset, measured the same way. If the agent cannot beat a page of
 * regexes, the agent is not ready, and the harness will say so.
 *
 * Rules run most-specific first: a missing module also produces a
 * TypeScript error code, and a snapshot failure also looks like an
 * assertion, so order is part of correctness.
 */

interface Rule {
  category: FailureCategory;
  pattern: RegExp;
  confidence: number;
  summary: string;
}

const RULES: Rule[] = [
  {
    category: "missing-dependency",
    pattern:
      /(cannot find module|module not found|err_module_not_found|no such file or directory.*node_modules|npm err!.*404)/i,
    confidence: 0.9,
    summary: "A module or package could not be resolved at build or run time.",
  },
  {
    category: "syntax-error",
    pattern: /(syntaxerror|unexpected token|unexpected end of input|parsing error)/i,
    confidence: 0.9,
    summary: "The code could not be parsed.",
  },
  {
    category: "type-error",
    pattern: /\bTS\d{4}\b|type '.*' is not assignable|property '.*' does not exist on type/i,
    confidence: 0.9,
    summary: "TypeScript reported a type mismatch.",
  },
  {
    category: "snapshot-mismatch",
    pattern: /(snapshot.*(failed|mismatch|does not match)|obsolete snapshot|new snapshot was not written)/i,
    confidence: 0.85,
    summary: "A stored snapshot no longer matches the rendered output.",
  },
  {
    category: "lint",
    pattern: /(eslint|prettier|✖ \d+ problems? \(\d+ errors?)/i,
    confidence: 0.85,
    summary: "Lint or formatting rules failed the build.",
  },
  {
    category: "timeout",
    pattern: /(timed out|timeout of \d+ ?ms exceeded|exceeded timeout|jest did not exit)/i,
    confidence: 0.8,
    summary: "A test or step exceeded its time limit.",
  },
  {
    category: "environment",
    pattern:
      /(econnrefused|enotfound|getaddrinfo|environment variable .* (is )?(not set|missing|undefined)|process\.env\.\w+ is undefined|permission denied|eacces)/i,
    confidence: 0.75,
    summary: "The CI environment is missing something the code expects.",
  },
  {
    category: "build-config",
    pattern:
      /(tsconfig|vite\.config|webpack|rollup|esbuild|invalid (option|configuration)|unknown option|configuration error)/i,
    confidence: 0.7,
    summary: "Build tooling configuration is invalid or inconsistent.",
  },
  {
    category: "test-assertion",
    pattern:
      /(expect\(.*\)\.(toBe|toEqual|toContain|toThrow)|assertionerror|expected .+ received|expected .* (to|but) )/i,
    confidence: 0.8,
    summary: "A test assertion failed: actual output differs from expected.",
  },
  {
    category: "runtime-error",
    pattern:
      /(typeerror|referenceerror|rangeerror|cannot read propert|is not a function|is not defined|unhandled(rejection| exception))/i,
    confidence: 0.8,
    summary: "The code threw an unhandled error at run time.",
  },
];

export function classifyLog(log: string): Diagnosis {
  const lines = log.split("\n").map((line) => line.trim()).filter(Boolean);
  for (const rule of RULES) {
    const evidence = lines.filter((line) => rule.pattern.test(line)).slice(0, 3);
    if (evidence.length > 0) {
      return {
        category: rule.category,
        confidence: rule.confidence,
        evidence,
        summary: rule.summary,
      };
    }
  }
  return {
    category: "unknown",
    confidence: 0.2,
    evidence: [],
    summary: "No known failure pattern matched this log.",
  };
}

export function baselineDiagnoser(evalCase: EvalCase): Diagnosis {
  return classifyLog(evalCase.logExcerpt);
}
