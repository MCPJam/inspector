import { createPublicKey, verify } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { Agent, request as httpRequest } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  isAllowedPath,
  isLoopbackHost,
  proofOfPossessionPath,
  startLocalModelGateway,
  type LocalModelGateway,
} from "../model-gateway.js";
import {
  loadLocalInstanceKey,
  resetInstanceKeyCacheForTests,
} from "../instance-key.js";

// A lease whose payload carries a jti. Not signed by anything — the gateway
// only reads the claim to bind its proof of possession to, and the backend is
// what verifies the token.
function fakeLease(jti: string): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256" })}.${encode({ jti })}.sig`;
}

let home: string;
let realHome: string | undefined;
const open: LocalModelGateway[] = [];

beforeAll(async () => {
  // The gateway signs with the machine's instance key, which is minted under
  // the harness-local state root on first use.
  home = await realpath(await mkdtemp(join(tmpdir(), "mcpjam-gateway-")));
  realHome = process.env.HOME;
  process.env.HOME = home;
  resetInstanceKeyCacheForTests();
});

afterEach(async () => {
  await Promise.all(open.splice(0).map((gateway) => gateway.close()));
});

afterAll(async () => {
  if (realHome === undefined) delete process.env.HOME;
  else process.env.HOME = realHome;
  resetInstanceKeyCacheForTests();
  await rm(home, { recursive: true, force: true });
});

async function gateway(
  overrides: Partial<Parameters<typeof startLocalModelGateway>[0]> = {},
): Promise<LocalModelGateway> {
  const started = await startLocalModelGateway({
    lease: fakeLease("jti_test"),
    upstreamBaseUrl: "https://api.example.test/web/harness/model-proxy/anthropic",
    fetchImpl: async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    ...overrides,
  });
  open.push(started);
  return started;
}

describe("a caller's upstream (a headless run)", () => {
  it("forwards on the caller's fetch, with the provider path and no lease or proof", async () => {
    const sent: Array<{ path: string; headers: Record<string, string>; body: string }> = [];
    const g = await gateway({
      lease: "",
      upstreamBaseUrl: "",
      upstreamFetch: async (path, init) => {
        expect(init.redirect).toBe("error");
        sent.push({
          path,
          headers: init.headers as Record<string, string>,
          body: Buffer.from(init.body as Uint8Array).toString("utf8"),
        });
        return new Response(JSON.stringify({ ok: true }), {
          headers: { "content-type": "application/json" },
        });
      },
    });
    const post = (path: string) =>
      fetch(g.baseUrl + path, {
        method: "POST",
        headers: { "x-api-key": g.sessionCapability, "anthropic-version": "2023-06-01" },
        body: '{"model":"claude-haiku-4-5"}',
      });
    expect(await (await post("/v1/messages?beta=true")).json()).toEqual({ ok: true });
    // An OpenAI child posts under its `/v1` base without the prefix.
    await (await post("/responses")).text();
    expect(sent.map((entry) => entry.path)).toEqual(["/v1/messages?beta=true", "/v1/responses"]);
    expect(sent[0]!.body).toBe('{"model":"claude-haiku-4-5"}');
    expect(sent[0]!.headers["anthropic-version"]).toBe("2023-06-01");
    for (const { headers } of sent) {
      expect(Object.keys(headers)).not.toEqual(
        expect.arrayContaining(["authorization"]),
      );
      expect(headers["x-mcpjam-harness-lease"]).toBeUndefined();
      expect(headers["x-mcpjam-pop"]).toBeUndefined();
    }
    // The capability still guards the door.
    const refused = await fetch(g.baseUrl + "/v1/messages", { method: "POST", body: "{}" });
    expect(refused.status).toBe(401);
    expect(sent).toHaveLength(2);
  });
});

describe("the gateway's front door", () => {
  it("observes only dispatched messages and excludes requests crossing a rebind", async () => {
    const peer = Promise.withResolvers<number | null>();
    const started = Promise.withResolvers<void>();
    const g = await gateway({
      resolvePeerPid: async () => { started.resolve(); return peer.promise; },
      isSupervisedPid: () => true,
    });
    const observe = vi.fn();
    g.observeClaude?.(observe);
    const send = async (suffix = "") => (await fetch(g.baseUrl + "/v1/messages" + suffix, {
      method: "POST",
      headers: { "x-api-key": g.sessionCapability },
      body: '{"tools":[]}',
    })).text();
    const crossing = send();
    await started.promise;
    g.hold();
    g.rebind(fakeLease("next"));
    g.observeClaude?.(observe);
    peer.resolve(1);
    await crossing;
    await send("/count_tokens");
    expect(observe).not.toHaveBeenCalled();
    await send();
    expect(observe).toHaveBeenCalledWith(Buffer.from('{"tools":[]}'), "anthropic");
    g.hold();
    g.rebind(fakeLease("last"));
    await send();
    expect(observe).toHaveBeenCalledTimes(1);
  });

  it("observes an OpenAI generation with its wire, and no other OpenAI request", async () => {
    const g = await gateway({
      upstreamBaseUrl: "https://api.example.test/web/harness/model-proxy/openai/v1",
    });
    const observe = vi.fn();
    g.observeClaude?.(observe);
    const headers = { authorization: `Bearer ${g.sessionCapability}` };
    await (await fetch(`${g.baseUrl}/models`, { headers })).text();
    expect(observe).not.toHaveBeenCalled();
    const body = '{"tools":[{"type":"function","name":"exec_command"}]}';
    await (await fetch(`${g.baseUrl}/responses`, { method: "POST", headers, body })).text();
    expect(observe).toHaveBeenCalledExactlyOnceWith(Buffer.from(body), "openai");
  });

  it("preserves the upstream response if the observer fails", async () => {
    const g = await gateway();
    g.observeClaude?.(() => {
      throw new Error("fixture");
    });
    const response = await fetch(g.baseUrl + "/v1/messages", {
      method: "POST",
      headers: { "x-api-key": g.sessionCapability },
      body: '{"tools":[]}',
    });
    expect(await response.json()).toEqual({ ok: true });
  });

  it("keeps only first-generation counts, skipping count_tokens", async () => {
    const g = await gateway({
      fetchImpl: async (url) =>
        new Response(String(url).endsWith("count_tokens") ? "{}" :
          'data: {"message":{"usage":{"input_tokens":8,"cache_read_input_tokens":5000,' +
          '"cache_creation_input_tokens":3000,"output_tokens":1}}}\n\n' +
          'data: {"usage":{"output_tokens":155}}\n\n', {
          headers: { "content-type": "text/event-stream" },
        }),
    });
    const post = async (path: string, body: unknown) =>
      (await fetch(g.baseUrl + path, {
        method: "POST",
        headers: { "x-api-key": g.sessionCapability },
        body: JSON.stringify(body),
      })).text();
    await post("/v1/messages/count_tokens", {});
    expect(g.firstGeneration?.()).toBeUndefined();
    await post("/v1/messages", {
      tools: [
        { name: "fixture", input_schema: { type: "object" } },
        { name: "secret_fixture", input_schema: { type: "object" }, defer_loading: true },
        { type: "tool_search_tool_regex_20251119" },
      ],
      messages: [{ content: [{ type: "tool_result", content: [
        { type: "tool_reference", tool_name: "secret_fixture" },
      ] }] }],
    });
    await post("/v1/messages", {});
    expect(g.firstGeneration?.()).toEqual({
      inlineSchemas: 1, deferredDefinitions: 1, references: 1,
      inputTokens: 8008, outputTokens: 155, cacheReadTokens: 5000, cacheWriteTokens: 3000,
    });
  });

  it("binds loopback on a port nobody predicted", async () => {
    const g = await gateway();
    expect(g.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(g.port).toBeGreaterThan(0);
  });

  it("hands the child a capability, never the lease", async () => {
    // The credential reaches the CLI as an environment variable and is
    // persisted in the bridge's start config. Whatever it is, it is written
    // down — so it is a per-session capability that means nothing off this
    // listener, not the lease.
    const lease = fakeLease("jti_secret");
    const g = await gateway({ lease });
    expect(g.sessionCapability).not.toContain(lease);
    expect(g.sessionCapability.length).toBeGreaterThan(30);
  });

  it("forwards an allowed request with the lease and a proof of possession", async () => {
    let seen: { url: string; headers: Headers } | null = null;
    const g = await gateway({
      lease: fakeLease("jti_forward"),
      fetchImpl: async (input, init) => {
        seen = {
          url: String(input),
          headers: new Headers(init?.headers as HeadersInit),
        };
        return new Response("{}", { status: 200 });
      },
    });
    const response = await fetch(`${g.baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "x-api-key": g.sessionCapability,
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: "claude", messages: [] }),
    });
    expect(response.status).toBe(200);
    expect(seen).not.toBeNull();
    const captured = seen as unknown as { url: string; headers: Headers };
    expect(captured.url).toBe(
      "https://api.example.test/web/harness/model-proxy/anthropic/v1/messages",
    );
    expect(captured.headers.get("authorization")).toBe(
      `Bearer ${fakeLease("jti_forward")}`,
    );
    // `<ts>.<nonce>.<sig>` — the shape the backend parses.
    expect(captured.headers.get("x-mcpjam-pop")).toMatch(
      /^\d+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/,
    );
  });

  // The broker verifies the signature over the path AFTER
  // `/web/harness/model-proxy/<protocol>` (its `parseProxyPath` subPath).
  // Signing the full upstream path refused every real request with "Invalid
  // proof of possession"; the conformance upstreams have no prefix, so they
  // never saw it.
  it.each([
    ["anthropic", "/v1/messages", "/v1/messages"],
    ["openai/v1", "/responses", "/v1/responses"],
  ])(
    "signs the subpath the broker verifies, for the %s base",
    async (base, requestPath, verifiedPath) => {
      let proof = "";
      const g = await gateway({
        upstreamBaseUrl: `https://api.example.test/web/harness/model-proxy/${base}`,
        fetchImpl: async (_input, init) => {
          proof =
            new Headers(init?.headers as HeadersInit).get("x-mcpjam-pop") ?? "";
          return new Response("{}", { status: 200 });
        },
      });
      await fetch(`${g.baseUrl}${requestPath}`, {
        method: "POST",
        headers: { authorization: `Bearer ${g.sessionCapability}` },
        body: "{}",
      });
      const [timestamp, nonce, signature] = proof.split(".");
      const key = await loadLocalInstanceKey();
      // The backend's `popSigningString`, field for field.
      const signingString = [
        "mcpjam-pop-v1",
        "POST",
        verifiedPath,
        timestamp,
        nonce,
        "jti_test",
      ].join("\n");
      expect(
        verify(
          null,
          Buffer.from(signingString),
          createPublicKey(key.privateKeyPem),
          Buffer.from(signature!, "base64url"),
        ),
      ).toBe(true);
    },
  );

  it("derives the signed path exactly as the broker parses it", () => {
    expect(
      proofOfPossessionPath("/web/harness/model-proxy/anthropic/v1/messages"),
    ).toBe("/v1/messages");
    expect(
      proofOfPossessionPath("/web/harness/model-proxy/openai/v1/responses"),
    ).toBe("/v1/responses");
    expect(proofOfPossessionPath("/web/harness/model-proxy/anthropic")).toBe(
      "/",
    );
    // No broker prefix: a direct upstream verifies the path it received.
    expect(proofOfPossessionPath("/v1/messages")).toBe("/v1/messages");
  });

  it("signs each request with a fresh nonce, so one signature is not reusable", async () => {
    const proofs: string[] = [];
    const g = await gateway({
      fetchImpl: async (_input, init) => {
        proofs.push(
          new Headers(init?.headers as HeadersInit).get("x-mcpjam-pop") ?? "",
        );
        return new Response("{}", { status: 200 });
      },
    });
    for (let i = 0; i < 3; i += 1) {
      await fetch(`${g.baseUrl}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": g.sessionCapability },
        body: "{}",
      });
    }
    expect(new Set(proofs).size).toBe(3);
  });
});

describe("what the gateway refuses", () => {
  it("refuses a request with no capability", async () => {
    const g = await gateway();
    const response = await fetch(`${g.baseUrl}/v1/messages`, {
      method: "POST",
      body: "{}",
    });
    expect(response.status).toBe(401);
  });

  it("refuses a wrong capability", async () => {
    const g = await gateway();
    const response = await fetch(`${g.baseUrl}/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": "not-the-capability" },
      body: "{}",
    });
    expect(response.status).toBe(401);
  });

  it("refuses any Origin at all", async () => {
    // Nothing in a browser should be talking to this, so the presence of the
    // header is the signal — there is no origin that would be allowed.
    const g = await gateway();
    const response = await fetch(`${g.baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "x-api-key": g.sessionCapability,
        origin: "https://app.mcpjam.com",
      },
      body: "{}",
    });
    expect(response.status).toBe(403);
  });

  it("refuses a Host that is not loopback, which is what a DNS rebind carries", async () => {
    // Raw HTTP: `fetch` treats Host as a forbidden header and silently drops an
    // override, so it cannot express the request this rule exists to refuse.
    const g = await gateway();
    const { status } = await rawRequest(g.port, {
      method: "POST",
      path: "/v1/messages",
      headers: {
        host: "rebound.attacker.example",
        "x-api-key": g.sessionCapability,
      },
      body: "{}",
    });
    expect(status).toBe(403);
  });

  it("refuses a path outside the allowlist even with a valid capability", async () => {
    // It is an adapter for one upstream, not a proxy.
    const g = await gateway();
    for (const path of ["/v1/models", "/", "/v1/complete", "/../admin"]) {
      const response = await fetch(`${g.baseUrl}${path}`, {
        method: "POST",
        headers: { "x-api-key": g.sessionCapability },
        body: "{}",
      });
      expect(response.status).toBe(404);
    }
  });

  it("cannot be walked out of its upstream prefix with dot segments", async () => {
    // `isAllowedPath` is a prefix test, and `new URL()` normalizes. Between the
    // two, `/v1/messages/../../…` passes the allowlist as a string and then
    // resolves to somewhere else entirely on the upstream origin — with the
    // real lease attached and a proof of possession signed over the path it
    // walked to. `fetch` normalizes client-side, so this speaks HTTP directly.
    let forwardedTo: string | null = null;
    const g = await gateway({
      fetchImpl: async (input) => {
        forwardedTo = String(input);
        return new Response("{}", { status: 200 });
      },
    });
    for (const path of [
      "/v1/messages/../../../../v1/admin",
      "/v1/messages/..%2f..%2fadmin",
      "/v1/messages/./../../keys",
      "/v1/messages/count_tokens/../../../../org",
    ]) {
      const { status } = await rawRequest(g.port, {
        method: "POST",
        path,
        headers: { "x-api-key": g.sessionCapability },
        body: "{}",
      });
      expect({ path, status }).toEqual({ path, status: 404 });
    }
    expect(forwardedTo).toBeNull();
  });

  it("keeps forwarding the ordinary paths the CLI actually sends", async () => {
    // The other half of the rule above: refusing dot segments must not refuse
    // the request shapes that exist. `/v1/messages?beta=…` and the
    // count_tokens sibling are what the adapter emits.
    const forwarded: string[] = [];
    const g = await gateway({
      fetchImpl: async (input) => {
        forwarded.push(String(input));
        return new Response("{}", { status: 200 });
      },
    });
    for (const path of [
      "/v1/messages",
      "/v1/messages?beta=true",
      "/v1/messages/count_tokens",
    ]) {
      const { status } = await rawRequest(g.port, {
        method: "POST",
        path,
        headers: { "x-api-key": g.sessionCapability },
        body: "{}",
      });
      expect({ path, status }).toEqual({ path, status: 200 });
    }
    expect(forwarded).toEqual([
      "https://api.example.test/web/harness/model-proxy/anthropic/v1/messages",
      "https://api.example.test/web/harness/model-proxy/anthropic/v1/messages?beta=true",
      "https://api.example.test/web/harness/model-proxy/anthropic/v1/messages/count_tokens",
    ]);
  });

  it("never follows a redirect, because two of the three lease headers survive one", async () => {
    // The fetch spec strips `Authorization` on a cross-origin redirect. It does
    // not strip `x-mcpjam-harness-lease`, which carries the same secret, nor
    // the proof of possession. So the redirect is refused rather than followed.
    let redirectMode: RequestRedirect | undefined;
    const g = await gateway({
      fetchImpl: async (_input, init) => {
        redirectMode = init?.redirect;
        return new Response("{}", { status: 200 });
      },
    });
    await fetch(`${g.baseUrl}/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": g.sessionCapability },
      body: "{}",
    });
    expect(redirectMode).toBe("error");
  });

  it("refuses an upstream that is neither https nor loopback", async () => {
    // The lease travels as a bearer token on every forwarded request. A
    // plaintext upstream that is not on this machine puts it on the wire.
    await expect(
      startLocalModelGateway({
        lease: fakeLease("jti_plain"),
        upstreamBaseUrl: "http://api.example.test/proxy",
      }),
    ).rejects.toThrow(/https/i);
    // Loopback stays allowed: the conformance harness's mock upstream is
    // plain http on 127.0.0.1, and nothing leaves the machine.
    const local = await gateway({
      upstreamBaseUrl: "http://127.0.0.1:9/proxy",
    });
    expect(local.port).toBeGreaterThan(0);
  });

  it("refuses everything once revoked", async () => {
    const g = await gateway();
    g.revoke();
    const response = await fetch(`${g.baseUrl}/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": g.sessionCapability },
      body: "{}",
    });
    expect(response.status).toBe(401);
  });

  it("refuses a caller outside the supervised tree", async () => {
    // The capability reaches the child in its environment and is written to the
    // bridge's start config, so "knows the capability" is weaker than we would
    // like. This narrows it to processes we started.
    const g = await gateway({
      isSupervisedPid: (pid) => pid === 999_999,
      resolvePeerPid: async () => 12_345,
    });
    const response = await fetch(`${g.baseUrl}/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": g.sessionCapability },
      body: "{}",
    });
    expect(response.status).toBe(403);
  });

  it("does not refuse when the platform cannot name the peer", async () => {
    // A narrowing check on top of the capability, not a replacement for it:
    // a platform that cannot answer must not cost the user the feature.
    const g = await gateway({
      isSupervisedPid: () => false,
      resolvePeerPid: async () => null,
    });
    const response = await fetch(`${g.baseUrl}/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": g.sessionCapability },
      body: "{}",
    });
    expect(response.status).toBe(200);
  });

  it("looks up who is calling once per connection, and asks if it belongs on every request", async () => {
    const resolvePeerPid = vi.fn(async () => 4_242);
    const isSupervisedPid = vi.fn(() => true);
    const g = await gateway({ resolvePeerPid, isSupervisedPid });
    const kept = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const first = await postOn(kept, g);
      const second = await postOn(kept, g);
      expect([first.status, second.status]).toEqual([200, 200]);
      expect(second.localPort).toBe(first.localPort);
      expect(resolvePeerPid).toHaveBeenCalledOnce();
      expect(isSupervisedPid.mock.calls).toEqual([[4_242], [4_242]]);
    } finally {
      kept.destroy();
    }
    // A new connection is a new caller, and is asked again.
    const fresh = new Agent({ keepAlive: false });
    try {
      expect((await postOn(fresh, g)).status).toBe(200);
    } finally {
      fresh.destroy();
    }
    expect(resolvePeerPid).toHaveBeenCalledTimes(2);
  });

  it("refuses every request on a connection from outside the process tree", async () => {
    const resolvePeerPid = vi.fn(async () => 12_345);
    const g = await gateway({
      resolvePeerPid,
      isSupervisedPid: (pid) => pid === 999_999,
    });
    const kept = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const first = await postOn(kept, g);
      const second = await postOn(kept, g);
      expect([first.status, second.status]).toEqual([403, 403]);
      expect(second.localPort).toBe(first.localPort);
      expect(resolvePeerPid).toHaveBeenCalledOnce();
    } finally {
      kept.destroy();
    }
  });

  it("refuses a kept-alive connection once the session's processes have gone", async () => {
    // A descendant left behind after every root exited still holds the
    // socket it opened while it belonged; from then on it is refused.
    let rootsAlive = true;
    const g = await gateway({
      resolvePeerPid: async () => 4_242,
      isSupervisedPid: () => rootsAlive,
    });
    const kept = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const first = await postOn(kept, g);
      rootsAlive = false;
      const second = await postOn(kept, g);
      expect(second.localPort).toBe(first.localPort);
      expect([first.status, second.status]).toEqual([200, 403]);
    } finally {
      kept.destroy();
    }
  });

  it("does not lock a connection out for one failed membership check", async () => {
    // `ownsPid` answers no when it cannot read a process group; it is asked
    // again on the next request rather than remembered.
    const isSupervisedPid = vi
      .fn<(pid: number) => boolean>()
      .mockReturnValueOnce(false)
      .mockReturnValue(true);
    const resolvePeerPid = vi.fn(async () => 4_242);
    const g = await gateway({ resolvePeerPid, isSupervisedPid });
    const kept = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const first = await postOn(kept, g);
      const second = await postOn(kept, g);
      expect(second.localPort).toBe(first.localPort);
      expect([first.status, second.status]).toEqual([403, 200]);
      expect(resolvePeerPid).toHaveBeenCalledOnce();
    } finally {
      kept.destroy();
    }
  });

  it("asks again on the same connection when the platform could not answer", async () => {
    // No opinion is not an answer worth keeping: the next request on the
    // connection is checked as if nothing had been asked.
    const resolvePeerPid = vi
      .fn<() => Promise<number | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValue(12_345);
    const g = await gateway({
      resolvePeerPid,
      isSupervisedPid: () => false,
    });
    const kept = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const first = await postOn(kept, g);
      const second = await postOn(kept, g);
      expect(second.localPort).toBe(first.localPort);
      expect([first.status, second.status]).toEqual([200, 403]);
      expect(resolvePeerPid).toHaveBeenCalledTimes(2);
    } finally {
      kept.destroy();
    }
  });

  it("refuses a body past the ceiling on its declared length alone", async () => {
    // Refused before a byte of it is read. Raw HTTP again: undici validates
    // content-length against the body it is given, so it cannot send the
    // oversized declaration this rule short-circuits on.
    const g = await gateway();
    const { status } = await rawRequest(g.port, {
      method: "POST",
      path: "/v1/messages",
      headers: {
        "x-api-key": g.sessionCapability,
        "content-length": String(64 * 1024 * 1024),
      },
      body: "{}",
      halfClose: true,
    });
    expect(status).toBe(413);
  });

  it("answers the CLI's reachability probe without a capability", async () => {
    // The CLI probes this before its first request. A 401 there is noise, and
    // may feed its own "is the API reachable" heuristics.
    const g = await gateway();
    const response = await fetch(`${g.baseUrl}/api/hello`, { method: "HEAD" });
    expect(response.status).toBe(200);
  });

  it("reports an upstream failure as 502 without leaking its detail", async () => {
    const g = await gateway({
      fetchImpl: async () => {
        throw new Error("upstream said something with a secret in it");
      },
    });
    const response = await fetch(`${g.baseUrl}/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": g.sessionCapability },
      body: "{}",
    });
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("secret");
  });
});

describe("what the gateway does while a generation is streaming", () => {
  /** A response body that emits on demand and reports being cancelled. */
  function countedStream(chunk: Buffer, chunks: number, perChunkMs = 0) {
    const state = { pulled: 0, cancelled: false };
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (state.pulled >= chunks) {
          controller.close();
          return;
        }
        state.pulled += 1;
        // A generation arrives over time. `perChunkMs` is what makes that true
        // here, so a test about an ABANDONED stream cannot accidentally race a
        // stream that already finished.
        if (perChunkMs > 0) {
          await new Promise((r) => setTimeout(r, perChunkMs));
        }
        controller.enqueue(new Uint8Array(chunk));
      },
      cancel() {
        state.cancelled = true;
      },
    });
    return { state, body };
  }

  /** Sends a request and deliberately never reads the response. */
  function requestWithoutReading(
    port: number,
    capability: string,
  ): Promise<import("node:net").Socket> {
    return new Promise((resolvePromise) => {
      const socket = connect(port, "127.0.0.1", () => {
        socket.write(
          [
            "POST /v1/messages HTTP/1.1",
            `host: 127.0.0.1:${port}`,
            `x-api-key: ${capability}`,
            "content-length: 2",
            "",
            "{}",
          ].join("\r\n"),
        );
        resolvePromise(socket);
      });
      // No `data` handler and no resume: the socket stays paused, the receive
      // window closes, and the gateway's writes stop being drained — which is
      // exactly the slow reader this is about.
      socket.on("error", () => {});
    });
  }

  it("stops pulling from upstream when the client stops reading", async () => {
    // Without backpressure the whole generation is pulled at memory speed and
    // buffered in this process — 64 MB here, an unbounded transcript in
    // production — while the CLI is still working through the first chunk.
    const { state, body } = countedStream(Buffer.alloc(512 * 1024, 0x61), 128);
    const g = await gateway({
      fetchImpl: async () =>
        new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
    });
    const socket = await requestWithoutReading(g.port, g.sessionCapability);
    await new Promise((r) => setTimeout(r, 750));
    const pulled = state.pulled;
    socket.destroy();
    expect(pulled).toBeLessThan(64);
  });

  it("cancels the upstream generation when the client goes away", async () => {
    // A cancelled turn must stop costing tokens. If nothing cancels the reader,
    // the upstream keeps generating — and keeps metering — against a response
    // nobody will ever read.
    // 20 ms a chunk for 5 000 chunks: a hundred seconds of generation, so the
    // only way this stream ends inside the test is by being cancelled.
    const { state, body } = countedStream(Buffer.alloc(64, 0x61), 5_000, 20);
    const g = await gateway({
      fetchImpl: async () =>
        new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
    });
    const socket = await requestWithoutReading(g.port, g.sessionCapability);
    await new Promise((r) => setTimeout(r, 100));
    socket.destroy();
    const deadline = Date.now() + 2_000;
    while (!state.cancelled && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(state.cancelled).toBe(true);
  });
});

/**
 * One model request through `agent`, read to the end so a kept-alive socket
 * goes back to the agent for the next request. `localPort` names the
 * connection it travelled on.
 */
function postOn(
  agent: Agent,
  g: LocalModelGateway,
): Promise<{ status: number; localPort: number }> {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest(
      `${g.baseUrl}/v1/messages`,
      {
        method: "POST",
        agent,
        headers: {
          "x-api-key": g.sessionCapability,
          "content-type": "application/json",
        },
      },
      (res) => {
        const localPort = res.socket.localPort ?? 0;
        res.resume();
        res.on("end", () =>
          resolvePromise({ status: res.statusCode ?? 0, localPort }),
        );
      },
    );
    req.on("error", reject);
    req.end("{}");
  });
}

/**
 * A request built by hand on a socket.
 *
 * `fetch` refuses to send some of the shapes these rules exist to refuse — a
 * forged Host, a content-length that lies — so the tests that cover them speak
 * HTTP directly rather than asserting on a request the client rewrote.
 */
function rawRequest(
  port: number,
  args: {
    method: string;
    path: string;
    headers: Record<string, string>;
    body: string;
    halfClose?: boolean;
  },
): Promise<{ status: number }> {
  return new Promise((resolvePromise, reject) => {
    const socket = connect(port, "127.0.0.1", () => {
      const headers = { ...args.headers };
      // HTTP/1.1 requires a Host; without one Node answers 400 before the
      // gateway ever sees the request.
      if (headers.host === undefined) headers.host = `127.0.0.1:${port}`;
      if (headers["content-length"] === undefined) {
        headers["content-length"] = String(Buffer.byteLength(args.body));
      }
      const head = [
        `${args.method} ${args.path} HTTP/1.1`,
        ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
        "",
        "",
      ].join("\r\n");
      socket.write(head);
      // With `halfClose` the declared length is deliberately never satisfied:
      // the gateway must answer from the declaration alone rather than waiting
      // for 64 MB that will never arrive.
      if (args.halfClose !== true) socket.write(args.body);
    });
    let buffer = "";
    socket.setTimeout(5_000, () => {
      socket.destroy();
      reject(new Error("raw request timed out"));
    });
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const match = /^HTTP\/1\.1 (\d{3})/.exec(buffer);
      if (match !== null) {
        socket.destroy();
        resolvePromise({ status: Number(match[1]) });
      }
    });
    socket.on("error", reject);
  });
}

describe("the host and path rules on their own", () => {
  it.each([
    ["127.0.0.1:1234", true],
    ["localhost:1234", true],
    ["127.0.0.1", true],
    ["[::1]:1234", true],
    ["127.5.5.5:80", true],
    ["app.mcpjam.com", false],
    ["evil.example:127.0.0.1", false],
    [undefined, false],
  ])("isLoopbackHost(%s)", (host, expected) => {
    expect(isLoopbackHost(host as string | undefined)).toBe(expected);
  });

  it.each([
    ["POST", "/v1/messages", true],
    ["POST", "/v1/messages?beta=1", true],
    ["POST", "/v1/messages/count_tokens", true],
    ["POST", "/v1/messagesX", false],
    ["GET", "/v1/messages", false],
    ["POST", "/v1/models", false],
    // Anything that changes meaning when the URL is resolved. The prefix test
    // alone would pass all of these.
    ["POST", "/v1/messages/../admin", false],
    ["POST", "/v1/messages/./../../admin", false],
    ["POST", "/v1/messages/%2e%2e/admin", false],
    ["POST", "/v1/messages/..%2fadmin", false],
    ["POST", "/v1/messages/sub/../ok", false],
    ["POST", "/v1/messages\\..\\admin", false],
    ["POST", "/v1/messages/%zz", false],
    ["POST", "/v1/messages/../admin?ok=1", false],
    // …and the shapes that are merely unusual, which stay allowed: a dot is
    // only a dot when it is the WHOLE segment.
    ["POST", "/v1/messages/..beta", true],
    ["POST", "/v1/messages/a..b", true],
    ["POST", "/v1/messages/count_tokens?beta=x", true],
  ])("isAllowedPath(%s %s)", (method, path, expected) => {
    expect(isAllowedPath(method, path)).toBe(expected);
  });
});

describe("holding a session parked on an approval", () => {
  it("captures a new first generation when the same Codex gateway starts another prompt", async () => {
    const g = await gateway({
      upstreamBaseUrl: "https://api.example.test/web/harness/model-proxy/openai/v1",
      fetchImpl: async (_url, init) => {
        const { tools } = JSON.parse(String(init?.body));
        return Response.json({ usage: { input_tokens: tools.length * 100 } });
      },
    });
    const send = async (names: string[]) =>
      (await fetch(`${g.baseUrl}/responses`, {
        method: "POST",
        headers: { authorization: `Bearer ${g.sessionCapability}` },
        body: JSON.stringify({
          tools: names.map((name) => ({ type: "function", name, parameters: { type: "object" } })),
        }),
      })).json();

    await send(["first"]);
    expect(g.firstGeneration?.()).toMatchObject({ inlineSchemas: 1, inputTokens: 100 });
    g.hold();
    g.rebind(fakeLease("jti_next_prompt"));
    g.resetFirstGeneration?.();
    expect(g.firstGeneration?.()).toBeUndefined();
    await send(["second", "third"]);
    expect(g.firstGeneration?.()).toMatchObject({ inlineSchemas: 2, inputTokens: 200 });
  });

  it("refuses model traffic while held, then forwards with the rebound lease on the same port", async () => {
    const seen: string[] = [];
    const g = await gateway({
      lease: fakeLease("jti_first"),
      upstreamBaseUrl: "https://api.example.test/web/harness/model-proxy/openai/v1",
      fetchImpl: async (input, init) => {
        seen.push(
          `${String(input)} ${new Headers(init?.headers as HeadersInit).get("authorization")}`,
        );
        return new Response("{}", { status: 200 });
      },
    });
    const call = () =>
      fetch(`${g.baseUrl}/responses`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${g.sessionCapability}`,
          "content-type": "application/json",
        },
        body: "{}",
      });
    const port = g.port;

    g.hold();
    const held = await call();
    expect(held.status).toBe(503);
    expect(seen).toEqual([]);

    // A lease nothing can bind a proof to is refused, and the hold stays.
    expect(() => g.rebind("not-a-lease")).toThrow();
    expect((await call()).status).toBe(503);

    g.rebind(fakeLease("jti_second"));
    const resumed = await call();
    expect(resumed.status).toBe(200);
    expect(g.port).toBe(port);
    // Codex's bare-origin `/responses` lands under the broker's `/openai/v1`,
    // carrying the NEW lease.
    expect(seen).toEqual([
      `https://api.example.test/web/harness/model-proxy/openai/v1/responses Bearer ${fakeLease("jti_second")}`,
    ]);
  });

  it("never forwards after revoke, even when rebound", async () => {
    const g = await gateway();
    g.revoke();
    g.rebind(fakeLease("jti_late"));
    const response = await fetch(`${g.baseUrl}/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": g.sessionCapability, "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(401);
  });
});
