/**
 * Runtime configuration for Krapao SDM v1.
 *
 * The router has exactly one decider slot and makes exactly one upstream call
 * per decision. There is no retry, fallback or review pass to configure.
 */
export interface SdmConfig {
  port: number;
  host: string;
  providerName: string;
  baseUrl?: string;
  apiKey?: string;
  model: string;
  priceIn: number;
  priceOut: number;
  contextWindow: number;
  temperature: number;
  maxTokens: number;
  reasoningEffort?: string;
  requestTimeoutMs: number;
  maxContextChars: number;
  maxQuestionChars: number;
  traceFile?: string;
  traceLimit: number;
  includeReasoning: boolean;
  forceMock: boolean;
  apiKeys: string[];
  feedAccounts: string[];
  feedTtlMs: number;
  feedLimit: number;
  feedTimeoutMs: number;
  marketTtlMs: number;
  marketMaxContextChars: number;
  marketTimeoutMs: number;
}

export const DEFAULT_FEED_ACCOUNTS = [
  "BitcoinMagazine",
  "BitcoinNewsCom",
  "BitcoinArchive",
  "Strategy",
  "BitcoinCom",
];

function num(value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SdmConfig {
  const baseUrl = env.SDM_BASE_URL ?? env.CUSTOM_BASE_URL ?? env.NANO_BASE_URL;
  const apiKey = env.SDM_API_KEY ?? env.CUSTOM_API_KEY ?? env.NANO_API_KEY;
  return {
    port: num(env.SDM_PORT ?? env.PORT, 8099),
    host: env.SDM_HOST ?? "127.0.0.1",
    providerName: env.SDM_PROVIDER ?? "custom",
    baseUrl: baseUrl?.trim() || undefined,
    apiKey: apiKey?.trim() || undefined,
    model: env.SDM_MODEL ?? "mistral-5-nano",
    priceIn: num(env.SDM_PRICE_IN, 0),
    priceOut: num(env.SDM_PRICE_OUT, 0),
    contextWindow: num(env.SDM_CONTEXT_WINDOW, 500_000),
    temperature: num(env.SDM_TEMPERATURE, 0),
    maxTokens: Math.max(1, Math.trunc(num(env.SDM_MAX_TOKENS, 8192))),
    reasoningEffort: env.SDM_REASONING_EFFORT?.trim() || undefined,
    requestTimeoutMs: Math.max(
      1,
      Math.min(2_147_483_647, Math.trunc(num(env.SDM_REQUEST_TIMEOUT_MS, 120_000))),
    ),
    maxContextChars: Math.trunc(num(env.SDM_MAX_CONTEXT_CHARS, 300_000)),
    maxQuestionChars: Math.trunc(num(env.SDM_MAX_QUESTION_CHARS, 4_000)),
    traceFile: env.SDM_TRACE_FILE?.trim() || undefined,
    traceLimit: Math.max(1, Math.trunc(num(env.SDM_TRACE_LIMIT, 500))),
    includeReasoning: bool(env.SDM_TRACE_REASONING, true),
    forceMock: bool(env.SDM_FORCE_MOCK, false),
    apiKeys: list(env.SDM_API_KEYS),
    feedAccounts: list(env.SDM_FEED_ACCOUNTS).length ? list(env.SDM_FEED_ACCOUNTS) : [...DEFAULT_FEED_ACCOUNTS],
    feedTtlMs: Math.max(0, Math.trunc(num(env.SDM_FEED_TTL_MS, 120_000))),
    feedLimit: Math.max(1, Math.trunc(num(env.SDM_FEED_LIMIT, 50))),
    feedTimeoutMs: Math.max(1, Math.trunc(num(env.SDM_FEED_TIMEOUT_MS, 20_000))),
    marketTtlMs: Math.max(0, Math.trunc(num(env.SDM_MARKET_TTL_MS, 60_000))),
    marketMaxContextChars: Math.max(10_000, Math.trunc(num(env.SDM_MARKET_MAX_CONTEXT_CHARS, 120_000))),
    marketTimeoutMs: Math.max(1, Math.trunc(num(env.SDM_MARKET_TIMEOUT_MS, 15_000))),
  };
}

export function modelSpec(config: SdmConfig): {
  slot: string;
  id: string;
  provider: string;
  price: { in: number; out: number; updated: string };
  contextWindow: number;
} {
  return {
    slot: "decider",
    id: config.model,
    provider: config.providerName,
    price: { in: config.priceIn, out: config.priceOut, updated: new Date().toISOString().slice(0, 10) },
    contextWindow: config.contextWindow,
  };
}
