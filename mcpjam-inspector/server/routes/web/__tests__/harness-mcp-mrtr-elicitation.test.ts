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
async function connectTurnManager() {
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
      },
      undefined,
    ),
  );
}

async function callAskName(
  profile: ReturnType<typeof harnessConnectionProfile>,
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
    chatSessionId: "chat-1",
  });
  const response = await app.request("/api/web/harness-mcp/mock-row", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-MCPJam-Proxy-Token": token,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "ask-name", arguments: {} },
    }),
  });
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
    const answered = await callAskName(
      harnessConnectionProfile(turnManager, "mock-row"),
    );
    expect(answered.error?.data?.normalized?.rawCode).toBe(-32021);
    expect(answered.error?.message).toMatch(
      /do not declare the required capability/,
    );
    expect(answerForm).not.toHaveBeenCalled();
  });

  it("asks the chat and resumes the call when the proxy profile is sealed", async () => {
    const profile = harnessProxyConnectionProfile(turnManager, "mock-row");
    expect(profile.supportsMrtr).toBeUndefined();
    expect(profile.clientCapabilities?.elicitation).toEqual({ form: {} });

    const answered = await callAskName(profile);
    expect(answered.result?.isError).toBeFalsy();
    expect(answered.result?.content[0]?.text).toBe("Hello, Ada!");
    expect(answerForm).toHaveBeenCalledTimes(1);
  });
});
