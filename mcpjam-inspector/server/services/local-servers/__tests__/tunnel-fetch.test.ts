import { describe, expect, it, vi } from "vitest";
import {
  attachLocalTunnel,
  LOCAL_TUNNEL_KEY_HEADER,
  LocalTunnelError,
  localTunnelFailureIn,
  localTunnelFailureOf,
  localTunnelKeyTransport,
  withLocalTunnelKey,
} from "../tunnel-fetch";

const ENTRY = { key: "derived-key", targetKind: "url" as const, name: "echo" };
const URL_BASE = "https://slug.tunnels.example.com/api/mcp/adapter-http/srv";

function relayAnswer(status: number, body: object, marker = true) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      ...(marker ? { "x-mcpjam-relay": "1" } : {}),
    },
  });
}

describe("withLocalTunnelKey", () => {
  it("sends the key in a header and keeps it out of the address", async () => {
    const inner = vi.fn(async () => new Response("{}", { status: 200 }));
    const fetchFn = withLocalTunnelKey(inner, ENTRY, "header");
    await fetchFn(URL_BASE, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer s" },
      body: "{}",
    });
    const [target, init] = inner.mock.calls[0] as unknown as [string, RequestInit];
    expect(target).toBe(URL_BASE);
    const headers = new Headers(init.headers);
    expect(headers.get(LOCAL_TUNNEL_KEY_HEADER)).toBe("derived-key");
    // The server's own credential still reaches it.
    expect(headers.get("authorization")).toBe("Bearer s");
    expect(init.method).toBe("POST");
  });

  it("puts the key in the address only when query mode is asked for", async () => {
    const inner = vi.fn(async () => new Response("{}", { status: 200 }));
    const fetchFn = withLocalTunnelKey(inner, ENTRY, "query");
    await fetchFn(`${URL_BASE}?x=1`, { method: "GET" });
    const [target, init] = inner.mock.calls[0] as unknown as [URL, RequestInit];
    expect(target.searchParams.get("k")).toBe("derived-key");
    expect(target.searchParams.get("x")).toBe("1");
    expect(new Headers(init?.headers).has(LOCAL_TUNNEL_KEY_HEADER)).toBe(false);
    expect(localTunnelKeyTransport({})).toBe("header");
    expect(
      localTunnelKeyTransport({ MCPJAM_TUNNEL_SECRET_TRANSPORT: "query" }),
    ).toBe("query");
  });

  it("names a machine that dropped off, from the relay or from an older relay", async () => {
    for (const answer of [
      relayAnswer(503, { error: "tunnel_offline" }),
      relayAnswer(502, { error: "tunnel_disconnected" }),
      relayAnswer(503, { error: "tunnel_offline", message: "x" }, false),
    ]) {
      const fetchFn = withLocalTunnelKey(async () => answer, ENTRY, "header");
      const error = await fetchFn(URL_BASE).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(LocalTunnelError);
      expect((error as LocalTunnelError).failure).toBe("machine_disconnected");
      expect((error as Error).message).toContain('"echo" runs on your machine');
    }
  });

  it("names a busy tunnel, a refused key and a target with nothing listening", async () => {
    const cases: Array<[Response, string]> = [
      [relayAnswer(429, { error: "tunnel_busy" }), "tunnel_busy"],
      [relayAnswer(401, { error: "unauthorized" }), "key_refused"],
      [
        new Response(
          JSON.stringify({
            error: "local_target_unreachable",
            message: "http://127.0.0.1:9 refused the connection",
          }),
          {
            status: 502,
            headers: { "x-mcpjam-local-bridge": "1" },
          },
        ),
        "target_unreachable",
      ],
    ];
    for (const [answer, failure] of cases) {
      const fetchFn = withLocalTunnelKey(async () => answer, ENTRY, "header");
      const error = await fetchFn(URL_BASE).catch((caught: unknown) => caught);
      expect((error as LocalTunnelError).failure).toBe(failure);
    }
  });

  it("passes the server's own answers through untouched", async () => {
    for (const answer of [
      new Response("plain failure", { status: 503 }),
      new Response(JSON.stringify({ error: "server_side" }), { status: 500 }),
      // Only the relay's marker makes a 401 the relay's.
      new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
    ]) {
      const fetchFn = withLocalTunnelKey(async () => answer, ENTRY, "header");
      await expect(fetchFn(URL_BASE)).resolves.toBe(answer);
    }
  });

  it("finds a named failure through wrapping errors", () => {
    const named = new LocalTunnelError("tunnel_busy", "busy");
    const wrapped = new Error("connect failed", {
      cause: new Error("transport", { cause: named }),
    });
    expect(localTunnelFailureOf(wrapped)).toBe(named);
    expect(localTunnelFailureOf(new Error("other"))).toBeNull();
  });
});

describe("attachLocalTunnel", () => {
  it("keeps the last refusal on the config, through copies, until a request gets through", async () => {
    let answer = relayAnswer(503, { error: "tunnel_offline" });
    const inner = vi.fn(async () => answer);
    const config = attachLocalTunnel(
      { url: URL_BASE } as { url: string; baseFetch?: typeof fetch },
      ENTRY,
      (wrapRaw) => wrapRaw(inner),
    );
    await expect(config.baseFetch!(URL_BASE)).rejects.toBeInstanceOf(LocalTunnelError);
    // Configs are copied on their way to the manager.
    const copied = { ...config, preferSSE: false };
    expect(localTunnelFailureIn(copied)?.failure).toBe("machine_disconnected");

    answer = new Response("{}", { status: 200 });
    await config.baseFetch!(URL_BASE);
    expect(localTunnelFailureIn(copied)).toBeUndefined();
    expect(localTunnelFailureIn({ url: URL_BASE })).toBeUndefined();
  });
});
