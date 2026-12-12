/**
 * Live calls for anonymous callers (I9). A fixture real server records every
 * request's headers: a live call carries no credential of any kind, only a
 * listed tool the backend allowed reaches it, the per-mock limit holds, and
 * the call dials through the hosted egress guard.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ hosted: false }));
vi.mock("../../../config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../config.js")>();
  return {
    ...actual,
    get HOSTED_MODE() {
      return state.hosted;
    },
  };
});
vi.mock("../../../routes/web/auth.js", () => ({
  buildConvexAuthHeaders: () => ({}),
  createAuthorizedManager: vi.fn(async () => {
    throw new Error("an anonymous live call must never authorize as anyone");
  }),
}));

// The hosted egress guard, counted: every live call must dial through it.
vi.mock("../../../utils/hosted-mcp-base-fetch.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../utils/hosted-mcp-base-fetch.js")>();
  return { ...actual, hostedMcpBaseFetch: vi.fn(() => actual.hostedMcpBaseFetch()) };
});

import { serve } from "@hono/node-server";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { MockDefinition } from "@mcpjam/sdk/mocks";
import { buildTicketServer, newTicketStore, type TicketStore } from "../../../routes/mcp/__tests__/helpers/ticket-server.js";
import { createAuthorizedManager } from "../../../routes/web/auth.js";
import { hostedMcpBaseFetch } from "../../../utils/hosted-mcp-base-fetch.js";
import {
  ANONYMOUS_LIVE_CALL_LIMIT,
  readAnonymousLiveCalls,
  resetAnonymousLiveCallLimitForTests,
  withoutCredentials,
} from "../anonymous-forward.js";
import { anonymousDiscovery, resolveAnonymous } from "../auth-backend.js";
import { serveMock } from "../route.js";
import { resolvedMock } from "./helpers.js";

const definition: MockDefinition = {
  auth: {
    ask: "when-needed",
    scopes: [{ name: "tickets", description: "Read and work tickets" }],
    baseScopes: ["tickets"],
    tools: { echo: "public", lookup_ticket: "public" },
    anonymousLiveCalls: ["echo"],
  },
  tools: {
    echo: {
      answer: { from: "saved", cases: [{ when: { message: "saved" }, result: { content: [{ type: "text", text: "saved echo" }] } }] },
    },
  },
};
/** The real server's lists as anyone sees them, as the anonymous door returns them. */
const anonymousLists = {
  tools: [
    { name: "echo", inputSchema: { type: "object", properties: { message: { type: "string" } } } },
    { name: "lookup_ticket", inputSchema: { type: "object", properties: { id: { type: "string" } } } },
  ],
  prompts: [],
  resources: [],
  capturedAt: 1,
};
const descriptor = {
  mockId: "mock1",
  signIn: true as const,
  ask: "when-needed" as const,
  challenge: "http" as const,
  scopes: ["tickets"],
  baseScopes: ["tickets"],
  registration: { dynamic: true, clientIdMetadataDocuments: true },
  refreshTokens: true,
};

let store: TicketStore;
let seenHeaders: Array<Record<string, string>>;
let fixture: { url: string; close(): Promise<void> };
let liveCalls: Record<string, boolean>;

async function startFixture() {
  const handler = createMcpHandler(() => buildTicketServer(store), { legacy: "stateless" });
  const http = serve({
    fetch: (request) => {
      const seen: Record<string, string> = {};
      request.headers.forEach((value, name) => (seen[name] = value));
      seenHeaders.push(seen);
      return handler.fetch(request);
    },
    port: 0,
    hostname: "127.0.0.1",
  });
  await new Promise<void>((resolve) => http.once("listening", () => resolve()));
  const address = http.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    close: () => new Promise<void>((resolve) => http.close(() => resolve())),
  };
}

const anonymous: typeof resolveAnonymous = async () => {
  const body = { liveCalls, liveCallUrl: fixture.url };
  const answer = readAnonymousLiveCalls(body);
  return {
    descriptor,
    resolved: resolvedMock({ definition, baseServerId: "real1", discovery: anonymousDiscovery(anonymousLists) }),
    ...(answer && { liveCalls: answer }),
  };
};

async function callTool(name: string, args: Record<string, unknown>) {
  const response = await serveMock(
    new Request("https://app.test/api/web/mock-mcp/mock1", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25",
        // What a caller might send along; none of it may reach the real server.
        cookie: "session=caller-cookie",
        "x-mcpjam-project": "proj1",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
    "mock1",
    { kind: "anonymous", profile: { timeoutMs: 5_000 } },
    { anonymous },
  );
  const text = await response.text();
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(line ? line.slice(5) : text) as { result?: any; error?: any };
}

const namesOf = (headers: Headers) => {
  const names: string[] = [];
  headers.forEach((_value, name) => names.push(name));
  return names;
};
const textOf = (answer: { result?: any }) => answer.result?.content?.[0]?.text as string;
const MISS = "answers anonymous callers only from saved answers";

beforeEach(async () => {
  state.hosted = false;
  process.env.MCPJAM_INSPECTOR_PUBLIC_URL = "https://app.test";
  // Held by this process; an anonymous live call must never send it.
  process.env.INSPECTOR_SERVICE_TOKEN = "service-secret";
  store = newTicketStore();
  seenHeaders = [];
  liveCalls = { echo: true };
  fixture = await startFixture();
  resetAnonymousLiveCallLimitForTests();
});
afterEach(async () => {
  delete process.env.MCPJAM_INSPECTOR_PUBLIC_URL;
  delete process.env.INSPECTOR_SERVICE_TOKEN;
  await fixture.close();
});

describe("an anonymous live call", () => {
  it("reaches the real server carrying no credential of any kind", async () => {
    const answer = await callTool("echo", { message: "hi" });
    expect(textOf(answer)).toBe("echo: hi");
    expect(store.dispatches).toEqual([{ tool: "echo", arguments: { message: "hi" } }]);
    expect(seenHeaders.length).toBeGreaterThan(0);
    for (const headers of seenHeaders) {
      const names = Object.keys(headers);
      expect(names).not.toContain("authorization");
      expect(names).not.toContain("cookie");
      expect(names).not.toContain("x-inspector-service-token");
      expect(names.filter((name) => name.startsWith("x-mcpjam"))).toEqual([]);
      expect(JSON.stringify(headers)).not.toContain("service-secret");
    }
    expect(createAuthorizedManager).not.toHaveBeenCalled();
  });

  it("answers from a matching saved answer first, without the real server", async () => {
    expect(textOf(await callTool("echo", { message: "saved" }))).toBe("saved echo");
    expect(seenHeaders).toEqual([]);
  });

  it("never reaches the real server for a public tool not in the list", async () => {
    const answer = await callTool("lookup_ticket", { id: "123" });
    expect(answer.result.isError).toBe(true);
    expect(textOf(answer)).toContain(MISS);
    expect(seenHeaders).toEqual([]);
  });

  it("never reaches it when the backend refuses, as for a saved bearer token or the block policy", async () => {
    liveCalls = { echo: false };
    const answer = await callTool("echo", { message: "hi" });
    expect(textOf(answer)).toContain(MISS);
    expect(seenHeaders).toEqual([]);
  });

  it("is held to the per-mock limit", async () => {
    for (let i = 0; i < ANONYMOUS_LIVE_CALL_LIMIT; i++) await callTool("echo", { message: `${i}` });
    const limited = await callTool("echo", { message: "one more" });
    expect(limited.result.isError).toBe(true);
    expect(textOf(limited)).toMatch(/limit of live calls .* this minute/);
    expect(store.dispatches).toHaveLength(ANONYMOUS_LIVE_CALL_LIMIT);
  });

  it("dials through the hosted egress guard, which refuses a private address", async () => {
    state.hosted = true;
    vi.mocked(hostedMcpBaseFetch).mockClear();
    const answer = await callTool("echo", { message: "hi" });
    expect(hostedMcpBaseFetch).toHaveBeenCalled();
    expect(answer.result?.isError ?? answer.error).toBeTruthy();
    expect(JSON.stringify(answer)).toContain("could not reach the real server");
    expect(seenHeaders).toEqual([]);
  });
});

describe("the anonymous door's live-call answer", () => {
  it("is read only with an allowed tool and a plain http(s) address", () => {
    expect(readAnonymousLiveCalls({ liveCalls: { echo: true }, liveCallUrl: "https://real.test/mcp" })?.tools).toEqual(
      new Set(["echo"]),
    );
    expect(readAnonymousLiveCalls({ liveCalls: { echo: false }, liveCallUrl: "https://real.test/mcp" })).toBeUndefined();
    expect(readAnonymousLiveCalls({ liveCalls: { echo: true } })).toBeUndefined();
    for (const url of ["https://u:p@real.test/mcp", "https://real.test/mcp?key=1", "file:///etc/passwd"]) {
      expect(readAnonymousLiveCalls({ liveCalls: { echo: true }, liveCallUrl: url })).toBeUndefined();
    }
  });
});

describe("resolveAnonymous", () => {
  it("reads the live-call answer and serves the saved anonymous lists", async () => {
    process.env.CONVEX_HTTP_URL = "https://backend.test";
    const backend = vi.fn(async () =>
      Response.json({
        ...resolvedMock({ definition }),
        descriptor,
        anonymousLists,
        liveCalls: { echo: true, lookup_ticket: false },
        liveCallUrl: "https://real.test/mcp",
      }),
    );
    vi.stubGlobal("fetch", backend);
    try {
      const answer = await resolveAnonymous("mock1");
      expect(answer.liveCalls).toEqual({ url: "https://real.test/mcp", tools: new Set(["echo"]) });
      expect(answer.resolved?.discovery?.tools?.map((tool) => tool.name)).toEqual(["echo", "lookup_ticket"]);
      expect(answer.resolved?.discovery?.capabilities).toEqual({ tools: {} });
    } finally {
      vi.unstubAllGlobals();
      delete process.env.CONVEX_HTTP_URL;
    }
  });
});

describe("withoutCredentials", () => {
  it("strips every credential header a layer above added", async () => {
    const sent: Headers[] = [];
    const fetchFn = withoutCredentials((async (_input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(new Headers(init?.headers));
      return new Response("{}");
    }) as typeof fetch);
    await fetchFn("https://real.test/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer t",
        "Proxy-Authorization": "Basic x",
        Cookie: "a=b",
        "X-API-Key": "k",
        "X-MCPJam-Org": "o",
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(namesOf(sent[0])).toEqual(["content-type"]);
  });
});
