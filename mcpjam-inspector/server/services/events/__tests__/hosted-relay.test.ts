import { afterEach, expect, it, vi } from "vitest";
import { isAuthError } from "@mcpjam/sdk";
import { HostedRelayFeed, type HostedFeedEntry } from "../hosted-relay-feed.js";
import { RelayInboxClient, relayInboxEndpoint } from "../hosted-relay.js";
import { randomInboxId } from "../inbox-id.js";
import { InboxHttpError } from "../inbox-client.js";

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

const entry = (seq: number) =>
  `id: ${seq}\ndata: ${JSON.stringify({
    seq,
    kind: "event",
    slotId: "s",
    logicalSubscriptionId: "sub",
    receivedAt: 1,
  })}\n\n`;

function stream(...chunks: string[]): Response {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    }),
  );
}

it("reads entries cut anywhere, skips other frames, and resumes after the last", async () => {
  const asked: string[] = [];
  const replies = [
    // One entry split across chunks, a keepalive, a named event, a bad entry.
    () => {
      const [one, two] = [entry(1), entry(2)];
      return stream(
        `retry: 5000\n\n${one.slice(0, 20)}`,
        `${one.slice(20)}: keepalive\n\n`,
        `event: dispatch\ndata: {"seq":9}\n\ndata: {"seq":"x"}\n\n${two}`,
      );
    },
    () => new Response(null, { status: 503 }),
    () => stream(entry(3)),
  ];
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    asked.push(url.searchParams.get("after")!);
    expect(init.headers).toMatchObject({ authorization: "Bearer viewer-token" });
    return (replies.shift() ?? (() => stream()))();
  });
  const seen: number[] = [];
  const onRecovered = vi.fn();
  const feed = new HostedRelayFeed({
    inbox: { feedAccess: async () => access },
    onEntry: async ({ seq }: HostedFeedEntry) => void seen.push(seq),
    onRecovered,
  });
  feed.follow(true);
  feed.follow(true);
  await vi.waitFor(() => expect(seen).toEqual([1, 2, 3]), { timeout: 8_000 });
  feed.follow(false);
  expect(asked.slice(0, 3)).toEqual(["0", "2", "2"]);
  expect(onRecovered).toHaveBeenCalledTimes(1);
  const count = asked.length;
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  expect(asked).toHaveLength(count);
}, 15_000);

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
