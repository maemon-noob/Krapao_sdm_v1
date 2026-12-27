import { describe, expect, it } from "vitest";
import { FeedError, parseTimelineTweets, TwitterFeed } from "../src/feed.js";
import { OP_USER_BY_SCREEN_NAME, OP_USER_TWEETS } from "../src/xfeatures.js";

function tweetResult(
  id: string,
  text: string,
  createdAt: string,
  handle = "Acct",
  name = "Acct Name",
) {
  return {
    __typename: "Tweet",
    rest_id: id,
    core: { user_results: { result: { core: { screen_name: handle, name } } } },
    legacy: {
      id_str: id,
      full_text: text,
      created_at: createdAt,
      favorite_count: 5,
      retweet_count: 2,
      reply_count: 1,
      quote_count: 0,
    },
    views: { count: "1234" },
  };
}

function timeline(entries: unknown[]) {
  return {
    data: {
      user: {
        result: {
          timeline: {
            timeline: {
              instructions: [{ type: "TimelineAddEntries", entries }],
            },
          },
        },
      },
    },
  };
}

function tweetEntry(result: unknown) {
  return {
    entryId: `tweet-${(result as { rest_id: string }).rest_id}`,
    content: {
      __typename: "TimelineTimelineItem",
      itemContent: { tweet_results: { result } },
    },
  };
}

function moduleEntry(results: unknown[]) {
  return {
    entryId: "profile-conversation-1",
    content: {
      __typename: "TimelineTimelineModule",
      items: results.map((result) => ({
        item: { itemContent: { tweet_results: { result } } },
      })),
    },
  };
}

const T1 = tweetResult("1", "Bitcoin breaks $100k", "Sun Dec 27 10:00:00 +0000 2026");
const T2 = tweetResult("2", "RT @someone: bitcoin retweet", "Sun Dec 27 11:00:00 +0000 2026");
const T3 = tweetResult("3", "Ethereum fees drop", "Sun Dec 27 09:00:00 +0000 2026");
const T4 = tweetResult("4", "BTC miners expand capacity", "Sun Dec 27 12:00:00 +0000 2026");
const T5 = tweetResult("5", "$BITCOIN ETF inflows", "Sun Dec 27 08:00:00 +0000 2026");

const sampleTimeline = timeline([
  tweetEntry(T1),
  tweetEntry(T2),
  tweetEntry(T3),
  moduleEntry([T1, T4]),
  tweetEntry(T5),
]);

describe("parseTimelineTweets", () => {
  it("extracts own tweets, skips retweets, dedupes and keeps metrics", () => {
    const tweets = parseTimelineTweets(sampleTimeline, "Acct");
    expect(tweets.map((t) => t.id).sort()).toEqual(["1", "3", "4", "5"]);
    const one = tweets.find((t) => t.id === "1")!;
    expect(one.author).toEqual({ handle: "Acct", name: "Acct Name" });
    expect(one.metrics).toEqual({ likes: 5, replies: 1, retweets: 2, quotes: 0, views: 1234 });
    expect(one.createdAt).toBe("2026-12-27T10:00:00.000Z");
    expect(one.url).toBe("https://x.com/Acct/status/1");
  });

  it("ignores malformed timelines", () => {
    expect(parseTimelineTweets({ data: {} }, "Acct")).toEqual([]);
    expect(parseTimelineTweets(null, "Acct")).toEqual([]);
  });
});

function stubFetch(options: { failHandles?: string[] } = {}) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("guest/activate.json")) {
      return new Response(JSON.stringify({ guest_token: "gt-1" }), { status: 200 });
    }
    if (url.includes(OP_USER_BY_SCREEN_NAME)) {
      const variables = JSON.parse(new URL(url).searchParams.get("variables")!) as { screen_name: string };
      if (options.failHandles?.includes(variables.screen_name)) {
        return new Response("{}", { status: 500 });
      }
      return new Response(
        JSON.stringify({ data: { user: { result: { rest_id: `uid-${variables.screen_name}` } } } }),
        { status: 200 },
      );
    }
    if (url.includes(OP_USER_TWEETS)) {
      return new Response(JSON.stringify(sampleTimeline), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

describe("TwitterFeed", () => {
  it("filters to bitcoin posts, sorts newest first and caches per TTL", async () => {
    const { fetchImpl, calls } = stubFetch();
    let now = 1_000_000;
    const feed = new TwitterFeed({
      accounts: ["Acct"],
      limit: 2,
      ttlMs: 120_000,
      fetchImpl,
      now: () => now,
    });
    const first = await feed.get();
    expect(first.cached).toBe(false);
    expect(first.count).toBe(2);
    expect(first.tweets.map((t) => t.id)).toEqual(["4", "1"]);
    expect(first.tweets[0]!.text).toContain("BTC");
    const timelineCalls = calls.filter((c) => c.includes(OP_USER_TWEETS)).length;
    expect(timelineCalls).toBe(1);

    now += 60_000;
    const cached = await feed.get();
    expect(cached.cached).toBe(true);
    expect(cached.tweets.map((t) => t.id)).toEqual(["4", "1"]);
    expect(calls.filter((c) => c.includes(OP_USER_TWEETS)).length).toBe(1);

    now += 120_000;
    const refreshed = await feed.get();
    expect(refreshed.cached).toBe(false);
    expect(calls.filter((c) => c.includes(OP_USER_TWEETS)).length).toBe(2);
  });

  it("keeps going when one account fails and reports a warning", async () => {
    const { fetchImpl } = stubFetch({ failHandles: ["Broken"] });
    const feed = new TwitterFeed({
      accounts: ["Acct", "Broken"],
      limit: 5,
      fetchImpl,
      now: () => 1_000_000,
    });
    const payload = await feed.get();
    expect(payload.count).toBe(3);
    expect(payload.warnings?.some((w) => w.includes("@Broken"))).toBe(true);
  });

  it("serves stale cached data if a later refresh fails", async () => {
    const stub = stubFetch();
    let now = 1_000_000;
    const feed = new TwitterFeed({
      accounts: ["Acct"],
      limit: 5,
      ttlMs: 1000,
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).includes(OP_USER_TWEETS) && now > 1_000_500) {
          throw new TypeError("network down");
        }
        return stub.fetchImpl(input, init);
      }) as typeof fetch,
      now: () => now,
    });
    const first = await feed.get();
    expect(first.cached).toBe(false);
    now += 5000;
    const stale = await feed.get();
    expect(stale.cached).toBe(true);
    expect(stale.stale).toBe(true);
    expect(stale.count).toBe(first.count);
    expect(stale.warnings?.some((w) => w.includes("network down"))).toBe(true);
  });

  it("throws feed_unavailable when no account resolves and nothing is cached", async () => {
    const { fetchImpl } = stubFetch({ failHandles: ["A", "B"] });
    const feed = new TwitterFeed({
      accounts: ["A", "B"],
      fetchImpl,
      now: () => 1_000_000,
    });
    await expect(feed.get()).rejects.toBeInstanceOf(FeedError);
    await expect(feed.get()).rejects.toMatchObject({ code: "feed_unavailable" });
  });
});
