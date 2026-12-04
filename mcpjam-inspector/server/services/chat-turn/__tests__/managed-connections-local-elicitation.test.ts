import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { HOSTED_ELICITATION_VERSION } from "../../../../shared/hosted-elicitation";
import { resolveManagedElicitationOwner } from "../../../routes/mcp/elicitation.js";

const m = vi.hoisted(() => ({
  authorize: vi.fn(),
  capture: vi.fn(async (..._args: unknown[]) => {}),
  manager: {
    disconnectAllServers: vi.fn(async () => {}),
    getInitializationInfo: vi.fn(() => undefined),
  },
}));

vi.mock("../../../config.js", async (original) => ({
  ...(await original<typeof import("../../../config.js")>()),
  HOSTED_MODE: false,
}));
vi.mock("../../../routes/web/auth.js", async (original) => ({
  ...(await original<typeof import("../../../routes/web/auth.js")>()),
  createAuthorizedManager: m.authorize.mockImplementation(async () => ({
    manager: m.manager,
    oauthServerUrls: {},
    authenticatedUserId: "user-1",
    refusedServers: {},
  })),
}));
vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: async () => "convex-bearer",
}));
vi.mock("../../../utils/account-profile-capture.js", async (original) => ({
  ...(await original<
    typeof import("../../../utils/account-profile-capture.js")
  >()),
  captureAccountProfile: m.capture,
}));
vi.mock("../../xaa-mint.js", async (original) => ({
  ...(await original<typeof import("../../xaa-mint.js")>()),
  resolveXaaIssuer: () => "https://issuer.test",
}));

import { prepareManagedConnections } from "../managed-connections.js";
import { TurnResources } from "../resources.js";
import { createHostedRpcLogCollector } from "../../../routes/web/hosted-rpc-logs.js";

type Setup = Parameters<typeof prepareManagedConnections>[0]["setup"];

describe("managed elicitation owner", () => {
  it("uses the initiating chat, latest user message, and compare column", () => {
    expect(
      resolveManagedElicitationOwner(
        {
          chatSessionId: "body-chat",
          messages: [
            { role: "user", id: "turn-1" },
            { role: "assistant", id: "assistant-1" },
            { role: "user", id: "turn-2" },
          ],
          multiModel: { compareId: "model-a" },
        },
        "host-chat",
      ),
    ).toEqual({
      chatSessionId: "body-chat",
      turnId: "turn-2",
      compareId: "model-a",
    });
  });

  it("uses the startup request id when the chat session id is absent", () => {
    expect(
      resolveManagedElicitationOwner(
        { harnessStartupRequestId: "startup-request" },
        undefined,
      ),
    ).toEqual({
      chatSessionId: "startup-request",
      turnId: "startup-request",
    });
  });
});

const setup = {
  hostedBody: {
    projectId: "project-1",
    chatSessionId: "chat-1",
    selectedServerIds: ["server-1"],
    messages: [],
  },
  body: {},
  messages: [],
  selectedServerIds: ["server-1"],
  selectedServerNames: ["Server"],
  modelDefinition: { id: "openai/gpt-5-mini", provider: "openai" },
  turnMode: "interactive",
  isHostAuthoritative: false,
  effectiveServerIds: ["server-1"],
  effectiveServerNames: ["Server"],
  resolvedExecution: {},
  turnRail: "hosted",
} as unknown as Setup;

describe("local managed-turn elicitation", () => {
  beforeEach(() => {
    m.authorize.mockClear();
    m.manager.disconnectAllServers.mockClear();
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "");
  });

  afterEach(() => vi.unstubAllEnvs());

  it.each([undefined, HOSTED_ELICITATION_VERSION])(
    "keeps declared form elicitation on the local connection handoff without a service credential (handshake %s)",
    async (clientVersion) => {
      const resources = new TurnResources((error) => {
        throw error;
      });
      const app = new Hono();
      app.onError((error) => {
        throw error;
      });
      app.post("/", async (c) => {
        await prepareManagedConnections({
          c,
          rawBody: {},
          bearerToken: "bearer",
          rpcCollector: createHostedRpcLogCollector({}),
          resources,
          setup: {
            ...setup,
            hostedBody: {
              ...setup.hostedBody,
              clientCapabilities: { elicitation: { form: {}, url: {} } },
              ...(clientVersion === undefined
                ? {}
                : { hostedElicitationVersion: clientVersion }),
            },
          } as Setup,
          onOAuthServerUrls: () => {},
        });
        return c.json({ ok: true });
      });

      try {
        expect((await app.request("/", { method: "POST" })).status).toBe(200);
        const [, , , , , , clientCapabilities, options] =
          m.authorize.mock.calls[0];
        expect(clientCapabilities).toMatchObject({
          elicitation: { form: {} },
        });
        expect(
          (clientCapabilities as { elicitation?: Record<string, unknown> })
            .elicitation,
        ).not.toHaveProperty("url");
        expect(options).toEqual(
          expect.objectContaining({
            elicitationCallback: expect.any(Function),
            markMrtrUnsupportedWithoutCollector: true,
          }),
        );
        const modernCapabilities = (
          options as {
            modernClientCapabilitiesForServer?: (
              serverId: string,
            ) => Record<string, unknown>;
          }
        ).modernClientCapabilitiesForServer?.("server-1");
        expect(modernCapabilities).toMatchObject({
          elicitation: { form: {}, url: {} },
        });
      } finally {
        await resources.dispose();
      }
    },
  );
});
