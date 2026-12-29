import type {
  ModelClient,
  ModelMessage,
  ModelResponse,
  ToolCall,
  ToolDefinition,
} from "./agent.ts";

/**
 * Model provider adapters behind the ModelClient interface.
 * API keys come from the environment only, never from code, config
 * files, or chat. Fetch is injectable so request and response mapping
 * is unit-tested without a live key.
 */

export type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export const REQUEST_TIMEOUT_MS = 60_000;

const defaultFetch: FetchLike = async (url, init) => {
  const response = await fetch(url, init);
  return { ok: response.ok, status: response.status, json: () => response.json() };
};

/**
 * Retry transient provider failures (429 rate limit, 503 high demand)
 * with backoff. Daily-quota 429s will still fail after retries, and
 * the provider message says so; per-minute spikes recover.
 */
export async function fetchWithRetry(
  fetchImpl: FetchLike,
  url: string,
  init: Parameters<FetchLike>[1],
  delaysMs: number[] = [5_000, 15_000, 30_000],
): Promise<Awaited<ReturnType<FetchLike>>> {
  const attempt = () =>
    fetchImpl(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  let response = await attempt();
  for (const delay of delaysMs) {
    if (response.ok || (response.status !== 429 && response.status !== 503)) break;
    await new Promise((resolve) => setTimeout(resolve, delay));
    response = await attempt();
  }
  return response;
}

export class GeminiClient implements ModelClient {
  readonly name: string;
  private apiKey: string;
  private fetchImpl: FetchLike;

  constructor(apiKey: string, model = "gemini-3.5-flash-lite", fetchImpl: FetchLike = defaultFetch) {
    this.apiKey = apiKey;
    this.name = model;
    this.fetchImpl = fetchImpl;
  }

  async complete(messages: ModelMessage[], tools: ToolDefinition[]): Promise<ModelResponse> {
    const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n");
    const contents = messages
      .filter((m) => m.role !== "system")
      .map((m) => {
        if (m.role === "tool") {
          return {
            role: "user",
            parts: [
              {
                functionResponse: {
                  name: m.toolName,
                  response: { result: m.content },
                },
              },
            ],
          };
        }
        if (m.role === "assistant" && m.toolCalls?.length) {
          return {
            role: "model",
            parts: m.toolCalls.map((call) => ({
              functionCall: { name: call.name, args: call.arguments },
              ...(call.providerData?.thoughtSignature
                ? { thoughtSignature: call.providerData.thoughtSignature }
                : {}),
            })),
          };
        }
        return {
          role: m.role === "assistant" ? "model" : "user",
          parts: [{ text: m.content }],
        };
      });

    const response = await fetchWithRetry(
      this.fetchImpl,
      `https://generativelanguage.googleapis.com/v1beta/models/${this.name}:generateContent`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": this.apiKey },
        body: JSON.stringify({
          systemInstruction: system ? { parts: [{ text: system }] } : undefined,
          contents,
          tools: [
            {
              functionDeclarations: tools.map((tool) => ({
                name: tool.name,
                description: tool.description,
                parameters: tool.parameters,
              })),
            },
          ],
        }),
      },
    );
    if (!response.ok) {
      const detail = await response.json().catch(() => null) as any;
      const message = detail?.error?.message ?? "no detail returned";
      throw new Error(`Gemini request failed with status ${response.status}: ${message}`);
    }
    const data = (await response.json()) as Record<string, any>;
    const parts: Array<Record<string, any>> =
      data.candidates?.[0]?.content?.parts ?? [];
    const toolCalls: ToolCall[] = parts
      .filter((part) => part.functionCall)
      .map((part, index) => ({
        id: `gemini-${index}`,
        name: part.functionCall.name,
        arguments: part.functionCall.args ?? {},
        providerData: part.thoughtSignature
          ? { thoughtSignature: part.thoughtSignature }
          : undefined,
      }));
    const text = parts.filter((part) => part.text).map((part) => part.text).join("");
    return {
      text: text || undefined,
      toolCalls: toolCalls.length ? toolCalls : undefined,
      usage: {
        inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
      },
    };
  }
}

export class OpenAiCompatibleClient implements ModelClient {
  readonly name: string;
  private apiKey: string;
  private baseUrl: string;
  private fetchImpl: FetchLike;

  constructor(
    apiKey: string,
    model = "gpt-4o-mini",
    baseUrl = "https://api.openai.com/v1",
    fetchImpl: FetchLike = defaultFetch,
  ) {
    this.apiKey = apiKey;
    this.name = model;
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.fetchImpl = fetchImpl;
  }

  async complete(messages: ModelMessage[], tools: ToolDefinition[]): Promise<ModelResponse> {
    const response = await fetchWithRetry(this.fetchImpl, `${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.name,
        messages: messages.map((m) => {
          if (m.role === "tool") {
            return { role: "tool", content: m.content, tool_call_id: m.toolCallId };
          }
          if (m.role === "assistant" && m.toolCalls?.length) {
            return {
              role: "assistant",
              content: m.content || null,
              tool_calls: m.toolCalls.map((call) => ({
                id: call.id,
                type: "function",
                function: { name: call.name, arguments: JSON.stringify(call.arguments) },
              })),
            };
          }
          return { role: m.role, content: m.content };
        }),
        tools: tools.map((tool) => ({
          type: "function",
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          },
        })),
      }),
    });
    if (!response.ok) throw new Error(`model request failed with status ${response.status}`);
    const data = (await response.json()) as Record<string, any>;
    const message = data.choices?.[0]?.message ?? {};
    const toolCalls: ToolCall[] = (message.tool_calls ?? []).map(
      (call: Record<string, any>) => {
        let parsedArgs: Record<string, unknown>;
        try {
          parsedArgs = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
        } catch {
          throw new Error(
            `model returned invalid JSON arguments for tool ${String(call.function?.name ?? "unknown")}`,
          );
        }
        return {
          id: call.id,
          name: call.function.name,
          arguments: parsedArgs,
        };
      },
    );
    return {
      text: message.content ?? undefined,
      toolCalls: toolCalls.length ? toolCalls : undefined,
      usage: {
        inputTokens: data.usage?.prompt_tokens ?? 0,
        outputTokens: data.usage?.completion_tokens ?? 0,
      },
    };
  }
}

/**
 * Provider selection from the environment:
 * FIXPROOF_PROVIDER=gemini|openai, FIXPROOF_MODEL optional,
 * GEMINI_API_KEY or OPENAI_API_KEY for the key. The key is read here
 * and nowhere else, and is never logged.
 */
export function createModelClientFromEnv(
  env: Record<string, string | undefined> = process.env,
): ModelClient {
  const provider = (env.FIXPROOF_PROVIDER ?? "gemini").toLowerCase();
  if (provider === "gemini") {
    const key = env.GEMINI_API_KEY;
    if (!key) throw new Error("GEMINI_API_KEY is not set in the environment");
    return new GeminiClient(key, env.FIXPROOF_MODEL ?? "gemini-3.5-flash-lite");
  }
  if (provider === "openai") {
    const key = env.OPENAI_API_KEY;
    if (!key) throw new Error("OPENAI_API_KEY is not set in the environment");
    return new OpenAiCompatibleClient(
      key,
      env.FIXPROOF_MODEL ?? "gpt-4o-mini",
      env.FIXPROOF_BASE_URL ?? "https://api.openai.com/v1",
    );
  }
  throw new Error(`unknown FIXPROOF_PROVIDER: ${provider}`);
}
