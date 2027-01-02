import { afterEach, describe, expect, it, vi } from "vitest";
import { MCPClientManager } from "../src/mcp-client-manager/index.js";
import { withEphemeralClient } from "../src/operations.js";
import {
  serveMultiPageFixtureOnPort,
  type ServedMultiPageFixture,
} from "./support/multi-page-fixture.js";
import { getWireField } from "./support/raw-capture.js";

/**
 * Phase 3 §11.1 — modern-era (2026-07-28) wire evidence, Node-side only
 * (uses `node:http`, so this does not run in a browser/worker environment).
 *
 * Companion to `pagination-parity.integration.test.ts`: that suite proves
 * pagination; this one proves the modern-era wire invariants MCPClientManager
 * is supposed to preserve when pinned to `2026-07-28` — SEP-2243 standard
 * headers, no session stickiness, correct negotiated-version reporting, and
 * abort-as-cancellation (no `notifications/cancelled` POST).
 */

describe("modern-era (2026-07-28) wire evidence", () => {
  let served: ServedMultiPageFixture | undefined;
  let manager: MCPClientManager | undefined;

  afterEach(async () => {
    await manager?.disconnectAllServers().catch(() => {});
    await served?.close();
    served = undefined;
    manager = undefined;
  });

  async function connectModern(
    options?: Parameters<typeof serveMultiPageFixtureOnPort>[0]
  ) {
    served = await serveMultiPageFixtureOnPort(options);
    manager = new MCPClientManager();
    await manager.connectToServer("fixture", {
      url: served.url,
      mcpProtocolVersion: "2026-07-28",
      timeout: 10_000,
    });
    return { served, manager };
  }

  function byMethod(method: string) {
    return served!.exchanges.filter(
      (e) => getWireField(e.request.json, "method") === method
    );
  }

  it("negotiates 2026-07-28 and getInitializationInfo reports it", async () => {
    const { manager } = await connectModern();
    const info = manager.getInitializationInfo("fixture");
    expect(info?.protocolVersion).toBe("2026-07-28");
  });

  it("tools/call carries Mcp-Method, Mcp-Name, and Mcp-Param-Message headers", async () => {
    const { manager } = await connectModern();
    // Populate the client's response cache with `tool-0`'s inputSchema (the
    // x-mcp-header scan reads from a CACHED tools/list entry, not from the
    // call itself).
    await manager.listTools("fixture");
    await manager.executeTool("fixture", "tool-0", { message: "hi" });

    const calls = byMethod("tools/call");
    expect(calls).toHaveLength(1);
    const headers = calls[0]!.request.headers;
    expect(headers["mcp-method"]).toBe("tools/call");
    expect(headers["mcp-name"]).toBe("tool-0");
    expect(headers["mcp-param-message"]).toBeDefined();
  });

  // ── SEP-2243 mirroring on a COLD client ────────────────────────────────
  //
  // The test above warms the client's `tools/list` response cache by hand.
  // These prove the MUST holds on the surfaces that never do — a hosted or CLI
  // ephemeral connection that only ever calls the tool, and a surface that
  // walks pagination itself (an explicit-`{ cursor }` list writes no cache).

  it("uses the tool deadline after the cold tools/list lookup", async () => {
    const onToolCall = vi.fn();
    const { manager } = await connectModern({
      toolsListDelayMs: 200,
      listSlowTool: true,
      onToolCall,
    });
    const result = manager.executeTool(
      "fixture",
      "slow-tool",
      { delayMs: 1_000 },
      { toolCallTimeoutMs: 100 }
    );
    await expect(result).rejects.toMatchObject({ code: "REQUEST_TIMEOUT" });
    expect(byMethod("tools/list").length).toBeGreaterThan(0);
    expect(onToolCall).toHaveBeenCalledWith("slow-tool");
  });

  it("mirrors Mcp-Param-* on a cold client — no prior listTools", async () => {
    const { manager } = await connectModern();
    await manager.executeTool("fixture", "tool-0", { message: "hi" });

    const calls = byMethod("tools/call");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.request.headers["mcp-param-message"]).toBeDefined();
    // The mirroring source was warmed: the aggregating walk ran (one request
    // per fixture page) even though the caller never listed.
    expect(byMethod("tools/list").length).toBeGreaterThan(0);
  });

  it("warms the mirroring source at most once per connection", async () => {
    const { manager } = await connectModern();
    await manager.executeTool("fixture", "tool-0", { message: "one" });
    const listsAfterFirstCall = byMethod("tools/list").length;
    await manager.executeTool("fixture", "tool-0", { message: "two" });

    const calls = byMethod("tools/call");
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.request.headers["mcp-param-message"]).toBeDefined();
    }
    // The second call reuses the warmed source — it must not re-walk the list.
    expect(byMethod("tools/list")).toHaveLength(listsAfterFirstCall);
  });

  it("mirrors after an explicit-cursor listTools, which writes no cache", async () => {
    const { manager } = await connectModern();
    // A hand-walked page: upstream returns the raw page and deliberately does
    // not write the response cache, so this leaves the mirroring source cold.
    await manager.listTools("fixture", { cursor: "page-1" });
    await manager.executeTool("fixture", "tool-0", { message: "hi" });

    const calls = byMethod("tools/call");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.request.headers["mcp-param-message"]).toBeDefined();
  });

  it("mirrors Mcp-Param-* when an MRTR collector is registered", async () => {
    // The regression this guards is not an exotic one. Every connected server
    // gets an MRTR collector — registering one is what makes the client
    // advertise `elicitation` at all — so `executeTool` takes the
    // `input_required` path for EVERY modern tools/call, elicitation or not.
    // That path sends its legs through `requestWithSchema`, which does not
    // inherit upstream `callTool`'s mirroring. While it went unmirrored, a
    // conforming 2026 server answered every call with -32020 HeaderMismatch.
    const { manager } = await connectModern();
    manager.setMrtrInputCollector("fixture", async () => {
      throw new Error("tool-0 completes on the first leg; must not elicit");
    });
    await manager.executeTool("fixture", "tool-0", { message: "hi" });

    const calls = byMethod("tools/call");
    expect(calls).toHaveLength(1);
    const headers = calls[0]!.request.headers;
    expect(headers["mcp-param-message"]).toBeDefined();
    // The standard three must still be intact — the mirrored params ride
    // alongside them, they do not replace the options object that carries them.
    expect(headers["mcp-method"]).toBe("tools/call");
    expect(headers["mcp-name"]).toBe("tool-0");
  });

  it("a no-cursor listTools already warmed it — tools/call adds no second list", async () => {
    const { manager } = await connectModern();
    await manager.listTools("fixture");
    const listsAfterWarm = byMethod("tools/list").length;
    await manager.executeTool("fixture", "tool-0", { message: "hi" });

    expect(byMethod("tools/list")).toHaveLength(listsAfterWarm);
    expect(
      byMethod("tools/call")[0]!.request.headers["mcp-param-message"]
    ).toBeDefined();
  });

  it("mrtrToolParamHeaders builds the mirrored headers a hosted resume leg needs", async () => {
    // The public seam behind the hosted MRTR resume: it must produce exactly
    // what the local path sends, from ONE implementation, so the two surfaces
    // cannot disagree about what a conforming request looks like.
    const { manager } = await connectModern();
    expect(
      await manager.mrtrToolParamHeaders("fixture", "tool-0", {
        message: "hi",
      })
    ).toEqual({ "Mcp-Param-Message": "hi" });
  });

  it("mrtrToolParamHeaders returns {} for a tool that declares nothing", async () => {
    const { manager } = await connectModern();
    expect(await manager.mrtrToolParamHeaders("fixture", "tool-1", {})).toEqual(
      {}
    );
  });

  it("a caller Mcp-Param-* is OVERWRITTEN while mirroring is on", async () => {
    // The reason `--mcp-header <Mcp-Param-*>` implies suppression in the CLI.
    // Upstream merges `{ ...options.headers, ...paramHeaders }`, so with
    // mirroring on the mirrored value wins and the override silently vanishes —
    // a flag whose whole purpose is to make the request wrong would produce a
    // request that is right. Pinned so an upstream precedence change is caught.
    const { manager } = await connectModern();
    await manager.executeTool(
      "fixture",
      "tool-0",
      { message: "hi" },
      { headers: { "Mcp-Param-Message": "deliberately-wrong" } }
    );

    const headers = byMethod("tools/call")[0]!.request.headers;
    expect(headers["mcp-param-message"]).toBe("hi");
  });

  it("never retains or re-sends Mcp-Session-Id on modern requests", async () => {
    const { manager } = await connectModern();
    await manager.listTools("fixture");
    await manager.listPrompts("fixture");
    await manager.executeTool("fixture", "echo", { message: "hi" });

    for (const exchange of served!.exchanges) {
      expect(exchange.request.headers["mcp-session-id"]).toBeUndefined();
      expect(exchange.response.headers["mcp-session-id"]).toBeUndefined();
    }
  });

  it("aborting requestOptions.signal mid tools/call aborts the fetch and sends NO notifications/cancelled", async () => {
    const { manager } = await connectModern();
    const controller = new AbortController();
    const callPromise = manager.executeTool(
      "fixture",
      "slow-tool",
      { delayMs: 60_000 },
      { signal: controller.signal }
    );

    // Deterministic proof the tools/call actually reached the fixture before
    // we abort — a held-open call never lands in `exchanges` (its response
    // never completes), so a fixed sleep here would let the test pass without
    // ever dispatching the request. `waitForToolCall` resolves the instant the
    // handler receives it.
    await served!.waitForToolCall("slow-tool");
    controller.abort();

    // The dispatched, held-open call must reject as a consequence of the abort
    // (not resolve with `slow-tool finished`).
    const outcome = await callPromise.then(
      () => "resolved" as const,
      (err) => err
    );
    expect(outcome).not.toBe("resolved");
    expect(outcome).toBeTruthy();

    // The spec cancellation signal on modern is the aborted per-request
    // stream itself — there must be no explicit notifications/cancelled
    // POST alongside it.
    //
    // The settle window is load-bearing: the protocol layer's legacy
    // cancellation branch POSTs the notification fire-and-forget, so asserting
    // the instant `callPromise` rejects passes even when the client DID send
    // one. Give that POST time to land before reading `exchanges`.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(byMethod("notifications/cancelled")).toHaveLength(0);

    // Positive counterpart: the aborted `tools/call` exchange must have
    // actually terminated. A client that only rejects locally leaves the
    // held-open stream running, and the exchange never completes.
    expect(byMethod("tools/call")).toHaveLength(1);
  });
});

/**
 * SEP-2243 mirroring on the EPHEMERAL surface — `withEphemeralClient` is the
 * shared connect → one op → disconnect lifecycle behind `mcpjam tools call`
 * (via the CLI's `withEphemeralManager`) and structurally identical to the
 * hosted `/api/web/tools/execute` per-request connection. Neither lists tools
 * before calling one, so this is the surface the MUST was actually being
 * skipped on — a wrapper-level assertion on the manager alone would not show
 * it.
 */
describe("SEP-2243 mirroring on an ephemeral (connect → call → disconnect) surface", () => {
  let served: ServedMultiPageFixture | undefined;

  afterEach(async () => {
    await served?.close();
    served = undefined;
  });

  it("mirrors Mcp-Param-* when the only op on the connection is the tools/call", async () => {
    served = await serveMultiPageFixtureOnPort();

    await withEphemeralClient(
      {
        url: served.url,
        mcpProtocolVersion: "2026-07-28",
        timeout: 10_000,
      },
      async (manager, serverId) => {
        await manager.executeTool(serverId, "tool-0", { message: "hi" });
      },
      { serverId: "__cli__", timeout: 10_000 }
    );

    const calls = served.exchanges.filter(
      (e) => getWireField(e.request.json, "method") === "tools/call"
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.request.headers["mcp-param-message"]).toBeDefined();
  });

  it("legacy (2025-11-25) is untouched: no warm-up list, no Mcp-Param-* header", async () => {
    served = await serveMultiPageFixtureOnPort();

    await withEphemeralClient(
      {
        url: served.url,
        mcpProtocolVersion: "2025-11-25",
        timeout: 10_000,
      },
      async (manager, serverId) => {
        await manager.executeTool(serverId, "tool-0", { message: "hi" });
      },
      { serverId: "__cli__", timeout: 10_000 }
    );

    const methods = served.exchanges.map((e) =>
      getWireField(e.request.json, "method")
    );
    // The mirroring warm-up is modern-only: a legacy connection must issue the
    // exact same wire it did before — a tools/call and nothing else.
    expect(methods.filter((m) => m === "tools/list")).toHaveLength(0);
    const calls = served.exchanges.filter(
      (e) => getWireField(e.request.json, "method") === "tools/call"
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.request.headers["mcp-param-message"]).toBeUndefined();
  });
});

/**
 * `mirrorToolParamHeaders: false` — the wire form of the host config's
 * `mcpProfile.toolParamHeaderMirroring: "omit"`, which simulates a client that
 * does NOT implement SEP-2243 mirroring so a server can be tested against one.
 *
 * Both send paths have to honor it, and they suppress differently: the MRTR
 * path builds the headers itself (so it simply builds none), while the plain
 * path goes through upstream `callTool`, which mirrors internally with no
 * disable knob and is silenced only via a `toolDefinition` with the
 * `x-mcp-header` annotations stripped.
 */
describe("SEP-2243 mirroring disabled (mirrorToolParamHeaders: false)", () => {
  let served: ServedMultiPageFixture | undefined;
  let manager: MCPClientManager | undefined;

  afterEach(async () => {
    await manager?.disconnectAllServers().catch(() => {});
    await served?.close();
    served = undefined;
    manager = undefined;
  });

  async function connect(
    fixtureOptions: Parameters<typeof serveMultiPageFixtureOnPort>[0] = {}
  ) {
    served = await serveMultiPageFixtureOnPort(fixtureOptions);
    manager = new MCPClientManager();
    await manager.connectToServer("fixture", {
      url: served.url,
      mcpProtocolVersion: "2026-07-28",
      mirrorToolParamHeaders: false,
      timeout: 10_000,
    });
    return { served, manager };
  }

  const toolCalls = () =>
    served!.exchanges.filter(
      (e) => getWireField(e.request.json, "method") === "tools/call"
    );

  it("omits Mcp-Param-* on the plain path, keeping the standard three", async () => {
    const { manager } = await connect();
    await manager.listTools("fixture");
    await manager.executeTool("fixture", "tool-0", { message: "hi" });

    const calls = toolCalls();
    expect(calls).toHaveLength(1);
    const headers = calls[0]!.request.headers;
    expect(headers["mcp-param-message"]).toBeUndefined();
    // Only the mirrored PARAMS are suppressed. `Mcp-Method`/`Mcp-Name` are
    // transport-level and stay conforming — the knob simulates a client that
    // skipped SEP-2243's tool-param mirroring, not one that speaks no 2026.
    expect(headers["mcp-method"]).toBe("tools/call");
    expect(headers["mcp-name"]).toBe("tool-0");
  });

  it("omits Mcp-Param-* on the MRTR path", async () => {
    const { manager } = await connect();
    manager.setMrtrInputCollector("fixture", async () => {
      throw new Error("tool-0 completes on the first leg; must not elicit");
    });
    await manager.executeTool("fixture", "tool-0", { message: "hi" });

    const calls = toolCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.request.headers["mcp-param-message"]).toBeUndefined();
    expect(calls[0]!.request.headers["mcp-name"]).toBe("tool-0");
  });

  it("sends no warm-up tools/list BEFORE the MRTR tools/call", async () => {
    // Nothing to resolve means nothing to warm. (A tools/list still follows
    // the call — the MRTR path re-imposes upstream's output-schema assertion
    // and looks the tool up to do it — so the evidence is ORDER, not absence.)
    const { manager, served } = await connect();
    manager.setMrtrInputCollector("fixture", async () => {
      throw new Error("must not elicit");
    });
    await manager.executeTool("fixture", "tool-0", { message: "hi" });

    const methods = served.exchanges.map((e) =>
      getWireField(e.request.json, "method")
    );
    expect(methods.indexOf("tools/call")).toBeGreaterThanOrEqual(0);
    expect(methods.indexOf("tools/list")).toBeGreaterThan(
      methods.indexOf("tools/call")
    );
  });

  it("surfaces the server's -32020 UN-RECOVERED", async () => {
    // The point of the simulation. Upstream `callTool` normally answers a
    // HEADER_MISMATCH by evicting its tools cache, refetching and retrying —
    // which would send the very headers we are suppressing and turn the
    // simulated failure into a success. Passing `toolDefinition` disables that
    // recovery, so the server's rejection reaches the caller.
    const { manager } = await connect({ requireParamHeaders: true });
    await expect(
      manager.executeTool("fixture", "tool-0", { message: "hi" })
    ).rejects.toThrow(/Mcp-Param-Message header is absent/);

    // Exactly one attempt: no evict-refetch-retry behind the user's back.
    expect(toolCalls()).toHaveLength(1);
  });

  it("the same fixture SUCCEEDS with mirroring left at its default", async () => {
    // Control for the test above — proves the -32020 came from the missing
    // header and not from the fixture rejecting everything.
    served = await serveMultiPageFixtureOnPort({ requireParamHeaders: true });
    manager = new MCPClientManager();
    await manager.connectToServer("fixture", {
      url: served.url,
      mcpProtocolVersion: "2026-07-28",
      timeout: 10_000,
    });
    await expect(
      manager.executeTool("fixture", "tool-0", { message: "hi" })
    ).resolves.toBeTruthy();
    expect(toolCalls()[0]!.request.headers["mcp-param-message"]).toBeDefined();
  });

  it("mrtrToolParamHeaders returns NOTHING under the omit knob", async () => {
    // The hosted resume path builds its own headers through this seam, so the
    // simulation has to reach it too — otherwise a hosted session would
    // silently re-conform a client the user asked to break.
    const { manager } = await connect();
    expect(
      await manager.mrtrToolParamHeaders("fixture", "tool-0", {
        message: "hi",
      })
    ).toEqual({});
  });

  it("still omits when the tool's schema cannot be resolved at all", async () => {
    // The guarantee this protects: giving up and passing no `toolDefinition`
    // would let upstream mirror from its own cache AND re-arm the -32020
    // recovery, silently turning the simulation back into a conforming client.
    //
    // `hideFromList` makes the lookup GENUINELY fail — `tool-0` is absent from
    // every `tools/list` page but still served (and still header-enforced) on
    // `tools/call` — so this reaches the synthetic-definition branch rather
    // than re-covering the resolvable case.
    const { manager, served } = await connect({
      requireParamHeaders: true,
      hideFromList: ["tool-0"],
    });
    const listed = await manager.listTools("fixture");
    // Precondition: the schema really is unavailable.
    expect(listed.tools.map((t) => t.name)).not.toContain("tool-0");

    await expect(
      manager.executeTool("fixture", "tool-0", { message: "hi" })
    ).rejects.toThrow(/Mcp-Param-Message header is absent/);

    // Exactly one attempt, with no mirrored header: suppression held and the
    // recovery stayed disabled even though nothing could be stripped.
    const calls = toolCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.request.headers["mcp-param-message"]).toBeUndefined();
    expect(served.exchanges.length).toBeGreaterThan(0);
  });

  it("an unresolvable schema under the DEFAULT still mirrors (control)", async () => {
    // Proves the test above is really exercising the suppression branch: with
    // mirroring left on, the same hidden tool takes upstream's silent miss
    // path — no header, then its evict-refetch-retry recovery, which cannot
    // help because the tool is still absent. The distinguishing evidence is
    // the RETRY: the suppressed path sends exactly one call.
    served = await serveMultiPageFixtureOnPort({
      requireParamHeaders: true,
      hideFromList: ["tool-0"],
    });
    manager = new MCPClientManager();
    await manager.connectToServer("fixture", {
      url: served.url,
      mcpProtocolVersion: "2026-07-28",
      timeout: 10_000,
    });
    await expect(
      manager.executeTool("fixture", "tool-0", { message: "hi" })
    ).rejects.toThrow();
    expect(toolCalls().length).toBeGreaterThan(1);
  });

  it("lets a caller-supplied Mcp-Param-* reach the wire (the CLI override)", async () => {
    // What `mcpjam tools call --mcp-header Mcp-Param-Region=wrong` depends on.
    // It only works with mirroring OFF: upstream `callTool` merges
    // `{ ...options.headers, ...paramHeaders }`, so with mirroring ON the
    // correct value overwrites the caller's and the -32020 never happens.
    const { manager } = await connect();
    await manager.executeTool(
      "fixture",
      "tool-0",
      { message: "hi" },
      { headers: { "Mcp-Param-Message": "deliberately-wrong" } }
    );

    const headers = toolCalls()[0]!.request.headers;
    expect(headers["mcp-param-message"]).toBe("deliberately-wrong");
  });

  it("leaves a tool with NO declarations byte-identical to the default path", async () => {
    // `tool-1` declares no `x-mcp-header`, so the stripped `toolDefinition`
    // must be a no-op — the knob may not perturb ordinary calls.
    const { manager } = await connect();
    await manager.executeTool("fixture", "tool-1", {});

    const headers = toolCalls()[0]!.request.headers;
    expect(
      Object.keys(headers).filter((h) => h.startsWith("mcp-param-"))
    ).toHaveLength(0);
    expect(headers["mcp-name"]).toBe("tool-1");
  });

  it("does not send the tools/call when the schema lookup times out", async () => {
    // The real client raises its own timeout with the string code
    // REQUEST_TIMEOUT. Falling back to the minimal definition here would send
    // the very call the timeout was meant to stop.
    const { manager } = await connect({ holdToolsList: true });
    await expect(
      manager.executeTool(
        "fixture",
        "tool-0",
        { message: "hi" },
        { timeout: 200 }
      )
    ).rejects.toMatchObject({ name: "SdkError", code: "REQUEST_TIMEOUT" });
    expect(toolCalls()).toHaveLength(0);
  });

  it.each([-32001, -32000])(
    "still sends the tools/call when the server answers the lookup with %i",
    async (code) => {
      // The server's own JSON-RPC error: it answered, so this is a lookup
      // miss and the call goes out with the minimal definition.
      const { manager } = await connect({ toolsListErrorCode: code });
      await expect(
        manager.executeTool("fixture", "tool-0", { message: "hi" })
      ).resolves.toBeTruthy();
      expect(toolCalls()).toHaveLength(1);
    }
  );
});

/**
 * SEP-2243 recovery on the MRTR path. Every connected server gets an MRTR
 * collector, so every modern `tools/call` goes out as an MRTR leg, and those
 * do not go through upstream `callTool` or its retry. The spec (2026-07-28
 * Streamable HTTP, Client Behavior): after a `-32020` the client SHOULD call
 * `tools/list` to check for changes to the tool's `inputSchema`, then retry
 * with the appropriate headers.
 */
describe("SEP-2243 -32020 recovery on the MRTR path", () => {
  let served: ServedMultiPageFixture | undefined;
  let manager: MCPClientManager | undefined;

  afterEach(async () => {
    await manager?.disconnectAllServers().catch(() => {});
    await served?.close();
    served = undefined;
    manager = undefined;
  });

  async function connect(
    fixtureOptions: Parameters<typeof serveMultiPageFixtureOnPort>[0],
    config: { mirrorToolParamHeaders?: boolean } = {}
  ): Promise<MCPClientManager> {
    served = await serveMultiPageFixtureOnPort(fixtureOptions);
    manager = new MCPClientManager();
    await manager.connectToServer("fixture", {
      url: served.url,
      mcpProtocolVersion: "2026-07-28",
      timeout: 10_000,
      ...config,
    });
    // This is what sends `executeTool` down the MRTR path.
    manager.setMrtrInputCollector("fixture", async () => {
      throw new Error("tool-0 completes on the first leg; must not elicit");
    });
    return manager;
  }

  const byMethod = (method: string) =>
    served!.exchanges.filter(
      (e) => getWireField(e.request.json, "method") === method
    );
  /** The `Mcp-Param-Message` header of each `tools/call`, in order. */
  const sentHeaders = () =>
    byMethod("tools/call").map((e) => e.request.headers["mcp-param-message"]);
  /** Full `tools/list` walks: each one starts with a page that has no cursor. */
  const listWalks = () =>
    byMethod("tools/list").filter(
      (e) => getWireField(e.request.json, "params.cursor") === undefined
    ).length;
  const mismatch = { code: -32020, message: "Mcp-Param-Message mismatch" };
  // The client may keep each list for a minute, so it holds on to the stale
  // one instead of listing again before the call.
  const CACHED = { toolsListTtlMs: 60_000 } as const;

  it("lists the tools again and resends once with the fresh headers", async () => {
    // The first list has no mark, so the first call goes out without the
    // header and is refused. The second list has the mark.
    const manager = await connect({
      ...CACHED,
      requireParamHeaders: true,
      listingsWithoutTheMark: 1,
    });
    await expect(
      manager.executeTool("fixture", "tool-0", { message: "hi" })
    ).resolves.toBeTruthy();

    expect(sentHeaders()).toEqual([undefined, "hi"]);
    expect(listWalks()).toBe(2);
  });

  it("keeps the fresh list, so the next call is right the first time", async () => {
    const manager = await connect({
      ...CACHED,
      requireParamHeaders: true,
      listingsWithoutTheMark: 1,
    });
    await manager.executeTool("fixture", "tool-0", { message: "one" });
    const walks = listWalks();
    await manager.executeTool("fixture", "tool-0", { message: "two" });

    expect(sentHeaders()).toEqual([undefined, "one", "two"]);
    expect(listWalks()).toBe(walks);
  });

  it("resends only once when the server refuses the fresh headers too", async () => {
    const manager = await connect({
      ...CACHED,
      requireParamHeaders: true,
      listingsWithoutTheMark: 1,
      refuseEveryParamHeader: true,
    });
    await expect(
      manager.executeTool("fixture", "tool-0", { message: "hi" })
    ).rejects.toThrow(/Mcp-Param-Message header is not accepted/);

    expect(sentHeaders()).toEqual([undefined, "hi"]);
  });

  it("does not resend when the fresh list changes nothing", async () => {
    // `tool-0` is never listed, so no list can give it a mark.
    const manager = await connect({
      ...CACHED,
      requireParamHeaders: true,
      hideFromList: ["tool-0"],
    });
    await expect(
      manager.executeTool("fixture", "tool-0", { message: "hi" })
    ).rejects.toThrow(/Mcp-Param-Message header is absent/);

    expect(sentHeaders()).toEqual([undefined]);
    // It did look: the first walk, then one more after the refusal.
    expect(listWalks()).toBe(2);
  });

  it("does not resend a caller's own Mcp-Param-* header", async () => {
    // The caller's header wins over the mirrored one, so the fresh marks
    // cannot change what goes out, and the same request would be refused.
    const manager = await connect({
      ...CACHED,
      requireParamHeaders: true,
      listingsWithoutTheMark: 1,
      refuseEveryParamHeader: true,
    });
    await expect(
      manager.executeTool(
        "fixture",
        "tool-0",
        { message: "hi" },
        { headers: { "Mcp-Param-Message": "deliberately-wrong" } }
      )
    ).rejects.toThrow(/Mcp-Param-Message header is not accepted/);

    expect(sentHeaders()).toEqual(["deliberately-wrong"]);
  });

  it("does not resend when the caller set a different Mcp-Param-* header", async () => {
    // The fresh list would add `Mcp-Param-Message`, which the caller did not
    // set. The caller's own probe header still means: leave the refusal alone.
    const manager = await connect({
      ...CACHED,
      requireParamHeaders: true,
      listingsWithoutTheMark: 1,
    });
    await expect(
      manager.executeTool(
        "fixture",
        "tool-0",
        { message: "hi" },
        { headers: { "mcp-param-probe": "x" } }
      )
    ).rejects.toThrow(/Mcp-Param-Message header is absent/);

    expect(sentHeaders()).toEqual([undefined]);
    expect(listWalks()).toBe(1);
  });

  it("does not list again or resend with mirroring off", async () => {
    // `mirrorToolParamHeaders: false` simulates a client that never sends the
    // headers. The refusal is the point, so nothing may fix it.
    const manager = await connect(
      { requireParamHeaders: true },
      { mirrorToolParamHeaders: false }
    );
    await expect(
      manager.executeTool("fixture", "tool-0", { message: "hi" })
    ).rejects.toThrow(/Mcp-Param-Message header is absent/);

    expect(sentHeaders()).toEqual([undefined]);
    expect(byMethod("tools/list")).toHaveLength(0);
  });

  it("mrtrToolParamHeadersAfterMismatch gives the hosted path the fresh headers", async () => {
    const manager = await connect({ ...CACHED, listingsWithoutTheMark: 1 });
    const args = { message: "hi" };
    // From the stale list: nothing to mirror, so the step went out bare.
    const sent = await manager.mrtrToolParamHeaders("fixture", "tool-0", args);
    expect(sent).toEqual({});
    const afterMismatch = (error: unknown, headers: Record<string, string>) =>
      manager.mrtrToolParamHeadersAfterMismatch("fixture", "tool-0", args, {
        error,
        headers,
      });

    expect(await afterMismatch(mismatch, sent)).toEqual({
      "Mcp-Param-Message": "hi",
    });
    // Not a -32020: headers cannot fix it.
    expect(
      await afterMismatch(new Error("connection reset"), sent)
    ).toBeUndefined();
    // Already the fresh headers: the same request would be refused again.
    expect(
      await afterMismatch(mismatch, { "mcp-param-message": "hi" })
    ).toBeUndefined();
  });

  it("mrtrToolParamHeadersAfterMismatch never resends under the omit knob", async () => {
    const manager = await connect({}, { mirrorToolParamHeaders: false });
    expect(
      await manager.mrtrToolParamHeadersAfterMismatch(
        "fixture",
        "tool-0",
        { message: "hi" },
        { error: mismatch, headers: {} }
      )
    ).toBeUndefined();
    expect(byMethod("tools/list")).toHaveLength(0);
  });
});

/**
 * The per-era cancellation-suppression flags — the host-config knob
 * (`mcpProfile.toolCallCancellation.{legacy,modern}: false`) modeling a host
 * that ends the turn locally and tells the server nothing.
 *
 * Driven through `getToolsForAiSdk`, because that is the seam a chat turn's
 * stop button actually travels: the AI SDK hands the turn's `abortSignal` to
 * the tool's `execute`, and the manager decides there whether it reaches the
 * wire.
 *
 * One resolved flag reaches this layer — which era it came from was decided
 * upstream from the version pin (see host-connection.test.ts). Here the only
 * question is whether the flag is obeyed on each era's wire.
 */
describe("cancellation suppression", () => {
  let served: ServedMultiPageFixture | undefined;
  let manager: MCPClientManager | undefined;

  afterEach(async () => {
    await manager?.disconnectAllServers().catch(() => {});
    await served?.close();
    served = undefined;
    manager = undefined;
  });

  it.each(["2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"] as const)(
    "honors both settings on the %s wire when the bridge opts into the saved profile",
    async (version) => {
      const modern = version === "2026-07-28";
      for (const enabled of [false, true]) {
        const dispatchedIds: unknown[] = [];
        const upstreamAbort = vi.fn();
        const streamOpened = Promise.withResolvers<void>();
        const fixture = await serveMultiPageFixtureOnPort({
          listSlowTool: true,
          modernToolStream: modern,
          onSlowToolAbort: upstreamAbort,
        });
        const client = new MCPClientManager();
        try {
          await client.connectToServer("fixture", {
            url: fixture.url,
            mcpProtocolVersion: version,
            toolCallCancellation: {
              legacy: modern ? !enabled : enabled,
              modern: modern ? enabled : !enabled,
            },
            baseFetch: async (input, init) => {
              const response = await fetch(input, init);
              const headers = new Headers(
                init?.headers ??
                  (input instanceof Request ? input.headers : undefined)
              );
              if (
                headers.get("mcp-method") === "tools/call" &&
                response.headers
                  .get("content-type")
                  ?.includes("text/event-stream")
              ) {
                streamOpened.resolve();
              }
              return response;
            },
            rpcLogger: ({ direction, message }) => {
              if (
                direction === "send" &&
                getWireField(message, "method") === "tools/call"
              ) {
                dispatchedIds.push(getWireField(message, "id"));
              }
            },
          });
          expect(client.getNegotiatedProtocolVersion("fixture")).toBe(version);
          const controller = new AbortController();
          const result = client.executeTool(
            "fixture",
            "slow-tool",
            {
              delayMs: enabled ? 60_000 : 500,
            },
            {
              respectCancellationPolicy: true,
              request: { signal: controller.signal },
            }
          );
          const outcome = enabled
            ? expect(result).rejects.toThrow()
            : expect(result).resolves.toMatchObject({
                content: [{ text: "slow-tool finished" }],
              });
          await fixture.waitForToolCall("slow-tool");
          if (modern) await streamOpened.promise;
          controller.abort();
          await outcome;

          const byMethod = (method: string) =>
            fixture.exchanges.filter(
              ({ request }) => getWireField(request.json, "method") === method
            );
          if (enabled && !modern) {
            await vi.waitFor(() =>
              expect(byMethod("notifications/cancelled")).toHaveLength(1)
            );
            const params = getWireField(
              byMethod("notifications/cancelled")[0]!.request.json,
              "params"
            );
            expect(params).toMatchObject({ requestId: dispatchedIds[0] });
          } else {
            if (modern && enabled) {
              await vi.waitFor(() =>
                expect(upstreamAbort).toHaveBeenCalledOnce()
              );
            } else {
              expect(upstreamAbort).not.toHaveBeenCalled();
            }
            expect(byMethod("notifications/cancelled")).toHaveLength(0);
          }
          expect(dispatchedIds).toHaveLength(1);
        } finally {
          await client.disconnectAllServers();
          await fixture.close();
        }
      }
    }
  );

  it("blocks a Stop during schema discovery before dispatch even when cancellation is disabled", async () => {
    served = await serveMultiPageFixtureOnPort({
      listSlowTool: true,
      holdToolsList: true,
    });
    manager = new MCPClientManager();
    const controller = new AbortController();
    const methods: unknown[] = [];
    await manager.connectToServer("fixture", {
      url: served.url,
      mcpProtocolVersion: "2026-07-28",
      toolCallCancellation: { modern: false },
      rpcLogger: ({ direction, message }) => {
        if (direction !== "send") return;
        const method = getWireField(message, "method");
        methods.push(method);
        if (method === "tools/list") controller.abort();
      },
    });
    await expect(
      manager.executeTool(
        "fixture",
        "slow-tool",
        {},
        {
          respectCancellationPolicy: true,
          request: { signal: controller.signal },
        }
      )
    ).rejects.toThrow();
    expect(methods).toContain("tools/list");
    expect(methods).not.toContain("tools/call");
  });

  it.each([false, true])(
    "uses the caller's schema discovery timeout with MRTR=%s and wire cancellation disabled",
    async (mrtr) => {
      served = await serveMultiPageFixtureOnPort({ holdToolsList: true });
      manager = new MCPClientManager();
      if (mrtr) {
        manager.setMrtrInputCollector("fixture", vi.fn());
      }
      const stop = new AbortController();
      const listTimedOut = vi.fn(() => stop.abort());
      await manager.connectToServer("fixture", {
        url: served.url,
        mcpProtocolVersion: "2026-07-28",
        toolCallCancellation: { modern: false },
        baseFetch: async (input, init) => {
          const request = new Request(input, init);
          if (request.headers.get("mcp-method") === "tools/list") {
            request.signal.addEventListener("abort", listTimedOut, {
              once: true,
            });
          }
          return fetch(request);
        },
      });
      const result = manager.executeTool(
        "fixture",
        "tool-0",
        {},
        {
          respectCancellationPolicy: true,
          request: { signal: stop.signal, timeout: 100 },
        }
      );
      const settled = result.catch((error: unknown) => error);
      try {
        await vi.waitFor(() => expect(listTimedOut).toHaveBeenCalledOnce());
        expect(await settled).toBeInstanceOf(Error);
      } finally {
        stop.abort();
        await settled;
      }
    }
  );

  it("recovers a 401 while connecting before resolving wire cancellation policy", async () => {
    served = await serveMultiPageFixtureOnPort();
    manager = new MCPClientManager();
    const refresh = vi.fn(async () => ({ accessToken: "refreshed" }));
    let requireFreshToken = false;
    const unauthorized = vi.fn();
    await manager.connectToServer("fixture", {
      url: served.url,
      mcpProtocolVersion: "2026-07-28",
      toolCallCancellation: { modern: false },
      disableSseFallback: true,
      accessToken: "initial",
      onUnauthorized: refresh,
      baseFetch: async (input, init) => {
        const request = new Request(input, init);
        if (
          requireFreshToken &&
          request.headers.get("authorization") !== "Bearer refreshed"
        ) {
          unauthorized();
          return new Response(null, { status: 401 });
        }
        return fetch(request);
      },
    });
    await manager.disconnectServer("fixture");
    requireFreshToken = true;

    await expect(
      manager.executeTool(
        "fixture",
        "tool-0",
        { message: "hi" },
        {
          respectCancellationPolicy: true,
          request: { signal: new AbortController().signal },
        }
      )
    ).resolves.toMatchObject({ content: [{ type: "text" }] });
    expect(unauthorized).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledOnce();
    expect(
      served.exchanges.filter(
        ({ request }) => getWireField(request.json, "method") === "tools/call"
      )
    ).toHaveLength(1);
  });

  async function abortSlowToolThroughAiSdk(
    connectOverrides: Record<string, unknown> = {},
    protocolVersion: "2026-07-28" | "2025-11-25" | undefined = "2026-07-28"
  ) {
    served = await serveMultiPageFixtureOnPort({ listSlowTool: true });
    manager = new MCPClientManager();
    await manager.connectToServer("fixture", {
      url: served.url,
      ...(protocolVersion ? { mcpProtocolVersion: protocolVersion } : {}),
      timeout: 10_000,
      ...connectOverrides,
    });

    const tools = await manager.getToolsForAiSdk("fixture");
    const slowTool = tools["slow-tool"];
    expect(slowTool?.execute).toBeTypeOf("function");

    const controller = new AbortController();
    const callPromise = slowTool!.execute!(
      { delayMs: 60_000 },
      { toolCallId: "call-1", messages: [], abortSignal: controller.signal }
    );
    await served.waitForToolCall("slow-tool");
    controller.abort();

    // Either way the caller is released promptly — a host that cancels nothing
    // still ends its own turn. What differs is whether the server hears it.
    const outcome = await Promise.resolve(callPromise).then(
      () => "resolved" as const,
      (error: unknown) => error
    );
    expect(outcome).not.toBe("resolved");

    // Let any cancellation the client chose to send actually land.
    await new Promise((resolve) => setTimeout(resolve, 500));
    return served.exchanges.map((e) => getWireField(e.request.json, "method"));
  }

  it("2026: the modern flag leaves the server running the tool", async () => {
    const methods = await abortSlowToolThroughAiSdk({
      toolCallCancellation: { modern: false },
    });

    // Nothing was said. Not the 2026 signal (the held-open `tools/call`
    // exchange never completes, so it never appears here) and not the 2025 one
    // either — withholding the signal withholds both, which is the point:
    // the simulated host is silent, not non-conforming.
    expect(methods).not.toContain("notifications/cancelled");
    expect(methods).not.toContain("tools/call");
  }, 30_000);

  it("2026: still cancels with no flag set (control)", async () => {
    const methods = await abortSlowToolThroughAiSdk();

    // Same abort, same seam, opposite outcome: the stream is aborted, so the
    // exchange terminates and lands in the log. Without this control the test
    // above would pass on a client that had simply stopped calling tools.
    expect(methods).toContain("tools/call");
    expect(methods).not.toContain("notifications/cancelled");
  }, 30_000);

  it("2025: the flag withholds notifications/cancelled", async () => {
    const methods = await abortSlowToolThroughAiSdk(
      { toolCallCancellation: { legacy: false } },
      "2025-11-25"
    );

    // On this era the signal would have gone out as an explicit notification,
    // so its absence IS the suppression.
    expect(methods).not.toContain("notifications/cancelled");
  }, 30_000);

  it("2025: sends notifications/cancelled with no flag set (control)", async () => {
    const methods = await abortSlowToolThroughAiSdk({}, "2025-11-25");

    expect(methods).toContain("notifications/cancelled");
  }, 30_000);

  it("applies only the negotiated era's leaf, never the other one", async () => {
    // The crossover. A host measured broken on 2025 must still cancel normally
    // on a 2026 connection, and vice versa.
    const modernConn = await abortSlowToolThroughAiSdk({
      toolCallCancellation: { legacy: false },
    });
    expect(modernConn).toContain("tools/call");

    const legacyConn = await abortSlowToolThroughAiSdk(
      { toolCallCancellation: { modern: false } },
      "2025-11-25"
    );
    expect(legacyConn).toContain("notifications/cancelled");
  }, 60_000);

  it("resolves the leaf on an UNPINNED connection from what it negotiated", async () => {
    // The bug this design replaces: with no pin there is no era at config
    // time, so the old code guessed "modern" and the 2025 leaf could never
    // apply. Here the connection negotiates against the fixture and whichever
    // era it lands on must be the leaf that governs.
    const methods = await abortSlowToolThroughAiSdk(
      { toolCallCancellation: { legacy: false, modern: false } },
      undefined
    );

    expect(methods).not.toContain("notifications/cancelled");
    expect(methods).not.toContain("tools/call");
  }, 30_000);
});
