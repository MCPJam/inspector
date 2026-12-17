import {
  getManagerResourceSnapshot,
  setManagerConnections,
  setManagerResourceSnapshots,
} from "../../../utils/mcp-connections";
import type { MCPClientManager } from "@mcpjam/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import {
  HOSTED_ELICITATION_VERSION,
  HOSTED_HARNESS_INPUT_VERSION,
  HOSTED_PLAYGROUND_FORM_CONSUMER_VERSION,
} from "../../../../shared/hosted-elicitation";
import { setRequestLocal } from "../../../middleware/request-local.js";
const m = vi.hoisted(() => ({ order: [] as string[], authorize: vi.fn(), refused: {} as Record<string, unknown>, capture: vi.fn(async (..._args: unknown[]) => {}), hostedCallback: vi.fn() }));
const gate = vi.hoisted(() => ({
  elicitation: true,
  capabilities: undefined as Record<string, unknown> | undefined,
}));
vi.mock("../../../config.js", async (original) => ({
  ...(await original<typeof import("../../../config.js")>()),
  HOSTED_MODE: true,
}));
vi.mock("../../../routes/web/hosted-elicitation.js", async (original) => {
  const actual = await original<typeof import("../../../routes/web/hosted-elicitation.js")>();
  return {
    ...actual,
    resolveElicitationGate: (args: Parameters<typeof actual.resolveElicitationGate>[0]) =>
      args.clientVersion !== undefined
        ? actual.resolveElicitationGate({ ...args, serviceCredentialAvailable: true })
        : { effectiveClientCapabilities: gate.capabilities, enabled: gate.elicitation },
    HostedElicitationBridge: class {
      callback = m.hostedCallback;
      async dispose() {
        m.order.push("withdraw elicitations");
      }
    },
  };
});
vi.mock("../../../routes/web/auth.js", async (original) => ({
  ...(await original<typeof import("../../../routes/web/auth.js")>()),
  createAuthorizedManager: m.authorize.mockImplementation(async () => ({
    manager: {
      disconnectAllServers: async () => {
        m.order.push("disconnect servers");
      },
      getInitializationInfo: () => undefined,
    },
    oauthServerUrls: {},
    authenticatedUserId: "user-1",
    refusedServers: m.refused,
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
  executionTarget: { kind: "adhoc", projectId: "project-1" },
  effectiveServerIds: ["server-1"],
  effectiveServerNames: ["Server"],
  resolvedExecution: {},
  turnRail: "hosted",
} as unknown as Setup;

describe("session-start profile refresh", () => {
  // The refresh is MCPJam's own lookup of which account a run used. "Require
  // tool approval" simulates a host's prompts for the model's calls, so it
  // must not cost a run its account label.
  it.each([true, false])(
    "asks every account's profile tool when tool approval is required: %s",
    async (requireToolApproval) => {
      m.capture.mockClear();
      const manager = {} as MCPClientManager;
      manager.disconnectAllServers = async () => {};
      manager.getInitializationInfo = () => undefined;
      setManagerConnections(manager, {
        "server-1": ["work", "personal"].map((connectionId) => ({
          serverId: "server-1",
          connectionId,
          key: `server-1::${connectionId}`,
          label: connectionId,
        })),
      });
      m.authorize.mockImplementationOnce(async () => ({
        manager,
        oauthServerUrls: {},
        authenticatedUserId: "user-1",
        refusedServers: {},
      }));
      const resources = new TurnResources((error) => {
        throw error;
      });
      const app = new Hono();
      app.post("/", async (c) => {
        await prepareManagedConnections({
          c,
          rawBody: {},
          bearerToken: "bearer",
          rpcCollector: createHostedRpcLogCollector({}),
          resources,
          setup: { ...setup, requireToolApproval } as Setup,
          onOAuthServerUrls: () => {},
        });
        return c.json({ ok: true });
      });
      expect((await app.request("/", { method: "POST" })).status).toBe(200);
      expect(m.capture).toHaveBeenCalledTimes(2);
      for (const connectionId of ["work", "personal"])
        expect(m.capture).toHaveBeenCalledWith(
          manager,
          expect.objectContaining({ connectionId }),
          { bearer: "bearer", projectId: "project-1" },
        );
      await resources.dispose();
    },
  );
});

describe("managed connection ownership", () => {
  beforeEach(() => {
    m.order = [];
    m.authorize.mockClear();
    m.refused = {};
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    { host: null, expected: false },
    { host: { computer: null }, expected: false },
    { host: { computer: { kind: "personal" } }, expected: true },
  ])(
    "uses only resolved host Computer attachment ($expected)",
    async ({ host, expected }) => {
      const resources = new TurnResources((error) => {
        throw error;
      });
      const app = new Hono();
      app.post("/", async (c) => {
        await prepareManagedConnections({
          c,
          rawBody: {
            computer: { kind: "personal" },
            pluginComputerRuntime: true,
          },
          bearerToken: "bearer",
          rpcCollector: createHostedRpcLogCollector({}),
          resources,
          setup: { ...setup, hostRuntimeConfig: host },
          onOAuthServerUrls: () => {},
        });
        return c.json({ ok: true });
      });
      expect((await app.request("/", { method: "POST" })).status).toBe(200);
      expect(m.authorize.mock.calls[0][7].pluginComputerRuntime).toBe(expected);
      await resources.dispose();
    },
  );

  it.each([
    {
      harness: "claude-code" as const,
      expected: true,
      resolved: false,
      rail: "hosted" as const,
    },
    {
      harness: "codex" as const,
      expected: true,
      resolved: false,
      rail: "hosted" as const,
    },
    {
      harness: "opencode" as const,
      expected: false,
      resolved: false,
      rail: "hosted" as const,
    },
    {
      harness: "cursor" as const,
      expected: false,
      resolved: false,
      rail: "hosted" as const,
    },
    {
      harness: "codex" as const,
      expected: true,
      resolved: true,
      rail: "hosted" as const,
    },
    {
      harness: "claude-code" as const,
      expected: true,
      resolved: false,
      rail: "org" as const,
    },
    {
      harness: "codex" as const,
      expected: true,
      resolved: false,
      rail: "org" as const,
    },
    {
      harness: "codex" as const,
      expected: false,
      resolved: false,
      rail: "own-key" as const,
    },
    {
      harness: "codex" as const,
      expected: false,
      resolved: false,
      rail: "local" as const,
    },
  ])(
    "installs owned input for $harness on $rail (saved host: $resolved)",
    async ({ harness, expected, resolved, rail }) => {
      vi.stubEnv("HARNESS_NATIVE_FORWARDING", "true");
      const resources = new TurnResources((error) => {
        throw error;
      });
      const app = new Hono();
      app.post("/", async (c) => {
        const prepared = await prepareManagedConnections({
          c,
          rawBody: { hostedHarnessInputVersion: HOSTED_HARNESS_INPUT_VERSION },
          bearerToken: "bearer",
          rpcCollector: createHostedRpcLogCollector({}),
          resources,
          setup: {
            ...setup,
            turnRail: rail,
            hostId: resolved ? undefined : "host",
            isHostAuthoritative: resolved,
            ...(resolved
              ? {
                  hostRuntimeConfig: {
                    hostConfigId: "saved-config",
                    hostId: "saved-host",
                    hostStyle: "codex" as const,
                    modelId: "openai/gpt-5.5",
                    systemPrompt: "",
                    temperature: 0,
                    requireToolApproval: true,
                  },
                }
              : {}),
            resolvedExecution: { ...setup.resolvedExecution, harness },
          },
          onOAuthServerUrls: () => {},
        });
        return c.json({ ownedInput: prepared.harnessOwnedInput });
      });
      const response = await app.request("/", { method: "POST" });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ownedInput: expected });
      await resources.dispose();
    },
  );

  it.each([
    { harness: "claude-code", native: true, proxy: true, collector: true },
    { harness: "codex", native: true, proxy: false, collector: true },
    { harness: "opencode", native: false, proxy: false, collector: true },
    { harness: "opencode", noOptIn: true, collector: false },
    { harness: "opencode", surface: "share_link", collector: false },
    { harness: "opencode", noHost: true, collector: false },
    { harness: "opencode", urlOnly: true, collector: false },
    { harness: "opencode", guest: true, collector: false },
  ] as const)("gates the Playground forms change: %o", async (test) => {
    vi.stubEnv("HARNESS_NATIVE_FORWARDING", "false");
    gate.capabilities = { elicitation: "urlOnly" in test ? { url: {} } : { form: {} } };
    m.authorize.mockClear();
    const resources = new TurnResources((error) => {
      throw error;
    });
    const app = new Hono();
    app.post("/", async (c) => {
      if ("guest" in test) c.set("guestId", "guest");
      const prepared = await prepareManagedConnections({
        c,
        rawBody: {
          hostedHarnessInputVersion: HOSTED_HARNESS_INPUT_VERSION,
          ...("noOptIn" in test ? {} : { hostedPlaygroundFormConsumerVersion: HOSTED_PLAYGROUND_FORM_CONSUMER_VERSION }),
        },
        bearerToken: "bearer",
        rpcCollector: createHostedRpcLogCollector({}),
        resources,
        setup: {
          ...setup,
          turnRail: "hosted",
          hostId: "noHost" in test ? undefined : "host",
          surface: "surface" in test ? test.surface : undefined,
          isHostAuthoritative: false,
          resolvedExecution: { ...setup.resolvedExecution, harness: test.harness },
        },
        onOAuthServerUrls: () => {},
      });
      return c.json({ ownedInput: prepared.harnessOwnedInput, proxy: prepared.playgroundProxyForms });
    });
    try {
      const response = await app.request("/", { method: "POST" });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        ownedInput: "native" in test && test.native,
        proxy: "proxy" in test && test.proxy,
      });
      const authorizeOptions = m.authorize.mock.calls.at(-1)?.[7] as
        | { mrtrInputCollectorForServer?: (serverId: string, orgId?: string) => unknown }
        | undefined;
      expect(typeof authorizeOptions?.mrtrInputCollectorForServer?.("server-1", "ordinary-org")).toBe(
        test.collector ? "function" : "undefined",
      );
    } finally {
      gate.capabilities = undefined;
      await resources.dispose();
    }
  });

  it.each([
    { harness: "claude-code", paneSupportsForm: true },
    { harness: "claude-code", paneSupportsForm: false },
    { harness: "opencode", paneSupportsForm: true },
    { harness: "opencode", paneSupportsForm: false },
  ] as const)(
    "uses the saved $harness pane's form capabilities ($paneSupportsForm), not the shared client",
    async ({ harness, paneSupportsForm }) => {
      const forms = { elicitation: { form: {} } };
      const resources = new TurnResources((error) => {
        throw error;
      });
      const app = new Hono();
      app.post("/", async (c) => {
        const prepared = await prepareManagedConnections({
          c,
          rawBody: {
            hostedHarnessInputVersion: HOSTED_HARNESS_INPUT_VERSION,
            hostedPlaygroundFormConsumerVersion: HOSTED_PLAYGROUND_FORM_CONSUMER_VERSION,
          },
          bearerToken: "bearer",
          rpcCollector: createHostedRpcLogCollector({}),
          resources,
          setup: {
            ...setup,
            hostedBody: {
              ...setup.hostedBody,
              hostedElicitationVersion: HOSTED_ELICITATION_VERSION,
              clientCapabilities: paneSupportsForm ? {} : forms,
            },
            hostId: "saved-host",
            executionTarget: { kind: "host", hostId: "saved-host" },
            hostRuntimeConfig: {
              hostId: "saved-host",
              clientCapabilities: paneSupportsForm ? forms : undefined,
            },
            resolvedExecution: { ...setup.resolvedExecution, harness },
          },
          onOAuthServerUrls: () => {},
        });
        return c.json({ proxy: prepared.playgroundProxyForms });
      });
      try {
        const response = await app.request("/", { method: "POST" });
        expect(await response.json()).toEqual({
          proxy: paneSupportsForm && harness === "claude-code",
        });
        const authorizeOptions = m.authorize.mock.calls.at(-1)?.[7] as
          | { mrtrInputCollectorForServer?: (serverId: string, orgId?: string) => unknown }
          | undefined;
        expect(typeof authorizeOptions?.mrtrInputCollectorForServer?.("server-1", "ordinary-org")).toBe(
          paneSupportsForm ? "function" : "undefined",
        );
      } finally {
        await resources.dispose();
      }
    },
  );

  it.each([true, false])(
    "resolves the bearer again for a 401 refresh, an exchanged token's too: %s",
    async (exchanged) => {
      const resources = new TurnResources((error) => {
        throw error;
      });
      const app = new Hono();
      app.post("/", async (c) => {
        if (exchanged) {
          c.set("authMethod", "workos_api_key");
          c.set("workosUserId", "workos|turn");
          c.set("mcpjamOrganizationId", "org-1");
          setRequestLocal(c, "exchangedConvexBearer", {
            token: "exchanged-jwt",
            expiresAt: Date.now() + 600_000,
          });
        }
        await prepareManagedConnections({
          c,
          rawBody: {},
          bearerToken: "bearer",
          rpcCollector: createHostedRpcLogCollector({}),
          resources,
          setup,
          onOAuthServerUrls: () => {},
        });
        return c.json({});
      });
      expect((await app.request("/", { method: "POST" })).status).toBe(200);
      // The request's bearer was "convex-bearer" (mocked); an exchanged
      // token is read again from the request instead of reused.
      const refreshBearer = m.authorize.mock.calls[0][7].refreshBearer;
      expect(await refreshBearer()).toBe(
        exchanged ? "exchanged-jwt" : "convex-bearer",
      );
      await resources.dispose();
    },
  );

  it("gives an exchanged key's 401 refresh a resolver when the turn fetches no Convex bearer", async () => {
    gate.elicitation = false;
    const resources = new TurnResources((error) => {
      throw error;
    });
    const app = new Hono();
    app.post("/", async (c) => {
      c.set("authMethod", "workos_api_key");
      c.set("workosUserId", "workos|no-features");
      c.set("mcpjamOrganizationId", "org-1");
      setRequestLocal(c, "exchangedConvexBearer", {
        token: "exchanged-jwt",
        expiresAt: Date.now() + 600_000,
      });
      await prepareManagedConnections({
        c,
        rawBody: {},
        bearerToken: "sk_raw",
        rpcCollector: createHostedRpcLogCollector({}),
        resources,
        setup: {
          ...setup,
          hostedBody: { ...setup.hostedBody, chatSessionId: undefined },
          resolvedExecution: { tasksPolicy: "off" },
        } as Setup,
        onOAuthServerUrls: () => {},
      });
      return c.json({});
    });
    try {
      expect((await app.request("/", { method: "POST" })).status).toBe(200);
      // No feature fetched a Convex bearer, so the manager got the raw one,
      // and only the resolver gives its refresh a token Convex can verify.
      expect(m.authorize.mock.calls[0][1]).toBe("sk_raw");
      expect(await m.authorize.mock.calls[0][7].refreshBearer()).toBe(
        "exchanged-jwt",
      );
    } finally {
      gate.elicitation = true;
      await resources.dispose();
    }
  });

  it("withdraws pending elicitations before it disconnects the turn's servers", async () => {
    const resources = new TurnResources((error) => {
      throw error;
    });
    const app = new Hono();
    app.post("/", async (c) => {
      const prepared = await prepareManagedConnections({
        c,
        rawBody: {},
        bearerToken: "bearer",
        rpcCollector: createHostedRpcLogCollector({}),
        resources,
        setup: {
          ...setup,
          hostRuntimeConfig: {
            hostConfigId: "saved-host-config",
            hostId: "host",
            hostStyle: "claude",
            modelId: "anthropic/claude-haiku-4.5",
            systemPrompt: "",
            temperature: 0,
            requireToolApproval: false,
          },
        },
        onOAuthServerUrls: () => {},
      });
      setManagerResourceSnapshots(
        prepared.manager,
        new Map([
          ["server-1", { serverUpdatedAt: 1, credentialAuthorizedAt: null }],
        ]),
      );
      expect(
        getManagerResourceSnapshot(prepared.manager, "server-1")?.hostConfigId,
      ).toBe("saved-host-config");
      return c.json({});
    });
    expect((await app.request("/", { method: "POST" })).status).toBe(200);
    expect(m.authorize.mock.calls.at(-1)?.[7]).toEqual(
      expect.objectContaining({
        elicitationCallback: m.hostedCallback,
        elicitationTimeoutExtensionMs: expect.any(Number),
      }),
    );
    await resources.dispose();
    expect(m.order).toEqual(["withdraw elicitations", "disconnect servers"]);
  });
});

it("continues a real managed setup only for automatic unapproved additions", async () => {
  const { ErrorCode, WebRouteError } = await import("../../../routes/web/errors.js");
  const error = new WebRouteError(403, ErrorCode.STDIO_COMMAND_APPROVAL_REQUIRED, "Review command");
  const value: Setup = {
    ...setup,
    environmentSpec: {
      environmentOrigin: "adhoc", environmentRef: { environmentId: "env", name: "Chat", revision: 1 },
      host: { hostId: "host", runtimeConfig: {} },
      servers: { effectiveServerIds: ["server-1", "automatic"] },
    },
    effectiveCapabilities: {
      explicitServerIds: ["server-1"], pluginServerIds: ["automatic"], effectiveServerIds: ["server-1", "automatic"],
      servers: [], pluginSkills: [], standaloneSkills: [], serverSkills: [], localSkills: [], pluginVersions: [], problems: [],
    },
    effectiveServerIds: ["server-1", "automatic"],
  };
  const run = async (refused: Record<string, unknown>, automatic: string[]) => {
    m.refused = refused;
    const resources = new TurnResources((failure) => { throw failure; });
    const app = new Hono();
    app.onError((failure) => { throw failure; });
    let retained: unknown;
    app.post("/", async (c) => {
      const result = await prepareManagedConnections({ c, rawBody: { autoContributedPluginServerIds: automatic },
        bearerToken: "bearer", rpcCollector: createHostedRpcLogCollector({}), resources, setup: value,
        onOAuthServerUrls: () => {}, });
      retained = result.refusedServers;
      return c.json({ ok: true });
    });
    try { await app.request("/", { method: "POST" }); return retained; }
    finally { await resources.dispose(); }
  };
  expect(await run({ automatic: error }, ["automatic"])).toEqual({ automatic: error });
  await expect(run({ automatic: error }, [])).rejects.toBe(error);
  await expect(run({ automatic: error, "server-1": error }, ["automatic", "server-1"])).rejects.toBe(error);
});
