import { validatePatchContent, validatePatchPath } from "../proof-runner.ts";
import type { Diagnosis, FailureCategory } from "../types.ts";
import { FAILURE_CATEGORIES } from "../types.ts";

/**
 * Bounded diagnosis agent.
 *
 * The agent proposes; it never decides. It can read files, search code,
 * and retrieve incident memory through tools, then it must submit a
 * structured diagnosis and optionally a patch. The proof gate decides
 * whether the patch is real, and a human decides whether it merges.
 *
 * Bounds are enforced here, not requested in the prompt: maximum steps,
 * maximum tool calls, a token budget, and a wall-clock timeout. A model
 * that loops, hallucinates a category, or returns no evidence fails
 * validation instead of reaching the proof stage.
 */

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  /** Opaque provider data that must be echoed back, e.g. Gemini thought signatures. */
  providerData?: Record<string, unknown>;
}

export interface ModelMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface ModelResponse {
  text?: string;
  toolCalls?: ToolCall[];
  usage: { inputTokens: number; outputTokens: number };
}

export interface ModelClient {
  readonly name: string;
  complete(messages: ModelMessage[], tools: ToolDefinition[]): Promise<ModelResponse>;
}

export interface AgentTools {
  readFile(path: string, startLine?: number, endLine?: number): Promise<string>;
  searchCode(query: string): Promise<string>;
  retrieveMemory(logExcerpt: string): Promise<string>;
}

export interface ProposedPatch {
  path: string;
  content: string;
  summary: string;
}

export interface AgentResult {
  diagnosis: Diagnosis;
  patch?: ProposedPatch;
  steps: number;
  toolCalls: number;
  usage: { inputTokens: number; outputTokens: number };
}

export interface AgentLimits {
  maxSteps: number;
  maxToolCalls: number;
  maxTotalTokens: number;
  timeoutMs: number;
}

export const DEFAULT_LIMITS: AgentLimits = {
  maxSteps: 8,
  maxToolCalls: 12,
  maxTotalTokens: 60_000,
  timeoutMs: 120_000,
};

export const AGENT_TOOLS: ToolDefinition[] = [
  {
    name: "read_file",
    description: "Read one file from the repository by relative path, optionally sliced by 1-based line range.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        startLine: { type: "number" },
        endLine: { type: "number" },
      },
      required: ["path"],
    },
  },
  {
    name: "search_code",
    description: "Search repository code for a literal string.",
    parameters: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    },
  },
  {
    name: "retrieve_memory",
    description:
      "Retrieve similar past incidents from memory. Evidence only; memory never proves a fix.",
    parameters: {
      type: "object",
      properties: { logExcerpt: { type: "string" } },
      required: ["logExcerpt"],
    },
  },
  {
    name: "submit_diagnosis",
    description:
      "Submit the final structured diagnosis. Call exactly once, when done investigating.",
    parameters: {
      type: "object",
      properties: {
        category: { type: "string", enum: [...FAILURE_CATEGORIES] },
        confidence: { type: "number", minimum: 0, maximum: 1 },
        rootCause: { type: "string" },
        evidence: { type: "array", items: { type: "string" } },
        patch: {
          type: "object",
          properties: {
            path: { type: "string" },
            content: { type: "string" },
            summary: { type: "string" },
          },
          required: ["path", "content", "summary"],
        },
      },
      required: ["category", "confidence", "rootCause", "evidence"],
    },
  },
];

const SYSTEM_PROMPT = [
  "You are the FixProof diagnosis agent for TypeScript and Node CI failures on GitHub Actions.",
  "The log usually contains enough evidence. Use at most two investigation tool calls, then submit exactly one structured diagnosis.",
  "Evidence must quote or cite what you actually saw in the log, files, or memory.",
  "Retrieved memory is evidence, not proof. A similar past incident does not prove this root cause.",
  "Propose a patch only when you are confident in the root cause. Keep it minimal.",
  "Patch content replaces the whole file. Return the complete file: preserve every existing export and all unrelated code, changing only the lines the fix needs. A patch that removes an exported name is rejected.",
  "Never propose changes to workflow files or test files. The fix must be in source code, never in the tests that verify it. You cannot merge anything; a human approves.",
  "Category definitions:",
  "- type-error: TypeScript type checking failed, for example TS codes, missing exports, wrong argument types.",
  "- syntax-error: the code cannot be parsed, for example unclosed tags, brackets, or unexpected tokens.",
  "- test-assertion: a test ran and an expectation failed, expected versus received.",
  "- snapshot-mismatch: a stored snapshot no longer matches rendered output.",
  "- missing-dependency: a package or module cannot be found or installed, including registry 404s.",
  "- lint: a linter rule violation, no test or type failure.",
  "- build-config: bundler, compiler, or tool configuration is wrong, including unknown config options.",
  "- runtime-error: code crashed while executing, for example null access or unhandled exceptions in app code.",
  "- environment: the machine or CI environment is the problem, for example ports in use, timezone, missing env vars, OS differences.",
  "- timeout: something exceeded a time limit, test or job killed for taking too long.",
  "- unknown: the log genuinely does not establish a category.",
].join("\n");

export function validateDiagnosis(
  raw: Record<string, unknown>,
  originalPatchContent?: string,
): {
  diagnosis: Diagnosis;
  patch?: ProposedPatch;
} {
  const category = raw.category as FailureCategory;
  if (!FAILURE_CATEGORIES.includes(category)) {
    throw new Error(`invalid diagnosis category: ${String(raw.category)}`);
  }
  const confidence = raw.confidence;
  if (typeof confidence !== "number" || confidence < 0 || confidence > 1) {
    throw new Error("diagnosis confidence must be a number between 0 and 1");
  }
  const rootCause = raw.rootCause;
  if (typeof rootCause !== "string" || !rootCause.trim()) {
    throw new Error("diagnosis rootCause is required");
  }
  const evidence = raw.evidence;
  if (
    !Array.isArray(evidence) ||
    evidence.length === 0 ||
    !evidence.every((line) => typeof line === "string" && line.trim())
  ) {
    throw new Error("diagnosis evidence must be a non-empty list of strings");
  }

  let patch: ProposedPatch | undefined;
  if (raw.patch !== undefined && raw.patch !== null) {
    const candidate = raw.patch as Record<string, unknown>;
    const path = candidate.path;
    const content = candidate.content;
    const summary = candidate.summary;
    if (
      typeof path !== "string" ||
      typeof content !== "string" ||
      typeof summary !== "string" ||
      !path.trim() ||
      !summary.trim()
    ) {
      throw new Error("patch requires path, content, and summary");
    }
    const safePath = validatePatchPath(path);
    validatePatchContent(safePath, originalPatchContent, content);
    patch = { path: safePath, content, summary };
  }

  return {
    diagnosis: {
      category,
      confidence,
      evidence: evidence as string[],
      summary: rootCause,
    },
    patch,
  };
}

export class DiagnosisAgent {
  private model: ModelClient;
  private tools: AgentTools;
  private limits: AgentLimits;

  constructor(model: ModelClient, tools: AgentTools, limits: AgentLimits = DEFAULT_LIMITS) {
    this.model = model;
    this.tools = tools;
    this.limits = limits;
  }

  async diagnose(logExcerpt: string, failingCommand: string): Promise<AgentResult> {
    const startedAt = Date.now();
    const messages: ModelMessage[] = [
      { role: "system", content: SYSTEM_PROMPT },
      {
        role: "user",
        content: `Failing command: ${failingCommand}\n\nFailure log:\n${logExcerpt}`,
      },
    ];
    const usage = { inputTokens: 0, outputTokens: 0 };
    let toolCalls = 0;

    for (let step = 1; step <= this.limits.maxSteps; step++) {
      if (Date.now() - startedAt > this.limits.timeoutMs) {
        throw new Error(`agent timed out after ${this.limits.timeoutMs}ms`);
      }
      // Force convergence: after a few investigation calls, the only
      // tool offered is submit_diagnosis. A model that keeps searching
      // irrelevant files cannot burn the whole step budget. Learned
      // from the first real eval run: 26 of 30 cases hit the step
      // budget without submitting.
      const mustSubmit = step >= 4 || toolCalls >= 4;
      const offeredTools = mustSubmit
        ? AGENT_TOOLS.filter((tool) => tool.name === "submit_diagnosis")
        : AGENT_TOOLS;
      if (mustSubmit && step === 4) {
        messages.push({
          role: "user",
          content:
            "Stop investigating. Submit your diagnosis now with submit_diagnosis, using the evidence you already have.",
        });
      }
      const response = await this.model.complete(messages, offeredTools);
      usage.inputTokens += response.usage.inputTokens;
      usage.outputTokens += response.usage.outputTokens;
      if (usage.inputTokens + usage.outputTokens > this.limits.maxTotalTokens) {
        throw new Error(`agent exceeded token budget ${this.limits.maxTotalTokens}`);
      }

      const calls = response.toolCalls ?? [];
      if (calls.length === 0) {
        throw new Error("agent stopped without submitting a diagnosis");
      }
      messages.push({ role: "assistant", content: response.text ?? "", toolCalls: calls });

      for (const call of calls) {
        toolCalls++;
        if (toolCalls > this.limits.maxToolCalls) {
          throw new Error(`agent exceeded tool call budget ${this.limits.maxToolCalls}`);
        }
        if (call.name === "submit_diagnosis") {
          try {
            const rawPatch = call.arguments.patch as
              | Record<string, unknown>
              | undefined;
            let originalContent: string | undefined;
            if (rawPatch && typeof rawPatch.path === "string") {
              try {
                originalContent = await this.tools.readFile(rawPatch.path);
              } catch {
                originalContent = undefined;
              }
            }
            const { diagnosis, patch } = validateDiagnosis(
              call.arguments,
              originalContent,
            );
            return { diagnosis, patch, steps: step, toolCalls, usage };
          } catch (error) {
            // Invalid submission is feedback, not a dead case: tell the
            // model what was wrong and let it resubmit within budget.
            messages.push({
              role: "tool",
              content: `error: ${error instanceof Error ? error.message : String(error)}. Resubmit a corrected diagnosis.`,
              toolCallId: call.id,
              toolName: call.name,
            });
            continue;
          }
        }
        const result = await this.runTool(call);
        messages.push({
          role: "tool",
          content: result,
          toolCallId: call.id,
          toolName: call.name,
        });
      }
    }
    throw new Error(`agent exceeded step budget ${this.limits.maxSteps}`);
  }

  private async runTool(call: ToolCall): Promise<string> {
    try {
      switch (call.name) {
        case "read_file":
          return await this.tools.readFile(
            String(call.arguments.path ?? ""),
            typeof call.arguments.startLine === "number" ? call.arguments.startLine : undefined,
            typeof call.arguments.endLine === "number" ? call.arguments.endLine : undefined,
          );
        case "search_code":
          return await this.tools.searchCode(String(call.arguments.query ?? ""));
        case "retrieve_memory":
          return await this.tools.retrieveMemory(String(call.arguments.logExcerpt ?? ""));
        default:
          return `error: unknown tool ${call.name}`;
      }
    } catch (error) {
      return `error: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
}
