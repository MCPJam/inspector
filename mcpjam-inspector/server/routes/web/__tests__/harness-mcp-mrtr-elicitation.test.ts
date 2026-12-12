/**
 * A hosted harness client (Claude Code, OpenCode) asks a 2026-07-28 server
 * for a tool that elicits. The turn's own manager has no MRTR collector for a
 * harness whose input the proxy owns, so it is marked `supportsMrtr: false`
 * and its negotiated capabilities drop `elicitation`. Sealing that profile
 * pinned the proxy to the same client, and the server refused the call with
 * -32021 even though the proxy installs its own input host for the chat.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { MCPClientManager } from "@mcpjam/sdk";
import { buildMock, type MockDefinition } from "@mcpjam/sdk/mocks";
import {
  startTicketHttp,
  type RunningTicketServer,
} from "../../mcp/__tests__/helpers/ticket-server.js";
import {
  stubMockBackend,
  type MockBackendStub,
} from "../../mcp/__tests__/helpers/mock-backend-stub.js";
import { signTestProxyToken } from "../../../utils/harness/__tests__/sign-test-token.js";
import { registerMockInProcessHandler } from "../../../services/mock/registry.js";
import { inProcessMockHandler } from "../../../services/mock/route.js";
import { sealHarnessProxyToken } from "../../../utils/harness/harness-proxy-policy-seal.js";
import {
  harnessConnectionProfile,
  harnessProxyConnectionProfile,
} from "../../../utils/harness/harness-connection-profile.js";
import { withMrtrCollectorSupport } from "../managed-mrtr-support.js";
import { harnessMcp } from "../harness-mcp.js";

// The Playground answers the form; the bridge's Convex delivery is not under test.
const answerForm = vi.fn(async () => ({
  action: "accept",
  content: { name: "Ada" },
}));
vi.mock("../hosted-elicitation.js", () => ({
  HostedElicitationBridge: class {
    callback = answerForm;
    dispose = async () => {};
  },
}));
vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForDelegation: async () => "delegated-convex-bearer",
}));

const definition: MockDefinition = {
  tools: {
    "ask-name": {
      description: "Asks for a name (mock).",
      inputSchema: { type: "object", properties: {} },
      answer: {
        from: "saved",
        cases: [
          {
            steps: [
              {
                kind: "ask",
                id: "name",
                message: "What's your name?",
                requestedSchema: {
                  type: "object",
                  properties: { name: { type: "string" } },
                  required: ["name"],
                },
              },
            ],
            result: {
              content: [
                { type: "text", text: "Hello, {{steps.name.content.name}}!" },
              ],
            },
          },
        ],
      },
    },
  },
};

const app = new Hono();
app.route("/api/web/harness-mcp", harnessMcp);

let http: RunningTicketServer & { url: string };
let backend: MockBackendStub;
let turnManager: MCPClientManager;

/** The turn's manager as `managed-connections` builds it for a harness with no collector of its own. */
async function connectTurnManager(pins: { supportsMrtr?: false; clientCapabilities?: Record<string, unknown> } = {}) {
  const mock = buildMock(definition);
  turnManager = new MCPClientManager({});
  turnManager.setElicitationCallback(async () => ({ action: "decline" }));
  await turnManager.connectToServer(
    "mock-row",
    withMrtrCollectorSupport(
      {
        url: "https://turn.mock.test/mcp",
        mcpProtocolVersion: "2026-07-28",
        clientCapabilities: { elicitation: { form: {} } },
        baseFetch: (input: RequestInfo | URL, init?: RequestInit) =>
          mock.fetch(new Request(input, init)),
        ...pins,
      },
      undefined,
    ),
  );
}

async function requestAskName(
  profile: ReturnType<typeof harnessConnectionProfile>,
  options: { optedIn?: true; accept?: string; chat?: string; id?: number } = {},
) {
  const token = sealHarnessProxyToken({
    token: signTestProxyToken({
      serverId: "mock-row",
      projectId: "proj1",
      externalId: "user_ext_1",
      orgId: "org_1",
    }),
    serverId: "mock-row",
    expiresAtMs: Date.now() + 60_000,
    policy: {
      mode: "default",
      denied: {},
      known: ["ask-name"],
      unknownTool: "allow",
    },
    profile,
    chatSessionId: options.chat ?? "chat-1",
    playgroundForms: options.optedIn,
  });
  return await app.request("/api/web/harness-mcp/mock-row", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-MCPJam-Proxy-Token": token,
      ...(options.accept ? { accept: options.accept } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: options.id ?? 1,
      method: "tools/call",
      params: { name: "ask-name", arguments: {} },
    }),
  });
}

async function callAskName(
  profile: ReturnType<typeof harnessConnectionProfile>,
  options?: Parameters<typeof requestAskName>[1],
) {
  const response = await requestAskName(profile, options);
  expect(response.headers.get("content-type")).toContain("application/json");
  return (await response.json()) as {
    result?: { isError?: boolean; content: Array<{ text: string }> };
    error?: { message: string; data?: { normalized?: { rawCode?: number } } };
  };
}

beforeEach(async () => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://backend.test");
  vi.stubEnv(
    "COMPUTERS_TERMINAL_TOKEN_SECRET",
    "test-harness-proxy-secret-32-chars",
  );
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "svc-token-for-harness-tests");
  answerForm.mockClear();
  http = await startTicketHttp();
  backend = stubMockBackend({
    definition,
    base: { transportType: "http", url: http.url },
  });
  registerMockInProcessHandler(inProcessMockHandler());
  await connectTurnManager();
});

afterEach(async () => {
  await turnManager.disconnectAllServers();
  registerMockInProcessHandler(undefined);
  backend.restore();
  vi.unstubAllEnvs();
  await http.close();
});

describe("form elicitation through the harness proxy on 2026-07-28", () => {
  it("is refused with -32021 when the turn manager's own profile is sealed", async () => {
    const profile = harnessProxyConnectionProfile(turnManager, "mock-row", false);
    expect(profile).toEqual(harnessConnectionProfile(turnManager, "mock-row"));
    const answered = await callAskName(
      profile,
      { accept: "application/json, text/event-stream" },
    );
    expect(answered.error?.data?.normalized?.rawCode).toBe(-32021);
    expect(answered.error?.message).toMatch(
      /do not declare the required capability/,
    );
    expect(answerForm).not.toHaveBeenCalled();
  });

  it("asks the chat and resumes the call when the proxy profile is sealed", async () => {
    const profile = harnessProxyConnectionProfile(turnManager, "mock-row", true);
    expect(profile.supportsMrtr).toBeUndefined();
    expect(profile.clientCapabilities?.elicitation).toEqual({ form: {} });

    const answered = await callAskName(profile, { optedIn: true, accept: "application/json" });
    expect(answered.result?.isError).toBeFalsy();
    expect(answered.result?.content[0]?.text).toBe("Hello, Ada!");
    expect(answerForm).toHaveBeenCalledTimes(1);
  });

  it("sends POST SSE headers while the form is pending and ends with the original RPC response", async () => {
    const form = Promise.withResolvers<{ action: string; content: { name: string } }>();
    answerForm.mockImplementationOnce(() => form.promise);
    try {
      const response = await requestAskName(
        harnessProxyConnectionProfile(turnManager, "mock-row", true),
        { optedIn: true, accept: "application/json, text/event-stream" },
      );
      expect(response.headers.get("content-type")).toBe("text/event-stream");
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      expect(decoder.decode((await reader.read()).value)).toBe(": connected\n\n");
      await vi.waitFor(() => expect(answerForm).toHaveBeenCalledTimes(1));
      form.resolve({ action: "accept", content: { name: "Grace" } });
      const message = decoder.decode((await reader.read()).value);
      expect(JSON.parse(message.split("\ndata: ")[1])).toMatchObject({
        id: 1,
        result: { content: [{ type: "text", text: "Hello, Grace!" }] },
      });
      expect((await reader.read()).done).toBe(true);
    } finally {
      form.resolve({ action: "accept", content: { name: "Grace" } });
    }
  });

  it("settles a failed form without blocking another chat's original call", async () => {
    const form = Promise.withResolvers<Awaited<ReturnType<typeof answerForm>>>();
    answerForm.mockImplementationOnce(() => form.promise);
    const profile = harnessProxyConnectionProfile(turnManager, "mock-row", true);
    const failing = callAskName(profile, { optedIn: true, chat: "failing-chat" });
    try {
      await vi.waitFor(() => expect(answerForm).toHaveBeenCalledTimes(1));
      const healthy = await requestAskName(profile, {
        optedIn: true,
        chat: "healthy-chat",
        id: 2,
      });
      expect(await healthy.json()).toMatchObject({
        id: 2,
        result: { content: [{ type: "text", text: "Hello, Ada!" }] },
      });
      form.reject(new Error("form failed"));
      expect((await failing).error).toBeDefined();
    } finally {
      form.resolve({ action: "accept", content: { name: "Ada" } });
      await failing;
    }
  });

  it.each([
    { supportsMrtr: false as const, clientCapabilities: { elicitation: { form: {} } } },
    { clientCapabilities: { elicitation: { url: {} } } },
    { clientCapabilities: {} },
  ])("does not broaden the host's profile: %o", async (pins) => {
    await turnManager.disconnectAllServers();
    await connectTurnManager(pins);
    const profile = harnessProxyConnectionProfile(turnManager, "mock-row", true);
    expect(profile).toEqual(harnessConnectionProfile(turnManager, "mock-row"));
    expect(profile.supportsMrtr).toBe(false);
  });
});
