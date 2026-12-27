/**
 * Live X/Twitter feed for the $bitcoin trading demo.
 *
 * X's search endpoint requires a signed-in account, so this source reads the
 * latest posts of a curated set of active Bitcoin-focused accounts through the
 * public web GraphQL endpoints with a guest token. Accounts are fetched
 * concurrently, retweets and non-bitcoin posts are filtered out, duplicates
 * are removed and the newest `limit` posts are returned.
 *
 * Results are cached for `ttlMs` (default 120s) to stay within guest rate
 * limits while the demo page polls every 30s.
 */
import {
  GQL_BEARER,
  GQL_FEATURES,
  OP_USER_BY_SCREEN_NAME,
  OP_USER_TWEETS,
  X_UA,
} from "./xfeatures.js";

export class FeedError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 503 = 503,
  ) {
    super(message);
    this.name = "FeedError";
  }
}

export interface FeedTweet {
  id: string;
  text: string;
  createdAt: string;
  author: { handle: string; name: string };
  metrics: { likes: number; replies: number; retweets: number; quotes: number; views: number | null };
  url: string;
}

export interface FeedPayload {
  source: "x-guest-timeline";
  query: string;
  accounts: string[];
  fetchedAt: string;
  count: number;
  cached: boolean;
  stale?: boolean;
  warnings?: string[];
  tweets: FeedTweet[];
}

export interface TwitterFeedOptions {
  accounts: string[];
  limit?: number;
  ttlMs?: number;
  timeoutMs?: number;
  filter?: RegExp;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const BITCOIN_FILTER = /(bitcoin|btc|₿)/i;

function num(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

function asRecord(value: unknown): Record<string, any> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, any>)
    : null;
}

function tweetFromResult(result: unknown, fallbackHandle: string): FeedTweet | null {
  const r = asRecord(result);
  if (!r || r.__typename !== "Tweet") return null;
  const legacy = asRecord(r.legacy);
  const id = typeof r.rest_id === "string" ? r.rest_id : null;
  if (!legacy || !id) return null;

  const noteText = asRecord(asRecord(asRecord(r.note_tweet)?.note_tweet_results)?.result)?.text;
  const text = typeof noteText === "string" && noteText.length > 0 ? noteText : legacy.full_text;
  if (typeof text !== "string" || text.startsWith("RT @")) return null;

  const user = asRecord(asRecord(asRecord(r.core)?.user_results)?.result);
  const userCore = asRecord(user?.core);
  const userLegacy = asRecord(user?.legacy);
  const handle =
    (typeof userCore?.screen_name === "string" && userCore.screen_name) ||
    (typeof userLegacy?.screen_name === "string" && userLegacy.screen_name) ||
    fallbackHandle;
  const name =
    (typeof userCore?.name === "string" && userCore.name) ||
    (typeof userLegacy?.name === "string" && userLegacy.name) ||
    handle;

  const parsed = typeof legacy.created_at === "string" ? Date.parse(legacy.created_at) : NaN;
  const createdAt = Number.isFinite(parsed) ? new Date(parsed).toISOString() : String(legacy.created_at ?? "");
  const viewsRaw = asRecord(r.views)?.count;

  return {
    id,
    text,
    createdAt,
    author: { handle, name },
    metrics: {
      likes: num(legacy.favorite_count),
      replies: num(legacy.reply_count),
      retweets: num(legacy.retweet_count),
      quotes: num(legacy.quote_count),
      views: viewsRaw === undefined ? null : num(viewsRaw),
    },
    url: `https://x.com/${handle}/status/${id}`,
  };
}

/**
 * Extract own-author tweets from a UserTweets timeline response.
 * Handles single tweet entries and thread modules (profile-conversation-*).
 */
export function parseTimelineTweets(json: unknown, handle: string): FeedTweet[] {
  const tweets: FeedTweet[] = [];
  const seen = new Set<string>();

  const add = (result: unknown) => {
    const tweet = tweetFromResult(result, handle);
    if (!tweet || seen.has(tweet.id)) return;
    seen.add(tweet.id);
    tweets.push(tweet);
  };

  const visitEntries = (entries: unknown) => {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      const content = asRecord(asRecord(entry)?.content);
      if (!content) continue;
      const itemContent = asRecord(content.itemContent);
      if (itemContent) {
        const result = asRecord(asRecord(itemContent.tweet_results)?.result);
        if (result?.__typename === "Tweet" && result.legacy) add(result);
      }
      if (Array.isArray(content.items)) {
        for (const moduleItem of content.items) {
          const nestedContent = asRecord(asRecord(asRecord(moduleItem)?.item)?.itemContent);
          const result = asRecord(asRecord(nestedContent?.tweet_results)?.result);
          if (result?.__typename === "Tweet" && result.legacy) add(result);
        }
      }
    }
  };

  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const record = asRecord(node);
    if (!record) return;
    if (Array.isArray(record.instructions)) {
      for (const instruction of record.instructions) {
        const inst = asRecord(instruction);
        if (inst?.type === "TimelineAddEntries") visitEntries(inst.entries);
      }
    }
    for (const value of Object.values(record)) walk(value);
  };

  walk(json);
  return tweets;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

export class TwitterFeed {
  private readonly accounts: string[];
  private readonly limit: number;
  private readonly ttlMs: number;
  private readonly timeoutMs: number;
  private readonly filter: RegExp;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly userIds = new Map<string, string>();
  private guestToken: string | null = null;
  private cache: { at: number; payload: FeedPayload } | null = null;
  private inflight: Promise<FeedPayload> | null = null;

  constructor(opts: TwitterFeedOptions) {
    this.accounts = opts.accounts;
    this.limit = opts.limit ?? 50;
    this.ttlMs = opts.ttlMs ?? 120_000;
    this.timeoutMs = opts.timeoutMs ?? 20_000;
    this.filter = opts.filter ?? BITCOIN_FILTER;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  async get(): Promise<FeedPayload> {
    const now = this.now();
    if (this.cache && now - this.cache.at < this.ttlMs) {
      return { ...this.cache.payload, cached: true };
    }
    if (this.inflight) return this.inflight;
    this.inflight = this.refresh(now).finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async request(url: string, init: RequestInit = {}): Promise<Response> {
    return this.fetchImpl(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(this.timeoutMs),
    });
  }

  private async ensureGuestToken(): Promise<string> {
    if (this.guestToken) return this.guestToken;
    const res = await this.request("https://api.x.com/1.1/guest/activate.json", {
      method: "POST",
      headers: {
        authorization: `Bearer ${GQL_BEARER}`,
        "content-type": "application/json",
        "user-agent": X_UA,
      },
    });
    if (!res.ok) {
      throw new FeedError("feed_auth_failed", `X guest activation failed (HTTP ${res.status})`);
    }
    const json = (await res.json()) as { guest_token?: string };
    if (!json.guest_token) throw new FeedError("feed_auth_failed", "X guest activation returned no token");
    this.guestToken = json.guest_token;
    return this.guestToken;
  }

  private async gql(op: string, variables: Record<string, unknown>, retry = true): Promise<any> {
    const token = await this.ensureGuestToken();
    const params = new URLSearchParams({
      variables: JSON.stringify(variables),
      features: JSON.stringify(GQL_FEATURES),
    });
    let res: Response;
    try {
      res = await this.request(`https://x.com/i/api/graphql/${op}?${params.toString()}`, {
        headers: {
          authorization: `Bearer ${GQL_BEARER}`,
          "x-guest-token": token,
          "x-twitter-active-user": "yes",
          "x-twitter-client-language": "en",
          origin: "https://x.com",
          referer: "https://x.com/",
          "user-agent": X_UA,
        },
      });
    } catch (error) {
      const timedOut =
        error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      throw new FeedError(
        timedOut ? "feed_timeout" : "feed_upstream",
        timedOut ? "X request timed out" : `X transport error: ${error instanceof Error ? error.message : "unknown"}`,
      );
    }
    if ((res.status === 401 || res.status === 403) && retry) {
      this.guestToken = null;
      return this.gql(op, variables, false);
    }
    if (res.status === 429) {
      throw new FeedError("x_rate_limited", "X guest rate limit reached; serving cached feed");
    }
    if (!res.ok) {
      throw new FeedError("feed_upstream", `X returned HTTP ${res.status}`);
    }
    try {
      return (await res.json()) as unknown;
    } catch {
      throw new FeedError("feed_invalid", "X returned malformed JSON");
    }
  }

  private async userId(handle: string): Promise<string> {
    const key = handle.toLowerCase();
    const cached = this.userIds.get(key);
    if (cached) return cached;
    const json = await this.gql(OP_USER_BY_SCREEN_NAME, {
      screen_name: handle,
      withSafetyModeUserFields: false,
    });
    const id = asRecord(asRecord(asRecord(json)?.data)?.user)?.result?.rest_id;
    if (typeof id !== "string" || !id) {
      throw new FeedError("feed_user_not_found", `X user @${handle} was not resolved`);
    }
    this.userIds.set(key, id);
    return id;
  }

  private async userTweets(handle: string): Promise<FeedTweet[]> {
    const userId = await this.userId(handle);
    const json = await this.gql(OP_USER_TWEETS, {
      userId,
      count: 40,
      includePromotedContent: false,
      withQuickPromoteEligibilityTweetFields: false,
      withVoice: false,
      withV2Timeline: true,
    });
    return parseTimelineTweets(json, handle);
  }

  private async refresh(now: number): Promise<FeedPayload> {
    const warnings: string[] = [];
    try {
      const perAccount = await mapLimit(this.accounts, 3, async (handle) => {
        try {
          return await this.userTweets(handle);
        } catch (error) {
          warnings.push(`@${handle}: ${error instanceof Error ? error.message : "fetch failed"}`);
          return [];
        }
      });

      const seen = new Set<string>();
      const tweets: FeedTweet[] = [];
      for (const list of perAccount) {
        for (const tweet of list) {
          if (seen.has(tweet.id)) continue;
          if (!this.filter.test(tweet.text)) continue;
          seen.add(tweet.id);
          tweets.push(tweet);
        }
      }

      if (tweets.length === 0) {
        throw new FeedError(
          warnings.length ? "feed_unavailable" : "feed_empty",
          warnings.length ? warnings.join("; ") : "no bitcoin posts were found",
        );
      }

      tweets.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      const picked = tweets.slice(0, this.limit);
      const payload: FeedPayload = {
        source: "x-guest-timeline",
        query: "$bitcoin",
        accounts: [...this.accounts],
        fetchedAt: new Date(now).toISOString(),
        count: picked.length,
        cached: false,
        ...(warnings.length ? { warnings } : {}),
        tweets: picked,
      };
      this.cache = { at: now, payload };
      return payload;
    } catch (error) {
      if (this.cache) {
        return {
          ...this.cache.payload,
          cached: true,
          stale: true,
          warnings: [
            ...(this.cache.payload.warnings ?? []),
            error instanceof Error ? error.message : "feed refresh failed",
          ],
        };
      }
      if (error instanceof FeedError) throw error;
      throw new FeedError("feed_unavailable", error instanceof Error ? error.message : "feed failed");
    }
  }
}
