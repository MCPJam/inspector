import { isDeepStrictEqual } from "node:util";
import { afterEach, expect, it, vi } from "vitest";
import { isAuthError } from "@mcpjam/sdk";
import { checkProperty } from "@mcpjam/testing/property";
import { HostedRelayFeed, type HostedFeedEntry } from "../hosted-relay-feed.js";
import { RelayInboxClient, relayInboxEndpoint } from "../hosted-relay.js";
import { randomInboxId } from "../inbox-id.js";
import { InboxHttpError } from "../inbox-client.js";

// Reconnect at once, but still stop when the feed is no longer wanted.
vi.mock("node:timers/promises", async (original) => {
  const actual = await original<typeof import("node:timers/promises")>();
  return {
    ...actual,
    setTimeout: (_ms: number, value: unknown, options: object) =>
      actual.setTimeout(0, value, options),
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const access = {
  inboxId: "i",
  token: "viewer-token",
  expiresAt: 0,
  feedUrl: "https://inbox.test/i/x/deliveries",
  streamUrl: "https://inbox.test/i/x/stream",
};

const entryOf = (seq: number, data?: unknown): HostedFeedEntry => ({
  seq,
  kind: "event",
  slotId: "s",
  logicalSubscriptionId: "sub",
  receivedAt: 1,
  data,
});
const frame = (entry: HostedFeedEntry) =>
  `id: ${entry.seq}\ndata: ${JSON.stringify(entry)}\n\n`;
const entry = (seq: number) => frame(entryOf(seq));

function stream(...chunks: (string | Uint8Array)[]): Response {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(
            typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk,
          );
        }
        controller.close();
      },
    }),
  );
}

it("reads the same entries wherever the stream is cut", async () => {
  const others = [
    ": keepalive\n\n",
    "retry: 5000\n\n",
    'event: dispatch\ndata: {"seq":99}\n\n',
  ];
  const report = await checkProperty(
    async (draw) => {
      let text = "";
      const sent = draw.list(4, (index) => {
        if (draw.choice(1)) text += draw.pick(others);
        const each = entryOf(index + 1, draw.pick(["a", "é", "日本", "🙂\n\ndata: {}"]));
        text += frame(each);
        return each;
      });
      const bytes = new TextEncoder().encode(text);
      const inCharacter = (at: number) => (bytes[at]! & 0xc0) === 0x80;
      const inFrameEnd = (at: number) => bytes[at] === 10 && bytes[at - 1] === 10;
      const tricky = [...bytes.keys()].filter((at) => inCharacter(at) || inFrameEnd(at));
      const cuts = draw.list(6, () => {
        const cut = tricky.length && draw.choice(1) ? draw.pick(tricky) : draw.choice(bytes.length);
        if (inCharacter(cut)) draw.saw("inside a character");
        if (inFrameEnd(cut)) draw.saw("inside a frame end");
        return cut;
      });
      const edges = [0, ...cuts.sort((a, b) => a - b), bytes.length];
      const chunks = edges.slice(1).map((end, at) => bytes.slice(edges[at], end));

      const seen: HostedFeedEntry[] = [];
      let resumedAfter: string | null = null;
      let calls = 0;
      vi.stubGlobal("fetch", async (url: URL) => {
        if (++calls === 1) return stream(...chunks);
        resumedAfter ??= url.searchParams.get("after");
        return stream();
      });
      const feed = new HostedRelayFeed({
        inbox: { feedAccess: async () => access, problem: undefined },
        onEntry: async (each) => void seen.push(each),
        onDown: () => {},
        onRecovered: () => {},
      });
      feed.follow(true);
      await vi.waitFor(() => expect(calls).toBeGreaterThan(1), { interval: 1 });
      feed.follow(false);
      if (!isDeepStrictEqual(seen, sent)) return "every entry arrives once, unchanged";
      if (resumedAfter !== String(sent.length)) return "it resumes after the last one";
    },
    { runs: 300, seed: 9872, maxMs: 2_000 },
  );
  expect(report.saw["inside a character"]).toBeGreaterThan(50);
  expect(report.saw["inside a frame end"]).toBeGreaterThan(50);
}, 30_000);

it("skips an unreadable entry, reconnects after a failure, and stops when told", async () => {
  const asked: string[] = [];
  const replies = [
    () => stream(entry(1), 'data: {"seq":"x"}\n\n', entry(2)),
    () => new Response(null, { status: 503 }),
    () => stream(entry(3)),
  ];
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    asked.push(url.searchParams.get("after")!);
    expect(init.headers).toMatchObject({ authorization: "Bearer viewer-token" });
    return (replies.shift() ?? (() => stream()))();
  });
  const seen: number[] = [];
  const onDown = vi.fn();
  const onRecovered = vi.fn();
  const feed = new HostedRelayFeed({
    inbox: { feedAccess: async () => access, problem: undefined },
    onEntry: async ({ seq }: HostedFeedEntry) => void seen.push(seq),
    onDown,
    onRecovered,
  });
  feed.follow(true);
  feed.follow(true);
  await vi.waitFor(() => expect(seen).toEqual([1, 2, 3]));
  feed.follow(false);
  expect(asked.slice(0, 3)).toEqual(["0", "2", "2"]);
  expect(onRecovered).toHaveBeenCalledTimes(1);
  // One dropped connection is not worth telling.
  expect(onDown).not.toHaveBeenCalled();
  const count = asked.length;
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(asked).toHaveLength(count);
});

it("never words a refusal like the MCP server's own sign-in failure", () => {
  vi.stubEnv("MCPJAM_HOSTED_API_URL", "https://hosted.test");
  const { url, refusal } = relayInboxEndpoint({
    scope: "feed",
    projectId: "p/1",
    sessionId: randomInboxId(),
    bearer: "opaque",
  });
  expect(url).toMatch(/^https:\/\/hosted\.test\/api\/web\/events-relay\/feed\/p%2F1\//);
  for (const status of [401, 403]) {
    expect(isAuthError(new InboxHttpError("reconcile", status, "x", refusal)).isAuth).toBe(false);
  }
  expect(isAuthError(new Error(`MCPJam webhook URL unavailable: ${refusal}.`)).isAuth).toBe(false);
});

it("tells its own failures apart from a refusal about one slot", async () => {
  vi.stubEnv("MCPJAM_HOSTED_API_URL", "https://hosted.test");
  let answer = () => new Response("{}");
  vi.stubGlobal("fetch", async () => answer());
  const relay = new RelayInboxClient({
    scope: "feed",
    projectId: "p1",
    sessionId: randomInboxId(),
    bearer: "opaque",
  });
  const problemAfter = async (
    next: () => Response,
    call: () => Promise<unknown>,
  ) => {
    answer = next;
    await call().catch(() => undefined);
    return relay.problem;
  };
  const status = (code: number) => () => new Response("{}", { status: code });
  const slot = () => relay.slotState("s");
  const access = () => relay.feedAccess();

  expect(await problemAfter(() => { throw new TypeError("fetch failed"); }, slot)).toBe("callback_mcpjam_unavailable");
  expect(await problemAfter(status(200), slot)).toBeUndefined();
  expect(await problemAfter(status(502), slot)).toBe("callback_mcpjam_unavailable");
  expect(await problemAfter(status(410), slot)).toBeUndefined();
  expect(await problemAfter(status(401), slot)).toBe("callback_mcpjam_sign_in");
  expect(await problemAfter(status(503), slot)).toBeUndefined();
  // An app without the relay, or a project that isn't theirs.
  expect(await problemAfter(status(404), access)).toBe("callback_mcpjam_unavailable");
});
