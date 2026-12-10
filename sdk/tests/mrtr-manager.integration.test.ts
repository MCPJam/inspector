import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { MCPClientManager } from "../src/mcp-client-manager/index.js";
import type {
  InputRequests,
  MrtrInputCollector,
  MrtrLegMiddleware,
} from "../src/mcp-client-manager/index.js";
import {
  createMrtrFixtureHandler,
  MRTR_RESOURCE_URI,
} from "./support/mrtr-fixture.js";
import { createCapturingFetch, getWireField } from "./support/raw-capture.js";
import { createMcpHandler, inputRequired } from "@modelcontextprotocol/server";
import {
  ToolCallMeter,
  toolCallSpanFields,
} from "../src/mcp-client-manager/tool-call-summary.js";
import { buildMrtrFixtureServer } from "./support/mrtr-fixture.js";
import { HostRunner } from "../src/HostRunner.js";
import { scriptedModel } from "./support/scripted-model.js";

/**
 * End-to-end: the real `MCPClientManager` drives the manual multi-round-trip
 * (`input_required`) loop against a conformant modern (2026-07-28) server over
 * a real loopback HTTP port. Proves the three verbs enter the loop, collect
 * input, and complete on retry — through the manager's actual sender wiring
 * (tool via `requestWithSchema` + reconstructed output validation, resource via
 * `readResource` cache path, prompt via the explicit-schema seam). Also locks
 * the advertise=enforce invariant: roots/sampling stay unadvertised under MRTR.
 */

interface ServedFixture {
  url: string;
  close: () => Promise<void>;
}

async function serveFixture(): Promise<ServedFixture> {
  const handler = createMrtrFixtureHandler();
  const httpServer = http.createServer(toNodeHandler(handler));
  await new Promise<void>((resolve) =>
    httpServer.listen(0, "127.0.0.1", resolve)
  );
  const address = httpServer.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    close: () =>
      new Promise<void>((resolve) => httpServer.close(() => resolve())),
  };
}

/** A collector that accepts every embedded request with a fixed answer. */
function acceptAllCollector(answer = "yes"): MrtrInputCollector {
  return async ({ inputRequests }: { inputRequests: InputRequests }) => {
    const out: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(inputRequests)) {
      out[key] = { action: "accept", content: { answer } };
    }
    return out;
  };
}

describe("MCPClientManager × modern MRTR fixture over HTTP", () => {
  let served: ServedFixture;
  let manager: MCPClientManager;

  async function connect(): Promise<void> {
    await manager.connectToServer("fixture", {
      url: served.url,
      mcpProtocolVersion: "2026-07-28",
      timeout: 10_000,
    });
  }

  beforeEach(async () => {
    served = await serveFixture();
    manager = new MCPClientManager();
    // The server checks the request's declared client capabilities before it
    // embeds an elicitation; register the collector BEFORE connect so
    // `elicitation` is advertised on the per-request envelope.
    manager.setMrtrInputCollector("fixture", acceptAllCollector());
  });

  afterEach(async () => {
    await manager.disconnectAllServers().catch(() => {});
    await served.close();
  });

  it("advertises elicitation (collector present) but never roots/sampling", async () => {
    await connect();
    const info = manager.getInitializationInfo("fixture");
    const caps = (info?.clientCapabilities ?? {}) as Record<string, unknown>;
    expect(caps.elicitation).toBeDefined();
    expect(caps.roots).toBeUndefined();
    expect(caps.sampling).toBeUndefined();
  });

  it("drives a tool call through an input_required round to completion", async () => {
    const collect = vi.fn(acceptAllCollector("apples"));
    manager.setMrtrInputCollector("fixture", collect);
    await connect();
    const result = (await manager.executeTool("fixture", "confirm", {
      topic: "fruit",
    })) as { content: Array<{ text?: string }> };
    expect(result.content[0]?.text).toBe("answer:apples");
    expect(collect).toHaveBeenCalledTimes(1);
  });

  it("releases a held collector on Stop with upstream cancellation disabled", async () => {
    const stop = new AbortController();
    const started = Promise.withResolvers<AbortSignal | undefined>();
    const held =
      Promise.withResolvers<Awaited<ReturnType<MrtrInputCollector>>>();
    const wire = createCapturingFetch(fetch);
    const released = vi.fn();
    const collect = vi.fn<MrtrInputCollector>(({ signal }) => {
      started.resolve(signal);
      return held.promise;
    });
    manager.setMrtrInputCollector("fixture", collect);
    await manager.connectToServer("fixture", {
      url: served.url,
      mcpProtocolVersion: "2026-07-28",
      toolCallCancellation: { modern: false },
      baseFetch: wire.fetch,
    });
    const result = manager
      .executeTool(
        "fixture",
        "confirm",
        { topic: "fruit" },
        {
          respectCancellationPolicy: true,
          request: { signal: stop.signal },
        }
      )
      .finally(released);
    const stopped = result.catch((error: unknown) => error);
    try {
      const collectorSignal = await started.promise;
      const requestsBeforeStop = wire.exchanges.length;
      stop.abort();

      await vi.waitFor(() => expect(released).toHaveBeenCalledOnce());
      expect(await stopped).toBe(stop.signal.reason);
      expect(collectorSignal).toBe(stop.signal);
      expect(collectorSignal?.aborted).toBe(true);
      expect(collect).toHaveBeenCalledOnce();
      expect(wire.exchanges).toHaveLength(requestsBeforeStop);
      const methods = wire.exchanges.map(({ request }) =>
        getWireField(request.json, "method")
      );
      expect(methods.filter((method) => method === "tools/call")).toHaveLength(
        1
      );
      expect(methods).not.toContain("notifications/cancelled");
    } finally {
      held.resolve({ q: { action: "decline" } });
      await stopped;
    }
  });

  it("skips collection if Stop happens before an input_required reply is processed", async () => {
    const stop = new AbortController();
    const reason = new DOMException("Stopped", "AbortError");
    const collect = vi.fn(acceptAllCollector());
    manager.setMrtrInputCollector("fixture", collect, {
      aroundLeg: async ({ send }) => {
        const reply = await send();
        stop.abort(reason);
        return reply;
      },
    });
    await manager.connectToServer("fixture", {
      url: served.url,
      mcpProtocolVersion: "2026-07-28",
      toolCallCancellation: { modern: false },
    });
    await expect(
      manager.executeTool(
        "fixture",
        "confirm",
        { topic: "fruit" },
        {
          respectCancellationPolicy: true,
          request: { signal: stop.signal },
        }
      )
    ).rejects.toBe(reason);
    expect(collect).not.toHaveBeenCalled();
  });

  it.each(["tool", "prompt", "resource"] as const)(
    "gates each %s leg under one SDK operation",
    async (method) => {
      const legs: Array<{ operationId: string; round: number }> = [];
      const aroundLeg: MrtrLegMiddleware = async ({
        operationId,
        round,
        send,
      }) => {
        legs.push({ operationId, round });
        return send();
      };
      manager.setMrtrInputCollector("fixture", acceptAllCollector(), {
        aroundLeg,
      });
      await connect();
      if (method === "tool")
        await manager.executeTool("fixture", "confirm", { topic: "x" });
      else if (method === "prompt")
        await manager.getPrompt("fixture", {
          name: "confirm-prompt",
          arguments: { topic: "x" },
        });
      else await manager.readResource("fixture", { uri: MRTR_RESOURCE_URI });
      expect(legs.map((leg) => leg.round)).toEqual([0, 1]);
      expect(new Set(legs.map((leg) => leg.operationId)).size).toBe(1);
      expect(legs[0].operationId).toBeTruthy();
    }
  );

  it("does not send a continuation refused by the host gate", async () => {
    const sent: number[] = [];
    const aroundLeg: MrtrLegMiddleware = async ({ round, send }) => {
      if (round > 0) throw new Error("Continuation refused");
      sent.push(round);
      return send();
    };
    manager.setMrtrInputCollector("fixture", acceptAllCollector(), {
      aroundLeg,
    });
    await connect();
    await expect(
      manager.executeTool("fixture", "confirm", { topic: "x" })
    ).rejects.toThrow("Continuation refused");
    expect(sent).toEqual([0]);
  });

  it("does not spend the server timeout while a continuation awaits approval", async () => {
    const sent: number[] = [];
    manager.setElicitationHandler("fixture", async () => ({
      action: "decline",
    }));
    manager.setMrtrInputCollector("fixture", acceptAllCollector("blue"), {
      aroundLeg: async ({ round, send }) => {
        if (round > 0)
          await new Promise((resolve) => setTimeout(resolve, 1600));
        sent.push(round);
        return send();
      },
    });
    await connect();
    await manager.listTools("fixture");
    const result = await manager.executeTool(
      "fixture",
      "confirm",
      { topic: "color" },
      { timeout: 1000 }
    );
    expect(result).toMatchObject({ content: [{ text: "answer:blue" }] });
    expect(sent).toEqual([0, 1]);
  });

  it("reconstructs tool output-schema validation on the final result", async () => {
    manager.setMrtrInputCollector("fixture", acceptAllCollector("typed-ok"));
    await connect();
    const result = (await manager.executeTool("fixture", "confirm-typed", {
      topic: "x",
    })) as { structuredContent?: { answer?: string } };
    // Completes without the reconstructed validator falsely rejecting valid
    // structured content that matches the tool's outputSchema.
    expect(result.structuredContent?.answer).toBe("typed-ok");
  });

  it("drives a prompt get through an input_required round", async () => {
    manager.setMrtrInputCollector("fixture", acceptAllCollector("p-ans"));
    await connect();
    const result = (await manager.getPrompt("fixture", {
      name: "confirm-prompt",
      arguments: { topic: "x" },
    })) as { messages: Array<{ content: { text?: string } }> };
    expect(result.messages[0]?.content.text).toBe("prompt:p-ans");
  });

  it("drives a resource read through an input_required round (cache path preserved)", async () => {
    manager.setMrtrInputCollector("fixture", acceptAllCollector("r-ans"));
    await connect();
    const result = (await manager.readResource("fixture", {
      uri: MRTR_RESOURCE_URI,
    })) as { contents: Array<{ text?: string }> };
    expect(result.contents[0]?.text).toBe("resource:r-ans");
  });

  it("leaves the non-MRTR path unchanged when no collector is registered", async () => {
    // Without a collector, elicitation is NOT advertised (advertise=enforce), so
    // the conformant modern server refuses to embed the elicitation request and
    // rejects with the typed "missing required client capability" protocol error
    // (-32021) rather than any unrelated failure. Assert on that specific error
    // so a regression that silently mishandles the no-collector path is caught.
    manager.clearMrtrInputCollector("fixture");
    await connect();
    const error = await manager
      .executeTool("fixture", "confirm", { topic: "x" })
      .then(
        () => undefined,
        (e: unknown) => e
      );
    expect((error as { code?: number })?.code).toBe(-32021);
    expect((error as { message?: string })?.message).toMatch(
      /client capabilities do not declare/i
    );
  });
});

describe("post-negotiation capability re-resolution (eraCapabilities.modern)", () => {
  let served: ServedFixture;
  let manager: MCPClientManager;

  beforeEach(async () => {
    served = await serveFixture();
    manager = new MCPClientManager();
  });

  afterEach(async () => {
    await manager.disconnectAllServers().catch(() => {});
    await served.close();
  });

  it("applies the overlay after AUTO negotiation lands modern (url-mode elicitation)", async () => {
    // The bug this seam fixes: capabilities resolve at connect time, before
    // the era is known, so an UNPINNED connection had to advertise the
    // conservative form-only set even when auto-negotiation then landed on
    // 2026-07-28 — and every url-mode elicitation died at the server's
    // mode-aware capability gate (-32021). The overlay is applied once the
    // era is classified, so the same unpinned connection now declares
    // `{form, url}` on every post-negotiation request envelope.
    manager.setMrtrInputCollector("fixture", acceptAllCollector());
    await manager.connectToServer("fixture", {
      url: served.url,
      // NO mcpProtocolVersion pin — auto era negotiation.
      timeout: 10_000,
      eraCapabilities: { modern: { elicitation: { form: {}, url: {} } } },
    });

    const info = manager.getInitializationInfo("fixture");
    const caps = (info?.clientCapabilities ?? {}) as Record<string, unknown>;
    expect(caps.elicitation).toEqual({ form: {}, url: {} });

    const result = (await manager.executeTool("fixture", "confirm-url", {
      topic: "x",
    })) as { content: Array<{ text?: string }> };
    expect(result.content[0]?.text).toBe("consent:accept");
  });

  it("without the overlay, an auto-negotiated url-mode elicitation still fails closed", async () => {
    // Locks the baseline the seam widens FROM: a bare `elicitation: {}`
    // declaration is form-only under the spec's back-compat rule, so the
    // server refuses to embed a url-mode request (-32021). If this ever
    // starts passing, the conservative base has silently widened.
    manager.setMrtrInputCollector("fixture", acceptAllCollector());
    await manager.connectToServer("fixture", {
      url: served.url,
      timeout: 10_000,
    });
    const error = await manager
      .executeTool("fixture", "confirm-url", { topic: "x" })
      .then(
        () => undefined,
        (e: unknown) => e
      );
    expect((error as { code?: number })?.code).toBe(-32021);
  });

  it("ignores the overlay for an EXACT clientCapabilities set", async () => {
    // Pinning an exact set means exactly that — the era overlay must not
    // widen it, or the pin stops being a pin.
    manager.setMrtrInputCollector("fixture", acceptAllCollector());
    await manager.connectToServer("fixture", {
      url: served.url,
      timeout: 10_000,
      clientCapabilities: { elicitation: {} },
      eraCapabilities: { modern: { elicitation: { form: {}, url: {} } } },
    });

    const info = manager.getInitializationInfo("fixture");
    const caps = (info?.clientCapabilities ?? {}) as Record<string, unknown>;
    expect(caps.elicitation).toEqual({});

    const error = await manager
      .executeTool("fixture", "confirm-url", { topic: "x" })
      .then(
        () => undefined,
        (e: unknown) => e
      );
    expect((error as { code?: number })?.code).toBe(-32021);
  });

  it("gates the overlay's elicitation on a registered fulfiller (advertise=enforce)", async () => {
    // An overlay must not smuggle `elicitation` past the runtime gate: with
    // no collector and no handler, the widened set still advertises none.
    await manager.connectToServer("fixture", {
      url: served.url,
      timeout: 10_000,
      eraCapabilities: { modern: { elicitation: { form: {}, url: {} } } },
    });
    const info = manager.getInitializationInfo("fixture");
    const caps = (info?.clientCapabilities ?? {}) as Record<string, unknown>;
    expect(caps.elicitation).toBeUndefined();
  });

  it("pingServer probes a modern connection without sending the retired ping method", async () => {
    // The MRTR resume path health-checks with pingServer before driving the
    // retry leg; `ping` does not exist on the 2026 wire, so the probe must be
    // `server/discover` there or every modern resume dies with
    // MethodNotSupportedByProtocolVersion.
    manager.setMrtrInputCollector("fixture", acceptAllCollector());
    await manager.connectToServer("fixture", {
      url: served.url,
      timeout: 10_000,
    });
    await expect(manager.pingServer("fixture")).resolves.toEqual({});
  });

  describe("legacy-only extension claims", () => {
    const legacyForm = (claim = "fixture/elicitation") => ({
      fixture: [
        {
          method: `${claim}/create`,
          schemas: {
            params: z.object({}).passthrough(),
            result: z.object({}).passthrough(),
          },
          handler: async () => ({ action: "cancel" }),
          legacyClaim: claim,
        },
      ],
    });
    const exact = {
      extensions: {
        "fixture/elicitation": { form: {} },
        "fixture/other": {},
      },
    };

    it("withholds a legacy handler's claim once AUTO negotiation lands modern", async () => {
      // No server-to-client request exists on 2026-07-28, so a claim only
      // such a request could honor must not ride the per-request envelope.
      manager = new MCPClientManager(
        {},
        { extensionRequestHandlers: legacyForm() }
      );
      await manager.connectToServer("fixture", {
        url: served.url,
        timeout: 10_000,
        clientCapabilities: exact,
      });
      const info = manager.getInitializationInfo("fixture");
      expect(info?.protocolVersion).toBe("2026-07-28");
      const caps = (info?.clientCapabilities ?? {}) as Record<string, unknown>;
      expect(caps.extensions).toEqual({ "fixture/other": {} });
    });

    it("drops the extensions field when the claim was its only key", async () => {
      manager = new MCPClientManager(
        {},
        { extensionRequestHandlers: legacyForm() }
      );
      await manager.connectToServer("fixture", {
        url: served.url,
        timeout: 10_000,
        clientCapabilities: {
          extensions: { "fixture/elicitation": { form: {} } },
        },
      });
      const caps = (manager.getInitializationInfo("fixture")
        ?.clientCapabilities ?? {}) as Record<string, unknown>;
      expect(caps.extensions).toBeUndefined();
    });

    it("keeps the claim on a 2025-era connection, where the handler answers", async () => {
      manager = new MCPClientManager(
        {},
        { extensionRequestHandlers: legacyForm() }
      );
      await manager.connectToServer("fixture", {
        url: served.url,
        mcpProtocolVersion: "2025-11-25",
        timeout: 10_000,
        clientCapabilities: exact,
      });
      const info = manager.getInitializationInfo("fixture");
      expect(info?.protocolVersion).toBe("2025-11-25");
      const caps = (info?.clientCapabilities ?? {}) as Record<string, unknown>;
      expect(caps.extensions).toEqual(exact.extensions);
    });

    it("leaves a claim no binding marks as legacy-only untouched", async () => {
      await manager.connectToServer("fixture", {
        url: served.url,
        timeout: 10_000,
        clientCapabilities: exact,
      });
      const caps = (manager.getInitializationInfo("fixture")
        ?.clientCapabilities ?? {}) as Record<string, unknown>;
      expect(caps.extensions).toEqual(exact.extensions);
    });
  });

  it("also applies the overlay on a PINNED modern connection", async () => {
    // The seam keys on the classified era, not on how the era was selected —
    // a pin and a successful auto probe land in the same place.
    manager.setMrtrInputCollector("fixture", acceptAllCollector());
    await manager.connectToServer("fixture", {
      url: served.url,
      mcpProtocolVersion: "2026-07-28",
      timeout: 10_000,
      eraCapabilities: { modern: { elicitation: { form: {}, url: {} } } },
    });
    const result = (await manager.executeTool("fixture", "confirm-url", {
      topic: "x",
    })) as { content: Array<{ text?: string }> };
    expect(result.content[0]?.text).toBe("consent:accept");
  });
});

describe("supportsMrtr: false — a client that never implemented MRTR", () => {
  let served: ServedFixture;
  let manager: MCPClientManager;

  beforeEach(async () => {
    served = await serveFixture();
    manager = new MCPClientManager();
    // Registered exactly as a normal connection would — the knob, not the
    // absence of a collector, must be what disables MRTR. (Callers like the
    // hosted bridge and the CLI register unconditionally, so this is the
    // realistic shape.)
    manager.setMrtrInputCollector("fixture", acceptAllCollector());
  });

  afterEach(async () => {
    await manager.disconnectAllServers().catch(() => {});
    await served.close();
  });

  it("stops advertising elicitation on modern even with a collector registered", async () => {
    // Advertise = enforce: the MRTR bridge is the only fulfiller on
    // 2026-07-28, so a client that does not drive rounds must not claim the
    // capability.
    await manager.connectToServer("fixture", {
      url: served.url,
      mcpProtocolVersion: "2026-07-28",
      supportsMrtr: false,
      timeout: 10_000,
    });
    const info = manager.getInitializationInfo("fixture");
    const caps = (info?.clientCapabilities ?? {}) as Record<string, unknown>;
    expect(caps.elicitation).toBeUndefined();
  });

  it("suppresses an eraCapabilities.modern overlay's elicitation too", async () => {
    // The overlay must not smuggle the capability past the knob, the same way
    // it cannot smuggle it past a missing fulfiller.
    await manager.connectToServer("fixture", {
      url: served.url,
      mcpProtocolVersion: "2026-07-28",
      supportsMrtr: false,
      eraCapabilities: { modern: { elicitation: { form: {}, url: {} } } },
      timeout: 10_000,
    });
    const info = manager.getInitializationInfo("fixture");
    const caps = (info?.clientCapabilities ?? {}) as Record<string, unknown>;
    expect(caps.elicitation).toBeUndefined();
  });

  describe.each([
    ["an exact set", "clientCapabilities"],
    ["a merged set", "capabilities"],
  ] as const)("a collector's extension claims in %s", (_, field) => {
    const extensions = {
      "fixture/elicitation": { form: {} },
      "fixture/other": {},
    };
    const connect = (supportsMrtr?: false) => {
      manager.setMrtrInputCollector("fixture", acceptAllCollector(), {
        extensionClaims: ["fixture/elicitation"],
      });
      return manager.connectToServer("fixture", {
        url: served.url,
        mcpProtocolVersion: "2026-07-28",
        supportsMrtr,
        [field]: { extensions },
        timeout: 10_000,
      });
    };
    // A merged set also carries the default MCP Apps claim; only the
    // fixture keys are under test.
    const advertised = () => {
      const caps = (manager.getInitializationInfo("fixture")
        ?.clientCapabilities ?? {}) as {
        extensions?: Record<string, unknown>;
      };
      return Object.keys(caps.extensions ?? {}).filter((key) =>
        key.startsWith("fixture/")
      );
    };

    it("are withheld: only a collector that drives rounds answers them", async () => {
      await connect(false);
      expect(advertised()).toEqual(["fixture/other"]);
    });

    it("are kept when the knob is absent (control)", async () => {
      await connect();
      expect(advertised()).toEqual(Object.keys(extensions));
    });
  });

  it("suppresses a PINNED exact clientCapabilities set's elicitation", async () => {
    // An exact set is advertised verbatim MINUS the fulfiller gate, so the
    // knob reaches it too — otherwise pinning would be a way to advertise a
    // capability nothing can honor.
    await manager.connectToServer("fixture", {
      url: served.url,
      mcpProtocolVersion: "2026-07-28",
      supportsMrtr: false,
      clientCapabilities: { elicitation: {} },
      timeout: 10_000,
    });
    const info = manager.getInitializationInfo("fixture");
    const caps = (info?.clientCapabilities ?? {}) as Record<string, unknown>;
    expect(caps.elicitation).toBeUndefined();
  });

  it("does not drive rounds: an input_required tool call fails instead of looping", async () => {
    const collect = vi.fn(acceptAllCollector());
    manager.setMrtrInputCollector("fixture", collect);
    await manager.connectToServer("fixture", {
      url: served.url,
      mcpProtocolVersion: "2026-07-28",
      supportsMrtr: false,
      timeout: 10_000,
    });

    const error = await manager
      .executeTool("fixture", "confirm", { topic: "x" })
      .then(
        () => undefined,
        (e: unknown) => e
      );

    // The server refuses to embed the elicitation because the client never
    // declared the capability — same failure a genuinely non-MRTR client
    // sees. The decisive assertion is the one below it: the collector was
    // never consulted, so no rounds were driven.
    expect((error as { code?: number })?.code).toBe(-32021);
    expect(collect).not.toHaveBeenCalled();
  });

  it("still drives rounds when the knob is absent (control)", async () => {
    const collect = vi.fn(acceptAllCollector("apples"));
    manager.setMrtrInputCollector("fixture", collect);
    await manager.connectToServer("fixture", {
      url: served.url,
      mcpProtocolVersion: "2026-07-28",
      timeout: 10_000,
    });
    const result = (await manager.executeTool("fixture", "confirm", {
      topic: "fruit",
    })) as { content: Array<{ text?: string }> };
    expect(result.content[0]?.text).toBe("answer:apples");
    expect(collect).toHaveBeenCalledTimes(1);
  });

  it("leaves LEGACY elicitation alone — that bridge is not MRTR", async () => {
    // MRTR does not exist before 2026-07-28. On a legacy connection
    // elicitation is server-initiated and fulfilled by the inbound
    // `elicitation/create` bridge, so the knob must not touch it. Guards
    // against implementing the suppression era-blind, which would silently
    // disable a 2025 feature.
    manager.setElicitationHandler("fixture", async () => ({
      action: "accept" as const,
      content: { answer: "legacy" },
    }));
    await manager.connectToServer("fixture", {
      url: served.url,
      mcpProtocolVersion: "2025-11-25",
      supportsMrtr: false,
      timeout: 10_000,
    });
    const info = manager.getInitializationInfo("fixture");
    const caps = (info?.clientCapabilities ?? {}) as Record<string, unknown>;
    expect(caps.elicitation).toBeDefined();
  });
});

// ───────── what one tool call cost (KES-1072) ─────────

/** The fixture, plus a state-only round and a tool that answers at once. */
function buildSummaryServer() {
  const server = buildMrtrFixtureServer();
  server.registerTool(
    "resume",
    { description: "One state-only round.", inputSchema: {} },
    async (_args, ctx) =>
      ctx.mcpReq.requestState() === undefined
        ? inputRequired({ requestState: "resume-1" })
        : { content: [{ type: "text" as const, text: "resumed" }] }
  );
  server.registerTool(
    "echo",
    { description: "Answers at once.", inputSchema: { message: z.string() } },
    async ({ message }) => ({
      content: [{ type: "text" as const, text: `echo:${message}` }],
    })
  );
  return server;
}

async function serveSummaryServer(): Promise<ServedFixture> {
  const handler = createMcpHandler(buildSummaryServer);
  const httpServer = http.createServer(toNodeHandler(handler));
  await new Promise<void>((resolve) =>
    httpServer.listen(0, "127.0.0.1", resolve)
  );
  const address = httpServer.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    close: () =>
      new Promise<void>((resolve) => httpServer.close(() => resolve())),
  };
}

/** Answers the first `tools/call` with a 503, which the manager retries. */
function busyOnce(): typeof fetch {
  let busy = true;
  return async (input, init) => {
    if (
      busy &&
      typeof init?.body === "string" &&
      init.body.includes('"tools/call"')
    ) {
      busy = false;
      return new Response("busy", { status: 503 });
    }
    return fetch(input, init);
  };
}

describe("tool call summary on the 2026-07-28 wire", () => {
  let served: ServedFixture;
  let manager: MCPClientManager;

  afterEach(async () => {
    await manager.disconnectAllServers().catch(() => {});
    await served.close();
  });

  async function setUp(collect?: MrtrInputCollector, baseFetch?: typeof fetch) {
    served = await serveSummaryServer();
    manager = new MCPClientManager();
    if (collect) manager.setMrtrInputCollector("fixture", collect);
    await manager.connectToServer("fixture", {
      url: served.url,
      mcpProtocolVersion: "2026-07-28",
      timeout: 10_000,
      ...(baseFetch ? { baseFetch } : {}),
    });
    return manager.getToolsForAiSdk(["fixture"]);
  }

  /** Runs one tool through the AI SDK closure and reads its span fields. */
  async function call(
    tools: Awaited<ReturnType<typeof setUp>>,
    name: string,
    args: Record<string, unknown>,
    options: { toolCallId?: string; abortSignal?: AbortSignal } = {}
  ) {
    const startedAt = Date.now();
    const outcome = await tools[name]!.execute!(args, {
      toolCallId: options.toolCallId ?? `call-${name}`,
      messages: [],
      ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
    }).then(
      (result) => ({ result }),
      (error: unknown) => ({ error })
    );
    const fields = toolCallSpanFields(
      tools[name],
      options.toolCallId ?? `call-${name}`,
      startedAt
    );
    return { ...outcome, fields, elapsed: Date.now() - startedAt };
  }

  const slowAnswer =
    (ms: number): MrtrInputCollector =>
    async ({ inputRequests }) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      return Object.fromEntries(
        Object.keys(inputRequests).map((key) => [
          key,
          { action: "accept", content: { answer: "yes" } },
        ])
      );
    };

  it("a question gives the wait it was open and a count of 2", async () => {
    const tools = await setUp(slowAnswer(120));
    const { result, fields, elapsed } = await call(tools, "confirm", {
      topic: "fruit",
    });
    expect(result).toMatchObject({ content: [{ text: "answer:yes" }] });
    expect(fields.mcpRequestCount).toBe(2);
    expect(fields.userWaitMs).toBeGreaterThanOrEqual(110);
    expect(fields.userWaitMs).toBeLessThanOrEqual(elapsed);
    expect(fields).not.toHaveProperty("taskIdHash");
  });

  it("a state-only round gives 2 and no wait", async () => {
    const tools = await setUp(slowAnswer(0));
    const { result, fields } = await call(tools, "resume", {});
    expect(result).toMatchObject({ content: [{ text: "resumed" }] });
    expect(fields).toEqual({ mcpRequestCount: 2 });
  });

  it("an abort while the collector waits yields the wait so far", async () => {
    const stop = new AbortController();
    const tools = await setUp(({ signal }) => {
      // Timed from the question, so connecting takes none of the 150 ms.
      setTimeout(() => stop.abort(), 150);
      return new Promise((_resolve, reject) =>
        signal?.addEventListener("abort", () => reject(signal.reason))
      );
    });
    const { error, fields, elapsed } = await call(
      tools,
      "confirm",
      { topic: "fruit" },
      { abortSignal: stop.signal }
    );
    expect(error).toBeDefined();
    expect(fields.mcpRequestCount).toBe(1);
    expect(fields.userWaitMs).toBeGreaterThanOrEqual(140);
    expect(fields.userWaitMs).toBeLessThanOrEqual(elapsed);
  });

  it("no abort signal and no metadata still meters the call", async () => {
    // With neither, the request's only keys are `request` (undefined) and
    // `meter`; read as plain request options it would count nothing.
    const tools = await setUp(slowAnswer(0));
    const { result, fields } = await call(tools, "echo", { message: "hi" });
    expect(result).toMatchObject({ content: [{ text: "echo:hi" }] });
    expect(fields).toEqual({ mcpRequestCount: 1 });
  });

  it("the plain path, with no collector, counts its one request", async () => {
    const tools = await setUp();
    const { result, fields } = await call(tools, "echo", { message: "plain" });
    expect(result).toMatchObject({ content: [{ text: "echo:plain" }] });
    expect(fields).toEqual({ mcpRequestCount: 1 });
  });

  it("a transient retry counts as a request", async () => {
    await setUp(slowAnswer(0), busyOnce());
    const meter = new ToolCallMeter();
    const result = await manager.executeTool(
      "fixture",
      "confirm",
      { topic: "fruit" },
      { meter, retry: { retries: 1, retryDelayMs: 0 } }
    );
    expect(result).toMatchObject({ content: [{ text: "answer:yes" }] });
    expect(meter.summary().requestCount).toBe(3);
  });

  it("HostRunner's tool span carries the wait and the count", async () => {
    const tools = await setUp(slowAnswer(120));
    const model = scriptedModel("scripted", (context) =>
      context.afterToolResult
        ? { text: "done" }
        : { toolCalls: [{ toolName: "confirm", input: { topic: "fruit" } }] }
    );
    const runner = new HostRunner({
      tools,
      model: "openai/gpt-4o",
      apiKey: "test-key",
      createLanguageModel: () => model,
    });
    const spans = (await runner.run("go")).getSpans();
    const span = spans.find(
      (s) => s.category === "tool" && s.name === "confirm"
    );
    expect(span?.mcpRequestCount).toBe(2);
    expect(span?.userWaitMs).toBeGreaterThanOrEqual(110);
    expect(span!.userWaitMs!).toBeLessThanOrEqual(
      span!.endMs - span!.startMs + 1
    );
  });

  it("a second read finds the same summary, and an unmetered id none", async () => {
    const tools = await setUp(slowAnswer(30));
    const first = await call(
      tools,
      "confirm",
      { topic: "a" },
      { toolCallId: "c-1" }
    );
    const again = toolCallSpanFields(tools.confirm, "c-1", Date.now() - 60_000);
    expect(again).toEqual(first.fields);
    expect(
      toolCallSpanFields(tools.confirm, "never-called", Date.now())
    ).toEqual({});
    expect(toolCallSpanFields(tools.confirm, undefined, Date.now())).toEqual(
      {}
    );
  });
});
