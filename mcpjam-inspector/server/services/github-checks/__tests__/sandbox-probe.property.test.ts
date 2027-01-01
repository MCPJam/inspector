import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { expect, test } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { waitForMcpInitialize } from "../sandbox";

// The health probe hand-copies what the MCP client accepts. A probe that is
// stricter fails a pull request whose server works; a looser one lets a broken
// server through, and the eval run then blames us. So the client itself is the
// reference: it gets the same reply, and both must reach the same answer.

type Reply = { status: number; type: string | null; body: string };
type Envelope = Record<string, unknown>;

const REFUSED: Reply = { status: 400, type: "application/json", body: "{}" };

/** Values JSON can carry where the protocol wants something else. */
const odd = (draw: Draw) =>
  draw.pick<unknown>([null, true, "x", 1, [], {}, { listChanged: "yes" }]);

/** `value`, or now and then something odd or nothing in its place. */
function mostly(draw: Draw, value: unknown): unknown {
  const change = draw.choice(29);
  return change === 1 ? undefined : change === 2 ? odd(draw) : value;
}

/** Mostly the plain choice, so that one reply seldom has two faults at once. */
function usually<T>(draw: Draw, plain: T, others: readonly T[]): T {
  return draw.choice(3) === 3 ? draw.pick(others) : plain;
}

function capabilities(draw: Draw): unknown {
  const value: Envelope = {};
  for (const name of draw.list(4, () =>
    draw.pick([
      "tools",
      "prompts",
      "resources",
      "logging",
      "completions",
      "experimental",
      "extensions",
      "tasks",
      "com.example/other",
    ]),
  )) {
    value[name] = draw.pick<unknown>([
      {},
      {},
      { "com.example/thing": {} },
      { "com.example/thing": {} },
      { listChanged: true },
      { subscribe: false },
      { subscribe: 1 },
      { list: true },
      { requests: { tools: { call: draw.pick<unknown>([{}, 1]) } } },
      odd(draw),
    ]);
  }
  return value;
}

function initializeResult(draw: Draw): Envelope {
  return {
    protocolVersion: mostly(
      draw,
      usually(draw, "2025-11-25", [
        "2025-06-18",
        "2025-03-26",
        "2024-11-05",
        "2024-10-07",
        "2026-07-28",
        "1999-01-01",
      ]),
    ),
    capabilities: mostly(draw, capabilities(draw)),
    serverInfo: mostly(draw, {
      name: mostly(draw, "fixture"),
      version: mostly(draw, "1.0.0"),
      title: mostly(draw, undefined),
    }),
    instructions: mostly(draw, "how to use me"),
    _meta: mostly(draw, undefined),
  };
}

function discoverResult(draw: Draw): Envelope {
  return {
    supportedVersions: mostly(
      draw,
      draw
        .list(3, () =>
          draw.pick<unknown>(["2026-07-28", "2026-07-28", "2025-11-25", 7]),
        )
        .concat(draw.pick([["2026-07-28"], ["2026-07-28"], []])),
    ),
    capabilities: mostly(draw, capabilities(draw)),
    instructions: mostly(draw, "how to use me"),
    ttlMs: draw.pick<unknown>([undefined, 5, "soon"]),
    _meta: mostly(draw, undefined),
  };
}

function envelope(draw: Draw, id: unknown, result: Envelope): Envelope {
  const message: Envelope = { jsonrpc: "2.0", id, result };
  switch (draw.choice(29)) {
    case 5:
      return { ...message, jsonrpc: "1.0" };
    case 1:
      return { ...message, id: 987 };
    case 2:
      return { ...message, error: { code: -32603, message: "broken" } };
    case 3:
      return { ...message, method: "initialize" };
    case 4:
      return { jsonrpc: "2.0", id, error: { code: -32603, message: "no" } };
    default:
      return message;
  }
}

/** Another message sharing a batch, or an event stream, with the answer. */
const sibling = (draw: Draw): unknown =>
  draw.pick<unknown>([
    { jsonrpc: "2.0", method: "notifications/progress" },
    { jsonrpc: "2.0", method: "notifications/progress", params: {} },
    { jsonrpc: "2.0", method: "notifications/progress", params: 1 },
    { jsonrpc: "2.0", method: "notifications/progress", id: null },
    { jsonrpc: "2.0", id: 55, result: {} },
    { jsonrpc: "2.0", id: 55, result: { _meta: 1 } },
    { jsonrpc: "2.0", id: 55, error: { code: 1, message: "m" } },
    { jsonrpc: "2.0", id: 55, error: { code: 1.5, message: "m" } },
    { jsonrpc: "2.0", id: 1.5, result: {} },
    { jsonrpc: "2.0" },
    {},
    7,
  ]);

function jsonBody(draw: Draw, answer: Envelope): string {
  const text = JSON.stringify(answer);
  return usually(draw, () => text, [
    () => `\n ${text} \n`,
    () => `[${text}]`,
    () => JSON.stringify([sibling(draw), answer]),
    () => `${text}${text}`,
    () => `data: ${text}\n\n`,
    () => "[]",
    () => "<html>ok</html>",
  ])();
}

function eventBody(draw: Draw, answer: Envelope): string {
  const text = JSON.stringify(answer);
  const line = usually(draw, "\n", ["\r\n", "\r"]);
  const lines = usually(draw, () => [`data: ${text}`], [
    () => [`data:${text}`],
    () => ["event: message", `data: ${text}`],
    () => ["event: message ", `data: ${text}`],
    () => ["event: ping", `data: ${text}`],
    () => ["event: ping", "event", `data: ${text}`],
    () => [": a comment", "id: 4", "retry: 10", `data: ${text}`],
    () =>
      JSON.stringify(answer, null, 1)
        .split("\n")
        .map((l) => `data: ${l}`),
    () => ["data: noise", "", `data: ${text}`],
    () => ["event: ping", "data: {}", "", `data: ${text}`],
    () => [text],
    () => [`data: [${text}]`],
  ])();
  const start = draw.choice(9) === 0 ? "\uFEFF" : "";
  const end = draw.choice(9) === 0 ? line : line + line;
  return start + lines.join(line) + end;
}

/** One reply, as a function of the id the asker used. */
function reply(draw: Draw, result: Envelope): (id: unknown) => Reply {
  const type = usually(
    draw,
    draw.pick(["application/json", "text/event-stream"]),
    [
      "application/json; charset=utf-8",
      "Application/JSON",
      "text/event-stream;charset=utf-8",
      "text/plain",
      null,
    ],
  );
  const status = usually(draw, 200, [201, 202, 404, 500]);
  const message = envelope(draw, "<id>", result);
  const body = type?.startsWith("text/event")
    ? eventBody(draw, message)
    : jsonBody(draw, message);
  return (id) => ({
    status,
    type,
    body: body
      .replace('"id":"<id>"', `"id":${JSON.stringify(id)}`)
      .replace('"id": "<id>"', `"id": ${JSON.stringify(id)}`),
  });
}

/** A server that answers one method with the drawn reply and refuses the rest. */
function serving(method: string, answer: (id: unknown) => Reply): typeof fetch {
  return async (_url, init) => {
    if (init?.method !== "POST") return new Response(null, { status: 405 });
    const asked = JSON.parse(String(init.body)) as {
      method: string;
      id?: unknown;
    };
    if (asked.id === undefined) return new Response(null, { status: 202 });
    const { status, type, body } =
      asked.method === method ? answer(asked.id) : REFUSED;
    return new Response(new TextEncoder().encode(body), {
      status,
      headers: type === null ? {} : { "content-type": type },
    });
  };
}

/** What the eval run's client makes of the server. */
async function clientConnects(fetch: typeof globalThis.fetch) {
  const client = new Client(
    { name: "test", version: "1.0.0" },
    { versionNegotiation: { mode: "auto" } },
  );
  const url = new URL("https://box/mcp");
  try {
    await client.connect(new StreamableHTTPClientTransport(url, { fetch }), {
      timeout: 250,
    });
    return true;
  } catch {
    return false;
  } finally {
    await client.close();
  }
}

/** What the check makes of it, given one try at each kind of handshake. */
function probeAccepts(fetchImpl: typeof fetch) {
  let clock = 0;
  return waitForMcpInitialize("https://box/mcp", {
    fetchImpl,
    timeoutMs: 1_500,
    intervalMs: 1_000,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  });
}

test.each([
  ["initialize", initializeResult],
  ["server/discover", discoverResult],
] as const)(
  "the check and the MCP client agree on every %s reply",
  async (method, result) => {
    const replies = { accepted: 0, refused: 0 };
    await checkProperty(
      async (draw) => {
        // Several at a time, because a reply the client ignores costs a timeout.
        const answers = Array.from({ length: 8 }, () =>
          reply(draw, result(draw)),
        );
        await Promise.all(
          answers.map(async (answer) => {
            const server = serving(method, answer);
            const accepted = await clientConnects(server);
            replies[accepted ? "accepted" : "refused"] += 1;
            expect(await probeAccepts(server), JSON.stringify(answer(1))).toBe(
              accepted,
            );
          }),
        );
      },
      { runs: 40, seed: 20261226 },
    );
    expect(replies.accepted).toBeGreaterThan(40);
    expect(replies.refused).toBeGreaterThan(40);
  },
  120_000,
);
