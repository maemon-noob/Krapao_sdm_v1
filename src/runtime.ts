import { loadConfig, type SdmConfig } from "./config.js";
import { DecisionRouter } from "./router.js";
import { TraceStore } from "./trace.js";
import { MockProvider } from "./providers/mock.js";
import { OpenAICompatibleAdapter } from "./providers/openai-compatible.js";
import { TwitterFeed } from "./feed.js";
import { BtcMarketData } from "./market.js";
import type { ProviderAdapter } from "./types.js";

export interface Runtime {
  config: SdmConfig;
  router: DecisionRouter;
  feed: TwitterFeed;
  market: BtcMarketData;
}

export function createRuntime(env: NodeJS.ProcessEnv = process.env, providerOverride?: ProviderAdapter): Runtime {
  const config = loadConfig(env);
  const traces = new TraceStore(config.traceLimit, config.traceFile);

  let provider: ProviderAdapter;
  if (providerOverride) {
    provider = providerOverride;
  } else if (config.forceMock || !config.baseUrl) {
    provider = new MockProvider();
  } else {
    provider = new OpenAICompatibleAdapter(config.providerName, {
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      timeoutMs: config.requestTimeoutMs,
    });
  }

  const router = new DecisionRouter(config, provider, traces);
  const feed = new TwitterFeed({
    accounts: config.feedAccounts,
    limit: config.feedLimit,
    ttlMs: config.feedTtlMs,
    timeoutMs: config.feedTimeoutMs,
  });
  const market = new BtcMarketData({
    ttlMs: config.marketTtlMs,
    maxContextChars: config.marketMaxContextChars,
    timeoutMs: config.marketTimeoutMs,
  });
  return { config, router, feed, market };
}
