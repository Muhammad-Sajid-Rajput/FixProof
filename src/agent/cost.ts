/**
 * Cost estimation per incident. Prices are per million tokens, in USD,
 * and are estimates that drift as providers change pricing. Override
 * with FIXPROOF_PRICE_INPUT_PER_MTOK and FIXPROOF_PRICE_OUTPUT_PER_MTOK
 * so published cost numbers can state the price basis they used.
 */

export interface TokenPrices {
  inputPerMillion: number;
  outputPerMillion: number;
}

const KNOWN_PRICES: Record<string, TokenPrices> = {
  "gemini-3.8-flash": { inputPerMillion: 0.75, outputPerMillion: 3.75 },
  "gemini-3.5-flash-lite": { inputPerMillion: 0.3, outputPerMillion: 2.5 },
  "gemini-2.5-flash": { inputPerMillion: 0.3, outputPerMillion: 2.5 },
  "gemini-2.5-pro": { inputPerMillion: 1.25, outputPerMillion: 10 },
  "gpt-4o-mini": { inputPerMillion: 0.15, outputPerMillion: 0.6 },
  "gpt-4o": { inputPerMillion: 2.5, outputPerMillion: 10 },
};

export function pricesForModel(
  model: string,
  env: Record<string, string | undefined> = process.env,
): TokenPrices {
  const input = Number(env.FIXPROOF_PRICE_INPUT_PER_MTOK);
  const output = Number(env.FIXPROOF_PRICE_OUTPUT_PER_MTOK);
  if (Number.isFinite(input) && input > 0 && Number.isFinite(output) && output > 0) {
    return { inputPerMillion: input, outputPerMillion: output };
  }
  return KNOWN_PRICES[model] ?? { inputPerMillion: 0, outputPerMillion: 0 };
}

export function estimateCostUsd(
  model: string,
  usage: { inputTokens: number; outputTokens: number },
  env: Record<string, string | undefined> = process.env,
): number {
  const prices = pricesForModel(model, env);
  return (
    (usage.inputTokens / 1_000_000) * prices.inputPerMillion +
    (usage.outputTokens / 1_000_000) * prices.outputPerMillion
  );
}
