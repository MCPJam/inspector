import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { MCPClientManager } from "@mcpjam/sdk";
import {
  initElicitationCallback,
  narrowElicitationToLocalSupport,
  resolveManagedElicitation,
} from "../elicitation.js";
import elicitationRoute from "../elicitation.js";

async function openElicitationEvents(
  app: Hono,
  chatSessionIds?: readonly string[],
) {
  const controller = new AbortController();
  const query =
    chatSessionIds === undefined
      ? ""
      : `?chatSessionIds=${encodeURIComponent(JSON.stringify(chatSessionIds))}`;
  const response = await app.request(`/api/mcp/elicitation/stream${query}`, {
    signal: controller.signal,
  });
  if (!response.body) throw new Error("Missing elicitation event stream");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  return {
    next: async (expectedType = "elicitation_request") => {
      while (true) {
        const separator = buffer.indexOf("\n\n");
        if (separator >= 0) {
          const frame = buffer.slice(0, separator);
          buffer = buffer.slice(separator + 2);
          const data = frame.split("\n").find((line) => line.startsWith("data: "));
          if (data) {
            const event = JSON.parse(data.slice(6)) as {
              type?: string;
              requestId?: string;
              owner?: { chatSessionId: string; turnId: string; compareId?: string };
            };
            if (event.type === expectedType && event.requestId) {
              return event;
            }
          }
          continue;
        }
        const chunk = await reader.read();
        if (chunk.done) throw new Error("Elicitation event stream closed");
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    },
    close: async () => {
      controller.abort();
      await reader.cancel().catch(() => {});
    },
  };
}

/**
 * The local SSE bridge is form-only. These lock "advertise = enforce" on that
 * path: whatever goes on the wire must be something the bridge can complete.
 */
describe("narrowElicitationToLocalSupport", () => {
  it("strips url while keeping form", () => {
    // The host toggle can write {form,url}. Local must not claim url: the SDK
    // would accept the request and the bridge would drop the URL, leaving a
    // form the user cannot complete.
    expect(
      narrowElicitationToLocalSupport({
        roots: {},
        elicitation: { form: {}, url: {} },
      }),
    ).toEqual({ roots: {}, elicitation: { form: {} } });
  });

  it("drops the capability entirely when only url was declared", () => {
    // Narrowing {url:{}} to {} would silently mean "form" — a capability the
    // caller never asked for. Claiming nothing is the honest outcome.
    expect(
      narrowElicitationToLocalSupport({ roots: {}, elicitation: { url: {} } }),
    ).toEqual({ roots: {} });
  });

  it("leaves bare {} untouched", () => {
    // Already form-only per the spec's back-compat rule; rewriting it would
    // churn configs for no behavior change.
    const caps = { elicitation: {} };
    expect(narrowElicitationToLocalSupport(caps)).toBe(caps);
  });

  it("leaves form-only declarations untouched in value", () => {
    expect(narrowElicitationToLocalSupport({ elicitation: { form: {} } })).toEqual(
      { elicitation: { form: {} } },
    );
  });

  it("preserves unrelated capabilities and unknown elicitation sub-keys are dropped", () => {
    // Unknown modes are, by definition, modes this bridge cannot complete.
    expect(
      narrowElicitationToLocalSupport({
        sampling: {},
        elicitation: { form: {}, telepathy: {} },
      }),
    ).toEqual({ sampling: {}, elicitation: { form: {} } });
  });

  it.each([
    [undefined],
    [{}],
    [{ roots: {} }],
    [{ elicitation: true }],
    [{ elicitation: "yes" }],
    [{ elicitation: [] }],
  ])("passes through non-object / absent elicitation: %p", (caps) => {
    expect(narrowElicitationToLocalSupport(caps as any)).toBe(caps);
  });

  it("does not mutate the input", () => {
    const caps = { elicitation: { form: {}, url: {} } };
    narrowElicitationToLocalSupport(caps);
    expect(caps).toEqual({ elicitation: { form: {}, url: {} } });
  });

  describe("urlCapable — the MRTR bridge fulfils this connection", () => {
    it("keeps a declared url", () => {
      // The MRTR bridge completes url rounds through UrlElicitationConsent, so
      // pruning url here is what made every modern url-mode tool fail with
      // -32021 before the server could ever ask.
      expect(
        narrowElicitationToLocalSupport(
          { roots: {}, elicitation: { form: {}, url: {} } },
          { urlCapable: true },
        ),
      ).toEqual({ roots: {}, elicitation: { form: {}, url: {} } });
    });

    it("keeps a url-only declaration instead of dropping the capability", () => {
      expect(
        narrowElicitationToLocalSupport(
          { elicitation: { url: {} } },
          { urlCapable: true },
        ),
      ).toEqual({ elicitation: { url: {} } });
    });

    it("never INVENTS url — a form-only declaration stays form-only", () => {
      // The flag widens what may SURVIVE narrowing; it is not an advertisement
      // in its own right. A host profile that declares form-only (emulating a
      // host that has no url support) must go on the wire unchanged.
      expect(
        narrowElicitationToLocalSupport(
          { elicitation: { form: {} } },
          { urlCapable: true },
        ),
      ).toEqual({ elicitation: { form: {} } });
    });

    it("still prunes unknown modes", () => {
      expect(
        narrowElicitationToLocalSupport(
          { elicitation: { form: {}, url: {}, telepathy: {} } },
          { urlCapable: true },
        ),
      ).toEqual({ elicitation: { form: {}, url: {} } });
    });

    it("leaves bare {} untouched (form-only by the back-compat rule)", () => {
      const caps = { elicitation: {} };
      expect(narrowElicitationToLocalSupport(caps, { urlCapable: true })).toBe(
        caps,
      );
    });
  });
});

/**
 * The connect-time narrowing keeps `url` for any connection that CAN land
 * modern, which includes the unpinned auto-negotiating one. When such a
 * connection lands legacy instead, this bridge is the fulfiller — and the SDK
 * will pass a url request through, because we advertised url. Refuse it rather
 * than render a form the user cannot complete.
 */
describe("initElicitationCallback — url mode on the legacy bridge", () => {
  function captureCallback() {
    let callback: any;
    const manager = {
      setElicitationCallback: (cb: any) => {
        callback = cb;
      },
      getPendingElicitations: () => new Map(),
    } as any;
    initElicitationCallback(manager);
    return callback;
  }

  it("rejects a url-mode request instead of broadcasting a form", async () => {
    const callback = captureCallback();
    await expect(
      callback({
        requestId: "r1",
        serverId: "srv",
        message: "Open the dashboard",
        mode: "url",
        url: "https://example.com/dash",
      }),
    ).rejects.toThrow(/URL-mode elicitation is not supported/);
  });

  it("does not fabricate a user decision", async () => {
    // Resolving {action:"decline"} would tell the server the user declined.
    // No user was ever asked.
    const callback = captureCallback();
    const result = await callback({
      requestId: "r2",
      message: "m",
      mode: "url",
      url: "https://example.com",
    }).catch((err: Error) => err);
    expect(result).toBeInstanceOf(Error);
  });

  it("leaves form mode on the normal path", async () => {
    const callback = captureCallback();
    // Form requests return a pending promise (resolved later by the SSE
    // response route), so assert it stays unsettled rather than rejecting.
    const settled = await Promise.race([
      callback({ requestId: "r3", message: "m", schema: {} }).then(
        () => "settled",
        () => "rejected",
      ),
      Promise.resolve("pending"),
    ]);
    expect(settled).toBe("pending");
  });

  it("treats an absent mode as form (pre-2025-11-25 back-compat)", async () => {
    const callback = captureCallback();
    const settled = await Promise.race([
      callback({ requestId: "r4", message: "m" }).then(
        () => "settled",
        () => "rejected",
      ),
      Promise.resolve("pending"),
    ]);
    expect(settled).toBe("pending");
  });
});

describe("in-process elicitation response routing", () => {
  it("responds to a managed callback instead of the app manager", async () => {
    let appManagerResponded = false;
    const appManager = {
      setElicitationCallback: () => {},
      getPendingElicitations: () => new Map(),
      respondToElicitation: () => {
        appManagerResponded = true;
        return false;
      },
    } as unknown as MCPClientManager;
    const app = new Hono();
    app.onError((error) => {
      throw error;
    });
    app.use("*", async (c, next) => {
      (c as unknown as { mcpClientManager: MCPClientManager }).mcpClientManager =
        appManager;
      await next();
    });
    app.route("/api/mcp/elicitation", elicitationRoute);

    const managed = resolveManagedElicitation({
      hosted: false,
      clientCapabilities: { elicitation: { form: {} } },
      owner: { chatSessionId: "chat-a", turnId: "turn-a" },
    });
    const events = await openElicitationEvents(app);
    try {
      const pending = managed.callback!({
        requestId: "managed-request",
        serverId: "server-1",
        message: "Choose a date",
        schema: { type: "object" },
      });
      const event = await events.next();
      const response = await app.request("/api/mcp/elicitation/respond", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          requestId: event.requestId,
          action: "accept",
          content: { date: "2027-01-15" },
          owner: { chatSessionId: "chat-a", turnId: "turn-a" },
        }),
      });

      expect(response.status).toBe(200);
      expect(appManagerResponded).toBe(false);
      await expect(pending).resolves.toEqual({
        action: "accept",
        content: { date: "2027-01-15" },
      });
    } finally {
      await events.close();
      managed.dispose?.();
    }
  });

  it("broadcasts an abort event when a managed elicitation is cancelled", async () => {
    const app = new Hono();
    const appManager = {
      setElicitationCallback: () => {},
      getPendingElicitations: () => new Map(),
      respondToElicitation: () => false,
    } as unknown as MCPClientManager;
    app.onError((error) => {
      throw error;
    });
    app.use("*", async (c, next) => {
      (c as unknown as { mcpClientManager: MCPClientManager }).mcpClientManager =
        appManager;
      await next();
    });
    app.route("/api/mcp/elicitation", elicitationRoute);
    const abortController = new AbortController();
    const managed = resolveManagedElicitation({
      hosted: false,
      clientCapabilities: { elicitation: { form: {} } },
      abortSignal: abortController.signal,
      owner: { chatSessionId: "chat-a", turnId: "turn-a" },
    });
    const events = await openElicitationEvents(app);

    try {
      const pending = managed.callback!({
        requestId: "managed-request",
        serverId: "server-1",
        message: "Choose a date",
        schema: { type: "object" },
      });
      pending.catch(() => {});
      const request = await events.next();
      abortController.abort();

      await expect(events.next("elicitation_aborted")).resolves.toEqual({
        type: "elicitation_aborted",
        requestId: request.requestId,
        owner: { chatSessionId: "chat-a", turnId: "turn-a" },
      });
      await expect(pending).rejects.toThrow("managed turn ended");
    } finally {
      await events.close();
      managed.dispose?.();
    }
  });

  it("rejects answers from another chat or compare column", async () => {
    const appManager = {
      setElicitationCallback: () => {},
      getPendingElicitations: () => new Map(),
      respondToElicitation: () => false,
    } as unknown as MCPClientManager;
    const app = new Hono();
    app.onError((error) => { throw error; });
    app.use("*", async (c, next) => {
      (c as unknown as { mcpClientManager: MCPClientManager }).mcpClientManager = appManager;
      await next();
    });
    app.route("/api/mcp/elicitation", elicitationRoute);
    const ownerA = { chatSessionId: "compare-chat-a", turnId: "turn-a", compareId: "model-a" };
    const ownerB = { chatSessionId: "compare-chat-b", turnId: "turn-b", compareId: "model-b" };
    const sessionA = resolveManagedElicitation({ hosted: false, owner: ownerA });
    const sessionB = resolveManagedElicitation({ hosted: false, owner: ownerB });
    const events = await openElicitationEvents(app);

    try {
      const answerA = sessionA.callback!({ requestId: "shared-id", serverId: "server", message: "A", schema: {} });
      const requestA = await events.next();
      const answerB = sessionB.callback!({ requestId: "shared-id", serverId: "server", message: "B", schema: {} });
      const requestB = await events.next();
      const wrongOwner = await app.request("/api/mcp/elicitation/respond", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestId: requestA.requestId, action: "accept", owner: ownerB }),
      });
      expect(wrongOwner.status).toBe(404);

      const responseA = await app.request("/api/mcp/elicitation/respond", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestId: requestA.requestId, action: "accept", owner: ownerA }),
      });
      const responseB = await app.request("/api/mcp/elicitation/respond", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestId: requestB.requestId, action: "decline", owner: ownerB }),
      });

      expect(responseA.status).toBe(200);
      expect(responseB.status).toBe(200);
      await expect(answerA).resolves.toEqual({ action: "accept", content: {} });
      await expect(answerB).resolves.toEqual({ action: "decline" });
    } finally {
      await events.close();
      sessionA.dispose?.();
      sessionB.dispose?.();
    }
  });

  it("filters local events to subscribed chat sessions", async () => {
    const appManager = {
      setElicitationCallback: () => {},
      getPendingElicitations: () => new Map(),
      respondToElicitation: () => false,
    } as unknown as MCPClientManager;
    const app = new Hono();
    app.onError((error) => {
      throw error;
    });
    app.use("*", async (c, next) => {
      (c as unknown as { mcpClientManager: MCPClientManager }).mcpClientManager =
        appManager;
      await next();
    });
    app.route("/api/mcp/elicitation", elicitationRoute);
    const ownerA = { chatSessionId: "chat-a", turnId: "turn-a" };
    const ownerB = { chatSessionId: "chat-b", turnId: "turn-b" };
    const sessionA = resolveManagedElicitation({ hosted: false, owner: ownerA });
    const sessionB = resolveManagedElicitation({ hosted: false, owner: ownerB });
    const events = await openElicitationEvents(app, [ownerA.chatSessionId]);

    try {
      const pendingB = sessionB.callback!({
        requestId: "request-b",
        serverId: "server",
        message: "Other chat",
        schema: {},
      });
      pendingB.catch(() => {});
      const pendingA = sessionA.callback!({
        requestId: "request-a",
        serverId: "server",
        message: "Owner chat",
        schema: {},
      });
      pendingA.catch(() => {});

      await expect(events.next()).resolves.toMatchObject({
        type: "elicitation_request",
        message: "Owner chat",
        owner: ownerA,
      });
    } finally {
      await events.close();
      sessionA.dispose?.();
      sessionB.dispose?.();
    }
  });
});

/**
 * The boot-time registration is what makes a 2025-era `initialize` declare
 * `elicitation`: the SDK only advertises it when a handler exists at connect
 * time. The standalone entry (`server/index.ts`) once skipped this call, so
 * the capability was missing until something hit `/api/mcp/elicitation/*`.
 */
describe("initElicitationCallback — connect-time capability", () => {
  const legacyConfig = {
    url: "https://example.com/mcp",
    mcpProtocolVersion: "2025-11-25",
    clientCapabilities: { elicitation: { form: {} } },
  };
  // buildCapabilities is private; reach it the way the SDK's own tests do.
  type WithBuildCapabilities = {
    buildCapabilities(
      serverId: string,
      config: typeof legacyConfig,
    ): Record<string, unknown>;
  };
  const capabilitiesFor = (manager: MCPClientManager) =>
    (manager as unknown as WithBuildCapabilities).buildCapabilities(
      "srv",
      legacyConfig,
    );

  it("declares form elicitation on a 2025-11-25 connection once registered", () => {
    const manager = new MCPClientManager();
    initElicitationCallback(manager);
    expect(capabilitiesFor(manager).elicitation).toEqual({ form: {} });
  });

  it("drops it on a manager that never registered the callback", () => {
    expect(capabilitiesFor(new MCPClientManager())).not.toHaveProperty(
      "elicitation",
    );
  });
});
